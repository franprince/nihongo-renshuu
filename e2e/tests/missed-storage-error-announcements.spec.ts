import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from '../fixtures'
import { kanji, mockWordset } from '../fixtures/practice'

const n5Kanji = JSON.parse(
    readFileSync(path.join(process.cwd(), 'public', 'kanji-n5.json'), 'utf8'),
) as Array<{ char: string; reading: string; meaning_en?: string }>

const exactly = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

const QUOTA_ANNOUNCEMENT =
    'Could not save your review deck because browser storage is full. Remove items from your review deck that you no longer need, then try again. Clearing site data would delete the entire deck.'

test.describe('Missed-item review deck storage error announcements', () => {
    test('/kanji announces wrong-answer feedback first and missed-item storage error politely second, deduplicates, and respects dismissal', async ({ kanjiPage, page }) => {
        await page.addInitScript(() => {
            const origSetItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (key: string, value: string) {
                if (key === 'review-deck-kanji-v1') {
                    const err = new Error('quota exceeded')
                    err.name = 'QuotaExceededError'
                    throw err
                }
                return origSetItem.call(this, key, value)
            }
        })

        await page.route('**/kanji-n*.json', route =>
            route.fulfill({ json: route.request().url().endsWith('kanji-n5.json') ? kanji : [] }),
        )
        const n5Loaded = page.waitForResponse(response => response.url().endsWith('/kanji-n5.json'))
        await kanjiPage.goto()
        await n5Loaded
        await expect(page.locator('#kanji-options button')).toHaveCount(3)

        // Track every mutation to polite and assertive live-region slots
        await page.evaluate(() => {
            const log: Array<{ channel: 'polite' | 'assertive'; text: string }> = []
            ;(window as unknown as { __liveLog: typeof log }).__liveLog = log
            const announcer = document.querySelector('[data-live-announcer]')!
            const observer = new MutationObserver(mutations => {
                for (const m of mutations) {
                    const target = m.target as HTMLElement
                    const region = target.closest?.('[role="status"], [role="alert"]') as HTMLElement | null
                    if (!region) continue
                    const text = (region.textContent ?? '').trim()
                    if (!text) continue
                    const channel = region.getAttribute('role') === 'alert' ? 'assertive' : 'polite'
                    log.push({ channel, text })
                }
            })
            observer.observe(announcer, { childList: true, subtree: true, characterData: true })
        })

        const pickWrongKanjiOption = async () => {
            const char = (await page.getByTestId('question-display').textContent())?.trim()
            const expected = [...n5Kanji, ...kanji].find(entry => entry.char === char)
            expect(expected).toBeDefined()
            const wrongOption = page
                .locator('#kanji-options button')
                .filter({ hasNot: page.locator('[lang="ja"]', { hasText: exactly(expected!.reading) }) })
                .first()
            await wrongOption.click()
            await expect(page.getByText('Incorrect', { exact: true })).toBeVisible()
        }

        // 1. First wrong answer: wrong-answer feedback announces first, storage error politely second
        await pickWrongKanjiOption()
        const notice = page.getByTestId('review-deck-storage-error')
        await expect(notice).toBeVisible()
        expect(await notice.getAttribute('role')).toBeNull()
        expect(await notice.getAttribute('aria-live')).toBeNull()

        const politeSlots = page.locator('[data-live-announcer] [role="status"]')
        const assertiveSlots = page.locator('[data-live-announcer] [role="alert"]')
        await expect(politeSlots.nth(0)).toContainText('Incorrect')
        await expect(politeSlots.nth(1)).toHaveText(QUOTA_ANNOUNCEMENT)
        await expect(assertiveSlots.nth(0)).toHaveText('')
        await expect(assertiveSlots.nth(1)).toHaveText('')

        const countQuotaPolite = () =>
            page.evaluate(
                target =>
                    ((window as unknown as { __liveLog: Array<{ channel: string; text: string }> }).__liveLog ?? [])
                        .filter(entry => entry.channel === 'polite' && entry.text === target).length,
                QUOTA_ANNOUNCEMENT,
            )

        expect(await countQuotaPolite()).toBe(1)

        // 2. Second wrong answer while banner is already visible: must NOT repeat storage error announcement
        await page.getByRole('button', { name: 'Next Kanji', exact: true }).click()
        await expect(page.locator('#kanji-options button').first()).toBeEnabled()
        await pickWrongKanjiOption()
        await expect(notice).toBeVisible()
        expect(await countQuotaPolite()).toBe(1)

        // 3. Dismiss warning and miss a third question: banner stays hidden and no polite storage announcement
        await page.getByRole('button', { name: 'Dismiss storage warning', exact: true }).click()
        await expect(notice).toBeHidden()
        await page.getByRole('button', { name: 'Next Kanji', exact: true }).click()
        await expect(page.locator('#kanji-options button').first()).toBeEnabled()
        await pickWrongKanjiOption()
        await expect(notice).toBeHidden()
        expect(await countQuotaPolite()).toBe(1)

        // 4. Manual "Save to review" click still announces assertively once without polite duplication
        await page.getByRole('button', { name: 'Save to review', exact: true }).click()
        await expect(assertiveSlots.nth(0)).toHaveText(QUOTA_ANNOUNCEMENT)
        expect(await countQuotaPolite()).toBe(1)
    })

    test('/words announces wrong-answer feedback first and missed-item storage error politely second, deduplicates, and respects dismissal', async ({ wordsPage, page }) => {
        await page.addInitScript(() => {
            const origSetItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (key: string, value: string) {
                if (key === 'review-deck-words-v1') {
                    const err = new Error('quota exceeded')
                    err.name = 'QuotaExceededError'
                    throw err
                }
                return origSetItem.call(this, key, value)
            }
        })

        await mockWordset(page)
        await wordsPage.goto()
        await expect(page.getByTestId('question-display')).toHaveText('あいう')

        await page.evaluate(() => {
            const log: Array<{ channel: 'polite' | 'assertive'; text: string }> = []
            ;(window as unknown as { __liveLog: typeof log }).__liveLog = log
            const announcer = document.querySelector('[data-live-announcer]')!
            const observer = new MutationObserver(mutations => {
                for (const m of mutations) {
                    const target = m.target as HTMLElement
                    const region = target.closest?.('[role="status"], [role="alert"]') as HTMLElement | null
                    if (!region) continue
                    const text = (region.textContent ?? '').trim()
                    if (!text) continue
                    const channel = region.getAttribute('role') === 'alert' ? 'assertive' : 'polite'
                    log.push({ channel, text })
                }
            })
            observer.observe(announcer, { childList: true, subtree: true, characterData: true })
        })

        const input = page.getByRole('textbox')
        const submitWrongWord = async () => {
            await input.fill('wronganswer')
            await page.getByRole('button', { name: 'Check', exact: true }).click()
            await expect(input).toHaveClass(/border-destructive/)
        }

        // 1. First wrong answer: wrong-answer feedback first, storage error politely second
        await submitWrongWord()
        const notice = page.getByTestId('review-deck-storage-error')
        await expect(notice).toBeVisible()
        expect(await notice.getAttribute('role')).toBeNull()
        expect(await notice.getAttribute('aria-live')).toBeNull()

        const politeSlots = page.locator('[data-live-announcer] [role="status"]')
        const assertiveSlots = page.locator('[data-live-announcer] [role="alert"]')
        await expect(politeSlots.nth(0)).toContainText('Incorrect')
        await expect(politeSlots.nth(1)).toHaveText(QUOTA_ANNOUNCEMENT)
        await expect(assertiveSlots.nth(0)).toHaveText('')
        await expect(assertiveSlots.nth(1)).toHaveText('')

        const countQuotaPolite = () =>
            page.evaluate(
                target =>
                    ((window as unknown as { __liveLog: Array<{ channel: string; text: string }> }).__liveLog ?? [])
                        .filter(entry => entry.channel === 'polite' && entry.text === target).length,
                QUOTA_ANNOUNCEMENT,
            )

        expect(await countQuotaPolite()).toBe(1)

        // 2. Second wrong answer while banner is already visible: must NOT repeat storage error announcement
        await page.getByRole('button', { name: 'Next Word', exact: true }).click()
        await expect(input).toBeEditable()
        await submitWrongWord()
        await expect(notice).toBeVisible()
        expect(await countQuotaPolite()).toBe(1)

        // 3. Dismiss warning and miss a third word: banner stays hidden and no polite storage announcement
        await page.getByRole('button', { name: 'Dismiss storage warning', exact: true }).click()
        await expect(notice).toBeHidden()
        await page.getByRole('button', { name: 'Next Word', exact: true }).click()
        await expect(input).toBeEditable()
        await submitWrongWord()
        await expect(notice).toBeHidden()
        expect(await countQuotaPolite()).toBe(1)
    })
})
