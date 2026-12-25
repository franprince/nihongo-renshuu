import { test, expect } from '../fixtures'

const seededWordsDeck = {
    version: 1,
    items: [
        {
            key: 'hiragana:れんしゅう:',
            source: 'saved',
            addedAt: 6,
            question: { word: { kana: 'れんしゅう', romaji: 'renshuu', type: 'hiragana', groups: ['r'], meaning: 'practice' }, options: null },
        },
        {
            key: 'hiragana:こきゃく:',
            source: 'saved',
            addedAt: 5,
            question: { word: { kana: 'こきゃく', romaji: 'kokyaku', type: 'hiragana', groups: ['k'], meaning: 'customer' }, options: null },
        },
        {
            key: 'hiragana:ぎゅう:',
            source: 'missed',
            addedAt: 4,
            question: { word: { kana: 'ぎゅう', romaji: 'gyuu', type: 'hiragana', groups: ['g'], meaning: 'beef / cow' }, options: null },
        },
        {
            key: 'hiragana:がっこう:',
            source: 'saved',
            addedAt: 3,
            question: { word: { kana: 'がっこう', romaji: 'gakkou', type: 'hiragana', groups: ['g'], meaning: 'school' }, options: null },
        },
        {
            key: 'hiragana:せんせい:',
            source: 'missed',
            addedAt: 2,
            question: { word: { kana: 'せんせい', romaji: 'sensei', type: 'hiragana', groups: ['s'], meaning: 'teacher' }, options: null },
        },
        {
            key: 'hiragana:にほんご:',
            source: 'saved',
            addedAt: 1,
            question: { word: { kana: 'にほんご', romaji: 'nihongo', type: 'hiragana', groups: ['n'], meaning: 'Japanese language' }, options: null },
        },
    ],
}

const seededKanjiDeck = {
    version: 1,
    items: [
        {
            key: '山',
            source: 'saved',
            addedAt: 2,
            question: { char: '山', reading: 'やま', meaning_en: 'mountain', jlpt: 'jlpt-n5' },
        },
        {
            key: '川',
            source: 'missed',
            addedAt: 1,
            question: { char: '川', reading: 'かわ', meaning_en: 'river', jlpt: 'jlpt-n5' },
        },
    ],
}

test.describe('Review deck manager dialog short-viewport scrolling', () => {
    for (const viewport of [
        { width: 568, height: 320, label: '568x320 mobile landscape' },
        { width: 667, height: 320, label: '667x320 sm landscape' },
    ]) {
        test(`allows scrolling to list rows, remove buttons, and footer actions at ${viewport.label}`, async ({ page }) => {
            await page.setViewportSize({ width: viewport.width, height: viewport.height })
            await page.addInitScript(({ wordsDeck, kanjiDeck }) => {
                localStorage.setItem('review-deck-words-v1', JSON.stringify(wordsDeck))
                localStorage.setItem('review-deck-kanji-v1', JSON.stringify(kanjiDeck))
            }, { wordsDeck: seededWordsDeck, kanjiDeck: seededKanjiDeck })

            await page.goto('/')
            const homeCard = page.getByTestId('home-review-deck-card')
            await expect(homeCard).toBeVisible()
            await homeCard.getByRole('button', { name: 'Manage', exact: true }).click()

            const dialog = page.getByTestId('review-deck-manager-dialog')
            await expect(dialog).toBeVisible()

            const dialogMetrics = await dialog.evaluate(el => {
                const rect = el.getBoundingClientRect()
                const style = getComputedStyle(el)
                const list = el.querySelector('ul')
                const listRect = list?.getBoundingClientRect()
                return {
                    rect: { top: rect.top, bottom: rect.bottom, height: rect.height },
                    overflowY: style.overflowY,
                    scrollHeight: el.scrollHeight,
                    clientHeight: el.clientHeight,
                    listHeight: listRect?.height ?? 0,
                }
            })

            expect(dialogMetrics.rect.height).toBeLessThanOrEqual(viewport.height)
            expect(dialogMetrics.listHeight).toBeGreaterThan(0)
            expect(['auto', 'scroll']).toContain(dialogMetrics.overflowY)
            expect(dialogMetrics.scrollHeight).toBeGreaterThan(dialogMetrics.clientHeight)

            // Scroll to the last row and verify it is visible within the dialog and removable
            const lastRemoveBtn = dialog.getByRole('button', { name: 'Remove にほんご from review deck', exact: true })
            await lastRemoveBtn.scrollIntoViewIfNeeded()
            const removeBox = await lastRemoveBtn.boundingBox()
            const dialogBox = await dialog.boundingBox()
            expect(removeBox).not.toBeNull()
            expect(dialogBox).not.toBeNull()
            expect(removeBox!.height).toBeGreaterThanOrEqual(44)
            expect(removeBox!.y).toBeGreaterThanOrEqual(dialogBox!.y - 1)
            expect(removeBox!.y + removeBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1)

            await lastRemoveBtn.click()
            await expect(dialog.getByText('にほんご')).toHaveCount(0)

            // Scroll to the footer actions and verify Clear deck & Review now are accessible and clickable
            const clearBtn = dialog.getByRole('button', { name: 'Clear deck', exact: true })
            await clearBtn.scrollIntoViewIfNeeded()
            const clearBox = await clearBtn.boundingBox()
            expect(clearBox).not.toBeNull()
            expect(clearBox!.height).toBeGreaterThanOrEqual(44)
            expect(clearBox!.y).toBeGreaterThanOrEqual(dialogBox!.y - 1)
            expect(clearBox!.y + clearBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1)

            await clearBtn.click()
            const cancelClearBtn = dialog.getByRole('button', { name: 'Cancel', exact: true })
            await cancelClearBtn.scrollIntoViewIfNeeded()
            await cancelClearBtn.click()

            const reviewBtn = dialog.getByRole('button', { name: 'Review now (5)', exact: true })
            await reviewBtn.scrollIntoViewIfNeeded()
            const reviewBox = await reviewBtn.boundingBox()
            expect(reviewBox).not.toBeNull()
            expect(reviewBox!.height).toBeGreaterThanOrEqual(44)
            expect(reviewBox!.y).toBeGreaterThanOrEqual(dialogBox!.y - 1)
            expect(reviewBox!.y + reviewBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1)

            await reviewBtn.click()
            await expect(page).toHaveURL(/\/words/)
        })
    }

    test('preserves pinned chrome and inner scroll cue on standard desktop viewport', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 640 })
        await page.addInitScript(({ wordsDeck, kanjiDeck }) => {
            localStorage.setItem('review-deck-words-v1', JSON.stringify(wordsDeck))
            localStorage.setItem('review-deck-kanji-v1', JSON.stringify(kanjiDeck))
        }, { wordsDeck: seededWordsDeck, kanjiDeck: seededKanjiDeck })

        await page.goto('/')
        await page.getByTestId('home-review-deck-card').getByRole('button', { name: 'Manage', exact: true }).click()

        const dialog = page.getByTestId('review-deck-manager-dialog')
        await expect(dialog).toBeVisible()
        await expect(dialog.getByTestId('review-deck-scroll-cue')).toBeVisible()

        const outerScrolls = await dialog.evaluate(el => el.scrollHeight > el.clientHeight + 1)
        expect(outerScrolls).toBe(false)
    })
})
