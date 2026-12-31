import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { fiveQuestionSession, kanji, mockWordset } from '../fixtures/practice'
import { fixtureManifest } from '../../src/test/wordset-fixture'

const games = [
    { name: 'Numbers', path: '/numbers', next: 'Next Number' },
    { name: 'Dates', path: '/dates', next: 'Next Date' },
] as const
type Game = typeof games[number]

async function expectStats(page: Page, score: number, streak: number, best: number) {
    const stats = page.getByTestId('stats-display')
    for (const [label, value] of [['Score', score], ['Streak', streak], ['Best', best]] as const) {
        const box = stats.locator('.stat-box').filter({ hasText: label })
        await expect(box.locator('.stat-value')).toHaveText(String(value))
    }
}

async function answerCorrectly(page: Page, game: Game) {
    if (game.name === 'Numbers') {
        const value = Number((await page.getByTestId('question-display').textContent())?.trim())
        expect(value).toBeGreaterThanOrEqual(1)
        expect(value).toBeLessThanOrEqual(10)
        const symbols = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
        await page.locator('#number-pad').getByRole('button', { name: symbols[value]!, exact: true }).click()
    } else {
        const showNumber = page.getByRole('button', { name: 'Show Number', exact: true })
        if (await showNumber.isVisible()) await showNumber.click()
        const month = Number((await page.getByTestId('question-display').textContent())?.trim())
        expect(month).toBeGreaterThanOrEqual(1)
        expect(month).toBeLessThanOrEqual(12)
        const answers = ['ichigatsu', 'nigatsu', 'sangatsu', 'shigatsu', 'gogatsu', 'rokugatsu', 'shichigatsu', 'hachigatsu', 'kugatsu', 'juugatsu', 'juuichigatsu', 'juunigatsu']
        await page.getByRole('textbox').fill(answers[month - 1]!)
    }
    await page.getByRole('button', { name: 'Check', exact: true }).click()
    await expect(page.getByText('Correct!', { exact: true })).toBeVisible()
}

async function expectFreshQuestion(page: Page, game: Game) {
    await expect(page.getByRole('button', { name: game.next, exact: true })).toBeHidden()
    await expect(page.getByRole('button', { name: 'Skip', exact: true })).toBeEnabled()
    if (game.name === 'Numbers') {
        await expect(page.getByText('Use the keypad below', { exact: true })).toBeVisible()
        await expect(page.locator('#number-pad').getByRole('button').first()).toBeEnabled()
    } else {
        await expect(page.getByRole('textbox')).toBeEditable()
        await expect(page.getByRole('textbox')).toHaveValue('')
    }
}

async function changeSettings(page: Page, selection: string) {
    await page.getByTestId('settings-trigger').click()
    const settings = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
    await settings.getByRole('button', { name: selection, exact: true }).click()
    await settings.getByRole('button', { name: 'Save Settings', exact: true }).click()
    await expect(settings).toBeHidden()
}

for (const game of games) {
    test.describe(`${game.name} shared session`, () => {
        test.beforeEach(async ({ page }) => {
            await page.goto(game.path)
            await expect(page.getByTestId('question-display')).toBeVisible()
            if (game.name === 'Dates') {
                await page.getByTestId('settings-trigger').click()
                const settings = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
                await settings.getByRole('radio', { name: 'Months', exact: true }).click()
                await settings.getByRole('button', { name: 'Save Settings', exact: true }).click()
                await expect(settings).toBeHidden()
            }
            await expectFreshQuestion(page, game)
        })

        test('awards the sixth-answer bonus and consumes a skip while preserving score and best streak', async ({ page }, testInfo) => {
            for (let answered = 1; answered <= 6; answered++) {
                await answerCorrectly(page, game)
                await expectStats(page, answered === 6 ? 65 : answered * 10, answered, answered)
                await expect(page.getByTestId('stats-display')).toContainText(`${10 - answered} rounds left`)
                await page.getByRole('button', { name: game.next, exact: true }).click()
            }
            await page.getByRole('button', { name: 'Skip', exact: true }).click()
            await expectStats(page, 65, 0, 6)
            await expect(page.getByTestId('stats-display')).toContainText('3 rounds left')
            await expectFreshQuestion(page, game)
            await testInfo.attach('bonus-and-skipped-round', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
        })

        test('target changes and switching to infinite preserve aggregates; switching back to session starts fresh', async ({ page }) => {
            await answerCorrectly(page, game)
            await expectStats(page, 10, 1, 1)
            await changeSettings(page, '5')
            await expectStats(page, 10, 1, 1)
            await expect(page.getByTestId('stats-display')).toContainText('4 rounds left')
            if (game.name === 'Dates') {
                await expect(page.getByRole('button', { name: 'Show Name', exact: true })).toBeVisible()
            }

            await page.getByRole('button', { name: game.next, exact: true }).click()
            await expectFreshQuestion(page, game)
            await answerCorrectly(page, game)
            await expectStats(page, 20, 2, 2)
            await changeSettings(page, 'Infinite')
            await expectStats(page, 20, 2, 2)
            await expect(page.getByTestId('stats-display')).not.toContainText('rounds left')
            await page.getByRole('button', { name: game.next, exact: true }).click()
            await expectFreshQuestion(page, game)
            // The retained five-round target does not complete an infinite session.
            for (let skipped = 0; skipped < 6; skipped++) {
                await page.getByRole('button', { name: 'Skip', exact: true }).click()
                await expectFreshQuestion(page, game)
            }
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
            await answerCorrectly(page, game)
            await expectStats(page, 30, 1, 2)
            await changeSettings(page, 'Session')
            await expectStats(page, 0, 0, 0)
            await expect(page.getByTestId('stats-display')).toContainText('5 rounds left')
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
            await expectFreshQuestion(page, game)
        })

        test('a final skip reveals missed-answer feedback before opening the summary', async ({ page }, testInfo) => {
            await fiveQuestionSession(page)
            for (let remaining = 4; remaining >= 1; remaining--) {
                await page.getByRole('button', { name: 'Skip', exact: true }).click()
                await expect(page.getByTestId('stats-display')).toContainText(`${remaining} rounds left`)
                await expectFreshQuestion(page, game)
            }
            const finalPrompt = (await page.getByTestId('question-display').textContent())?.trim()
            await page.getByRole('button', { name: 'Skip', exact: true }).click()
            await expect(page.getByTestId('stats-display')).toContainText('0 rounds left')
            await expect(page.getByTestId('question-display')).toHaveText(finalPrompt!)
            await expect(page.getByText('Skipped', { exact: true })).toBeVisible()
            await expect(page.getByText('Incorrect', { exact: true })).toBeHidden()
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
            const viewSummary = page.getByRole('button', { name: 'View Summary', exact: true })
            await expect(viewSummary).toBeEnabled()
            await expect(viewSummary).toBeFocused()
            await testInfo.attach('final-skip-feedback', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })

            await page.keyboard.press('Enter')
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeVisible()
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeFocused()
            await expectStats(page, 0, 0, 0)
            await expect(page.getByTestId('question-display')).toBeHidden()
            await expect(page.getByRole('button', { name: 'Skip', exact: true })).toBeHidden()
            await expect(page.getByRole('button', { name: 'Check', exact: true })).toBeHidden()
            await expect(page.getByRole('button', { name: game.next, exact: true })).toBeHidden()
            await expect(viewSummary).toBeHidden()
            if (game.name === 'Numbers') {
                await expect(page.locator('#number-pad')).toBeHidden()
            } else {
                await expect(page.getByRole('textbox')).toBeHidden()
            }
            await page.keyboard.press('Enter')
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeVisible()
            await expect(page.getByTestId('stats-display')).toContainText('0 rounds left')
            await testInfo.attach('completed-by-skip', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
            await page.getByRole('button', { name: 'Restart session', exact: true }).click()
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
            await expect(page.getByTestId('stats-display')).toContainText('5 rounds left')
            await expectFreshQuestion(page, game)
        })

        test('raising target or switching to infinite during final feedback keeps the session open', async ({ page }) => {
            await fiveQuestionSession(page)
            for (let remaining = 4; remaining >= 1; remaining--) {
                await page.getByRole('button', { name: 'Skip', exact: true }).click()
                await expectFreshQuestion(page, game)
            }
            await answerCorrectly(page, game)
            await expect(page.getByRole('button', { name: 'View Summary', exact: true })).toBeEnabled()
            await expectStats(page, 10, 1, 1)

            // Raise target from 5 to 10 during final feedback -> View Summary becomes Next and session stays open
            await changeSettings(page, '10')
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
            await expect(page.getByTestId('stats-display')).toContainText('5 rounds left')
            await expectStats(page, 10, 1, 1)
            const nextBtn = page.getByRole('button', { name: game.next, exact: true })
            await expect(nextBtn).toBeEnabled()
            await nextBtn.click()
            await expectFreshQuestion(page, game)

            // Lowering target to 5 on an unanswered question when 5 are already answered opens summary immediately
            await changeSettings(page, '5')
            await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeVisible()
        })
    })
}

test('Words records skips in session accuracy without a standalone Accuracy footer', async ({ page, wordsPage }, testInfo) => {
    await mockWordset(page)
    await wordsPage.goto()
    await page.getByTestId('settings-trigger').click()
    const settings = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
    await settings.getByRole('button', { name: 'Session', exact: true }).click()
    await settings.getByRole('button', { name: '5', exact: true }).click()
    await settings.getByRole('button', { name: 'Save Settings', exact: true }).click()
    await expect(settings).toBeHidden()
    await expect(page.getByTestId('question-display')).toHaveText('あいう')
    await page.getByRole('textbox').fill('aiu')
    await page.getByRole('button', { name: 'Check', exact: true }).click()
    await expectStats(page, 1, 1, 1)
    await expect(page.getByText(/^Accuracy:/)).toBeHidden()
    const next = page.getByRole('button', { name: 'Next Word', exact: true })
    await next.click()
    await expect(page.getByRole('textbox')).toBeEditable()
    for (let remaining = 3; remaining >= 0; remaining--) {
        const input = page.getByRole('textbox')
        await input.fill('partial')
        await page.getByRole('button', { name: 'Skip', exact: true }).click()
        await expect(page.getByTestId('stats-display')).toContainText(`${remaining} rounds left`)
        if (remaining > 0) {
            await expect(next).toBeHidden()
            await expect(page.locator('.result-sheet')).toBeHidden()
            await expect(input).toBeEditable()
            await expect(input).toHaveValue('')
            await expect(input).toBeFocused()
        } else {
            await expect(input).toHaveAttribute('readonly', '')
            await expect(page.getByText('aiu', { exact: true })).toBeVisible()
        }
        await expect(page.getByText(/^Accuracy:/)).toBeHidden()
    }
    await expectStats(page, 1, 0, 1)
    const viewSummary = page.getByRole('button', { name: 'View Summary', exact: true })
    await expect(viewSummary).toBeEnabled()
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
    await viewSummary.click()
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeVisible()
    await expect(page.getByText('20% Accuracy', { exact: true })).toBeVisible()
    await expect(next).toBeHidden()
    await expect(page.getByRole('textbox')).toBeHidden()
    await testInfo.attach('word-answer-and-session-accuracy', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})

test('Words final-question feedback keeps audio, review-deck save, and study links active on a single-item review', async ({ page }) => {
    const vocabWordset = {
        version: 1,
        hiraganaWords: [{ kana: 'ねこ', romaji: 'neko', kanji: '猫', meaning: 'cat', type: 'hiragana', groups: ['h1', 'h5'] }],
        katakanaWords: [],
        bothForms: [],
    }
    await page.route('**/wordsets/manifest.json', route => route.fulfill({ json: fixtureManifest(vocabWordset) }))
    await page.route('**/wordsets/*-*.json', route => route.fulfill({ json: vocabWordset }))
    await page.addInitScript(() => {
        localStorage.setItem('practice-settings-words-v1', JSON.stringify({
            version: 1, mode: 'custom', gameType: 'words', playMode: 'session', targetCount: 1,
            filter: { selectedGroups: ['h1', 'h5'], minLength: 1, maxLength: 10 },
        }))
    })
    await page.goto('/words')
    await expect(page.getByTestId('question-display')).toHaveText('ねこ')
    await page.getByRole('textbox').fill('neko')
    await page.getByRole('button', { name: 'Check', exact: true }).click()

    await expect(page.getByText('Correct!', { exact: true })).toBeVisible()
    await expect(page.getByText('cat', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Listen', exact: true })).toBeEnabled()
    await expect(page.getByRole('link', { name: 'Inspect in Analyzer', exact: true })).toHaveAttribute('href', /\/analyzer\?/)
    await expect(page.getByRole('link', { name: /Jisho/ })).toHaveAttribute('href', /jisho\.org\/search\//)

    const saveBtn = page.getByRole('button', { name: 'Save to review', exact: true })
    await saveBtn.click()
    await expect(page.getByRole('button', { name: 'Remove from review', exact: true })).toBeVisible()
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('review-deck-words-v1') || '{"items":[]}'))
    expect(saved.items.length).toBe(1)

    const viewSummary = page.getByRole('button', { name: 'View Summary', exact: true })
    await expect(viewSummary).toBeEnabled()
    await viewSummary.click()
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeFocused()
})

test('Kanji final skip reveals feedback with audio, review-deck save, and analyzer link before opening summary', async ({ page }) => {
    await page.route('**/kanji-n*.json', route => route.fulfill({ json: kanji }))
    await page.addInitScript(() => {
        localStorage.setItem('practice-settings-kanji-v1', JSON.stringify({
            version: 1, difficulty: 'easy', playMode: 'session', targetCount: 1,
        }))
    })
    const n5Loaded = page.waitForResponse(response => response.url().endsWith('/kanji-n5.json'))
    await page.goto('/kanji')
    await n5Loaded
    await expect(page.locator('#kanji-options button')).toHaveCount(3)
    const prompt = (await page.getByTestId('question-display').textContent())?.trim()
    expect(prompt).toBeTruthy()

    await page.getByRole('button', { name: 'Skip', exact: true }).click()
    await expect(page.getByTestId('question-display')).toHaveText(prompt!)
    await expect(page.getByText('Skipped', { exact: true })).toBeVisible()
    await expect(page.getByText('Incorrect', { exact: true })).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeHidden()
    await expect(page.getByRole('button', { name: 'Listen', exact: true })).toBeEnabled()
    await expect(page.getByRole('link', { name: 'Inspect in Analyzer', exact: true })).toHaveAttribute('href', /\/analyzer\?/)
    await expect(page.getByRole('button', { name: /Remove from review|Save to review/ })).toBeEnabled()

    const viewSummary = page.getByRole('button', { name: 'View Summary', exact: true })
    await expect(viewSummary).toBeEnabled()
    await expect(viewSummary).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Session complete', exact: true })).toBeFocused()
})
