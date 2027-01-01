import { test, expect } from '../fixtures'

const SENTENCE = '私は昨日、図書館で日本語の本を読んでいました。'

test.describe('Text Analyzer', () => {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
        test(`lines up words with and without furigana at ${viewport.width}px`, async ({ page }) => {
            await page.setViewportSize(viewport)
            await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)
            const reading = page.locator('p[lang="ja"]').filter({ has: page.locator('ruby') })
            await expect(reading.locator('ruby').first()).toBeVisible({ timeout: 30_000 })
            await page.evaluate(() => document.fonts.ready)

            // Words with a reading over them (私, 昨日) and without (は, で, 、) share one line of text
            // and one row of romaji, wherever the line wraps.
            const lines = await reading.evaluate((p) => {
                const half = (n: number) => Math.round(n * 2) / 2
                // The top of a word's own text, leaving out the reading above it.
                const textTop = (el: Element) => {
                    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
                        acceptNode: (n) => (n.parentElement?.closest('rt, rp') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
                    })
                    const range = document.createRange()
                    range.selectNodeContents(walker.nextNode()!)
                    return half(range.getBoundingClientRect().top)
                }
                const lines: { top: number; text: Set<number>; romaji: Set<number> }[] = []
                for (const el of Array.from(p.children)) {
                    if (!el.textContent?.trim()) continue
                    const top = el.getBoundingClientRect().top
                    let line = lines.at(-1)
                    if (!line || top - line.top > 20) lines.push((line = { top, text: new Set(), romaji: new Set() }))
                    const word = el.tagName === 'BUTTON'
                    line.text.add(textTop(word ? el.children[0]! : el))
                    if (word && el.children[1]) line.romaji.add(half(el.children[1].getBoundingClientRect().top))
                }
                return lines.map((l) => ({ text: [...l.text], romaji: [...l.romaji] }))
            })

            expect(lines.length).toBeGreaterThan(0)
            for (const line of lines) {
                expect(line.text).toHaveLength(1)
                expect(line.romaji).toHaveLength(1)
            }
        })
    }

    test('shows calm neutral unavailability notice with zero HTTP 501s when DeepL is unconfigured', async ({ page }) => {
        const statuses501: string[] = []
        const translateRequests: string[] = []
        page.on('response', (res) => {
            if (res.status() === 501) statuses501.push(res.url())
        })
        page.on('request', (req) => {
            if (req.url().includes('/api/reader/translate')) translateRequests.push(req.url())
        })

        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)

        const notice = page.locator('#main-content').getByText('Automatic translation is unavailable here.')
        await expect(notice).toBeVisible({ timeout: 30_000 })
        await expect(page.getByRole('link', { name: 'Open in Google Translate' })).toBeVisible()
        await expect(page.getByRole('link', { name: 'Open in DeepL' })).toBeVisible()
        await expect(page.locator('.reader [role="alert"]')).toHaveCount(0)

        expect(statuses501).toEqual([])
        expect(translateRequests).toEqual([])
  })

    test('shows descriptive placeholder, Examples/Recent switcher with Clear, Kana IME pill + hint, and LanguagePicker placeholder', async ({ page }) => {
        await page.goto('/analyzer')
        const textarea = page.getByRole('textbox', { name: 'Text to read' })
        await expect(textarea).toBeVisible()
        const placeholder = await textarea.getAttribute('placeholder')
        expect(placeholder).toMatch(/Japanese/i)
        expect(placeholder).toMatch(/romaji/i)
        expect(placeholder).toMatch(/English/i)
        expect(placeholder).toMatch(/Spotify/i)

        // Kana IME pill reveals inline hint without hover
        const imeButton = page.getByRole('button', { name: 'Kana IME' })
        await expect(imeButton).toHaveAttribute('aria-pressed', 'false')
        await imeButton.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByText('Type romaji for kana, then Space or ↓ for kanji')).toBeVisible()

        // Seed reader-history and reload to verify Recent / Examples switcher and Clear action
        await page.evaluate(() => localStorage.setItem('reader-history', JSON.stringify(['日本語のテスト'])))
        await page.reload()
        const recentBtn = page.getByRole('button', { name: 'Recent', exact: true })
        const examplesBtn = page.getByRole('button', { name: 'Examples', exact: true })
        await expect(recentBtn).toBeVisible()
        await expect(examplesBtn).toBeVisible()
        await expect(page.getByRole('button', { name: '日本語のテスト' })).toBeVisible()

        await examplesBtn.click()
        await expect(page.getByRole('button', { name: 'to remember' })).toBeVisible()

        await recentBtn.click()
        await page.getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(recentBtn).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'to remember' })).toBeVisible()

        // Analyze a sentence and verify LanguagePicker Other... placeholder
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)
        const otherLang = page.getByRole('combobox', { name: 'Other language' })
        await expect(otherLang).toBeVisible({ timeout: 30_000 })
        await expect(otherLang).toHaveAttribute('placeholder', 'Other...')
    })

    test('keeps SpeakButton tooltip open on hover and dismisses it on Escape without focus', async ({ page }) => {
        await page.addInitScript(() => {
            const synth = window.speechSynthesis
            if (synth) {
                Object.defineProperty(synth, 'getVoices', {
                    configurable: true,
                    value: () => [{ lang: 'en-US', name: 'English' }],
                })
            } else {
                Object.defineProperty(window, 'speechSynthesis', {
                    configurable: true,
                    value: {
                        getVoices: () => [{ lang: 'en-US', name: 'English' }],
                        addEventListener: () => {},
                        removeEventListener: () => {},
                        cancel: () => {},
                        speak: () => {},
                    },
                })
            }
        })

        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)

        const speakButton = page.getByRole('button', { name: 'No Japanese voice installed' }).first()
        await expect(speakButton).toBeVisible({ timeout: 30_000 })
        await expect(speakButton).toHaveAttribute('aria-disabled', 'true')

        // Hover opens tooltip linked via aria-describedby
        await speakButton.hover()
        const tooltip = page.getByRole('tooltip')
        await expect(tooltip).toBeVisible()
        await expect(tooltip).toHaveText('No Japanese voice installed')
        const tooltipId = await tooltip.getAttribute('id')
        expect(tooltipId).toBeTruthy()
        await expect(speakButton).toHaveAttribute('aria-describedby', tooltipId!)

        // Moving pointer across the gap onto the tooltip keeps it open (WCAG 2.2 SC 1.4.13 Hoverable)
        const btnBox = await speakButton.boundingBox()
        const tipBox = await tooltip.boundingBox()
        expect(btnBox).not.toBeNull()
        expect(tipBox).not.toBeNull()
        await page.mouse.move(btnBox!.x + btnBox!.width / 2, tipBox!.y + tipBox!.height / 2, { steps: 5 })
        await expect(tooltip).toBeVisible()
        await page.mouse.move(tipBox!.x + tipBox!.width / 2, tipBox!.y + tipBox!.height / 2, { steps: 5 })
        await expect(tooltip).toBeVisible()

        // Pressing Escape while hovering without focus dismisses the tooltip (WCAG 2.2 SC 1.4.13 Dismissible)
        await expect(speakButton).not.toBeFocused()
        await page.keyboard.press('Escape')
        await expect(tooltip).toHaveCount(0)
        await expect(speakButton).not.toHaveAttribute('aria-describedby')

        // Re-hovering opens tooltip again and leaving dismisses it
        await page.mouse.move(0, 0)
        await speakButton.hover()
        await expect(tooltip).toBeVisible()
        await page.mouse.move(0, 0)
        await expect(tooltip).toHaveCount(0)
    })

    test('renders standalone kanji card on desktop for ?kanji= links, supports compound navigation, dismissal, and split-pane transition', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('/analyzer?kanji=%E7%A7%81')

        // Standalone kanji card renders below the input card with no modal dialog.
        const standaloneCard = page.locator('section.ink-card').filter({ has: page.getByRole('heading', { name: 'Kanji' }) })
        await expect(standaloneCard).toBeVisible({ timeout: 30_000 })
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(page.locator('aside[aria-label="Kanji"]')).toHaveCount(0)

        // Stroke order, JLPT badge, meanings, readings, review-deck toggle, and compound words render.
        await expect(standaloneCard.getByRole('img', { name: /stroke order/i })).toBeVisible()
        await expect(standaloneCard.getByText('JLPT N4')).toBeVisible()
        await expect(standaloneCard.getByText(/private/i).first()).toBeVisible()
        await expect(standaloneCard.getByRole('button', { name: /save to review/i })).toBeVisible()
        const compoundList = standaloneCard.getByRole('list', { name: /words with 私/i })
        await expect(compoundList).toBeVisible({ timeout: 30_000 })

        // Clicking another kanji inside compound words updates the standalone card and syncs ?kanji=.
        const relatedKanjiBtn = compoundList.locator('button').first()
        const relatedChar = (await relatedKanjiBtn.textContent())?.trim()
        expect(relatedChar).toBeTruthy()
        expect(relatedChar).not.toBe('私')
        await relatedKanjiBtn.click()
        await expect(standaloneCard.getByRole('img', { name: new RegExp(relatedChar!) })).toBeVisible()
        await expect(page).toHaveURL(new RegExp(`[?&]kanji=${encodeURIComponent(relatedChar!)}`))

        // Clicking Close removes the standalone card and strips ?kanji= from the URL.
        await standaloneCard.getByRole('button', { name: 'Close' }).click()
        await expect(standaloneCard).toHaveCount(0)
        await expect(page).not.toHaveURL(/[?&]kanji=/)

        // Re-opening ?kanji=私 and clicking a sample sentence transitions to the split-pane layout with one kanji panel.
        await page.goto('/analyzer?kanji=%E7%A7%81')
        await expect(standaloneCard).toBeVisible({ timeout: 30_000 })
        await page.getByRole('button', { name: SENTENCE }).click()

        const sidebar = page.locator('aside[aria-label="Kanji"]')
        await expect(sidebar).toBeVisible({ timeout: 30_000 })
        await expect(standaloneCard).toHaveCount(0)
        await expect(page.getByRole('heading', { name: 'Kanji' })).toHaveCount(1)
        await expect(page.getByRole('dialog')).toHaveCount(0)
    })

    test('clears stale kanji on new text, kanji-free romaji, and Clear while preserving ?q=&kanji= deep links', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)

        const sidebar = page.locator('aside[aria-label="Kanji"]')
        const standaloneCard = page.locator('section.ink-card').filter({ has: page.getByRole('heading', { name: 'Kanji' }) })
        const textarea = page.getByRole('textbox', { name: 'Text to read' })

        await expect(sidebar).toBeVisible({ timeout: 30_000 })

        // Click 図 in the word cards to pin it in the sidebar and sync ?kanji=.
        await page.locator('section[aria-labelledby="reader-words"]').getByRole('button', { name: /^図/ }).first().click()
        await expect(sidebar.getByRole('img', { name: /図/ })).toBeVisible()
        await expect(page).toHaveURL(/[?&]kanji=%E5%9B%B3/)

        // Replacing input with a new sentence clears stale 図 and shows 猫.
        await textarea.fill('猫が好きです。')
        await expect(sidebar.getByRole('img', { name: /猫/ })).toBeVisible({ timeout: 30_000 })
        await expect(sidebar.getByRole('img', { name: /図/ })).toHaveCount(0)
        await expect(page).not.toHaveURL(/[?&]kanji=/)

        // Pin 猫, then replace with kanji-free romaji: sidebar hides and ?kanji= is removed.
        await page.locator('section[aria-labelledby="reader-words"]').getByRole('button', { name: /^猫/ }).first().click()
        await expect(page).toHaveURL(/[?&]kanji=%E7%8C%AB/)
        await textarea.fill('watashi wa sushi ga tabetai desu')
        await expect(sidebar).toHaveCount(0, { timeout: 30_000 })
        await expect(standaloneCard).toHaveCount(0)
        await expect(page).not.toHaveURL(/[?&]kanji=/)

        // Analyze 猫が好きです。 again, pin 猫, then click Clear: no standalone kanji card appears and ?kanji= is stripped.
        await textarea.fill('猫が好きです。')
        await expect(sidebar.getByRole('img', { name: /猫/ })).toBeVisible({ timeout: 30_000 })
        await page.locator('section[aria-labelledby="reader-words"]').getByRole('button', { name: /^猫/ }).first().click()
        await expect(page).toHaveURL(/[?&]kanji=%E7%8C%AB/)
        await page.getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(sidebar).toHaveCount(0)
        await expect(standaloneCard).toHaveCount(0)
        await expect(page).not.toHaveURL(/[?&]kanji=/)

        // Deep link with both ?q= and ?kanji= keeps the requested kanji pinned after analysis completes.
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}&kanji=${encodeURIComponent('図')}`)
        await expect(sidebar).toBeVisible({ timeout: 30_000 })
        await expect(sidebar.getByRole('img', { name: /図/ })).toBeVisible()
        await expect(page).toHaveURL(/[?&]kanji=%E5%9B%B3/)
    })
    for (const viewport of [
        { width: 1280, height: 800 },
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
    ]) {
        test(`docks scrolled study bridge at bottom without duplicate bars at ${viewport.width}x${viewport.height}`, async ({ page }) => {
            await page.setViewportSize(viewport)
            await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)

            const wordsHeading = page.locator('#reader-words')
            await expect(wordsHeading).toBeVisible({ timeout: 30_000 })

            const wordSaveButtons = page.locator('section[aria-labelledby="reader-words"] button[aria-label="Save to review"]')
            await expect(wordSaveButtons.last()).toBeVisible()

            // Scroll to the bottom of #reader-words so the top StudyBridgeBar slot is above the viewport
            await wordSaveButtons.last().scrollIntoViewIfNeeded()
            await page.evaluate(() => window.scrollBy(0, 120))

            // Save a word while scrolled down -> floating bottom dock appears
            await wordSaveButtons.last().click()
            const dock = page.getByTestId('study-bridge-dock')
            await expect(dock).toBeVisible()
            await expect(dock.getByText('Review Deck · 1')).toBeVisible()
            await expect(dock.getByRole('link', { name: 'Practice words (1)' })).toBeVisible()
            await expect(dock.getByRole('button', { name: 'Manage' })).toBeVisible()

            // Save a second word -> count updates in place without page scroll jump
            const secondSaveBtn = wordSaveButtons.last()
            await secondSaveBtn.scrollIntoViewIfNeeded()
            const scrollBefore = await page.evaluate(() => window.scrollY)
            await secondSaveBtn.click()
            await expect(dock.getByText('Review Deck · 2')).toBeVisible()
            await expect(dock.getByRole('link', { name: 'Practice words (2)' })).toBeVisible()
            const scrollAfter = await page.evaluate(() => window.scrollY)
            expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(10)

            // Scroll to the bottom of the page -> footer attribution links remain reachable above the dock
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
            const footerLink = page.locator('footer a[href="mailto:hey@franprince.dev"]')
            await expect(footerLink).toBeVisible()
            const [footerBox, dockBox] = await Promise.all([footerLink.boundingBox(), dock.boundingBox()])
            expect(footerBox).not.toBeNull()
            expect(dockBox).not.toBeNull()
            expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(dockBox!.y + 2)

            // Scroll back to the top -> floating dock hides and inline StudyBridgeBar is visible without duplicates
            await page.evaluate(() => window.scrollTo(0, 0))
            await expect(dock).toHaveCount(0)
            await page.getByTestId('study-bridge-bar').scrollIntoViewIfNeeded()
            await expect(page.getByTestId('study-bridge-bar')).toBeVisible()
            await expect(dock).toHaveCount(0)
        })
    }

    test('hoists Practice saved kanji above the fold in desktop aside and mobile KanjiSheet above the dock', async ({ page }) => {
        // Desktop aside check
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)

        const sidebar = page.locator('aside[aria-label="Kanji"]')
        await expect(sidebar).toBeVisible({ timeout: 30_000 })
        await sidebar.getByRole('button', { name: 'Save to review' }).click()

        const desktopPracticeLink = sidebar.getByRole('link', { name: /Practice saved kanji/i })
        await expect(desktopPracticeLink).toBeVisible()
        const [asideBox, desktopLinkBox] = await Promise.all([
            sidebar.boundingBox(),
            desktopPracticeLink.boundingBox(),
        ])
        expect(asideBox).not.toBeNull()
        expect(desktopLinkBox).not.toBeNull()
        expect(desktopLinkBox!.y).toBeGreaterThanOrEqual(asideBox!.y)
        expect(desktopLinkBox!.y + desktopLinkBox!.height).toBeLessThanOrEqual(asideBox!.y + asideBox!.height)

        // Mobile KanjiSheet check with active floating dock
        await page.setViewportSize({ width: 390, height: 844 })
        await page.evaluate(() => localStorage.clear())
        await page.goto(`/analyzer?q=${encodeURIComponent(SENTENCE)}`)
        await expect(page.locator('#reader-words')).toBeVisible({ timeout: 30_000 })

        const wordSaveBtn = page.locator('section[aria-labelledby="reader-words"] button[aria-label="Save to review"]').last()
        await wordSaveBtn.scrollIntoViewIfNeeded()
        await page.evaluate(() => window.scrollBy(0, 120))
        await wordSaveBtn.click()
        const dock = page.getByTestId('study-bridge-dock')
        await expect(dock).toBeVisible()

        // Tap a kanji pill on a visible word card to open KanjiSheet
        const kanjiBtn = page.locator('section[aria-labelledby="reader-words"] button[title^="Kanji "]').last()
        await kanjiBtn.scrollIntoViewIfNeeded()
        await kanjiBtn.click()

        const dialog = page.getByRole('dialog')
        await expect(dialog).toBeVisible()

        // KanjiSheet must sit above the floating dock in stacking order
        const [dialogZ, dockZ] = await Promise.all([
            dialog.evaluate((el) => Number(getComputedStyle(el).zIndex) || 0),
            dock.locator('..').evaluate((el) => Number(getComputedStyle(el).zIndex) || 0),
        ])
        expect(dialogZ).toBeGreaterThan(dockZ)

        // Save kanji inside KanjiSheet -> Practice saved kanji appears above the sheet scroll fold
        await dialog.getByRole('button', { name: 'Save to review' }).click()
        const mobilePracticeLink = dialog.getByRole('link', { name: /Practice saved kanji/i })
        await expect(mobilePracticeLink).toBeVisible()
        const [sheetBox, mobileLinkBox] = await Promise.all([
            dialog.boundingBox(),
            mobilePracticeLink.boundingBox(),
        ])
        expect(sheetBox).not.toBeNull()
        expect(mobileLinkBox).not.toBeNull()
        expect(mobileLinkBox!.y).toBeGreaterThanOrEqual(sheetBox!.y)
        expect(mobileLinkBox!.y + mobileLinkBox!.height).toBeLessThanOrEqual(sheetBox!.y + sheetBox!.height)
    })

    test('syncs scroll-padding-bottom, places floating dock after results in DOM order, and scrolls off-screen back link into view on keyboard storage-error dismiss', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`/analyzer?from=words&q=${encodeURIComponent(SENTENCE)}`)

        const wordsHeading = page.locator('#reader-words')
        await expect(wordsHeading).toBeVisible({ timeout: 30_000 })

        const wordSaveButtons = page.locator('section[aria-labelledby="reader-words"] button[aria-label="Save to review"]')
        await expect(wordSaveButtons.last()).toBeVisible()

        // Scroll past the inline bar and save a word to activate the floating dock
        await wordSaveButtons.last().scrollIntoViewIfNeeded()
        await page.evaluate(() => window.scrollBy(0, 120))
        await wordSaveButtons.last().click()

        const dock = page.getByTestId('study-bridge-dock')
        const inlineBar = page.getByTestId('study-bridge-bar')
        await expect(dock).toBeVisible()

        // Verify computed scroll-padding-bottom syncs with --study-dock-offset and covers dock clearance
        const dockMetrics = await page.evaluate(() => {
            const root = document.documentElement
            const dockOffsetVar = root.style.getPropertyValue('--study-dock-offset').trim()
            const computedScrollPaddingBottom = getComputedStyle(root).scrollPaddingBottom
            const wordsSection = document.querySelector('section[aria-labelledby="reader-words"]')
            const dockEl = document.querySelector('[data-testid="study-bridge-dock"]')
            const dockRect = dockEl?.getBoundingClientRect()
            const dockFollowsResults = Boolean(
                wordsSection &&
                dockEl &&
                (wordsSection.compareDocumentPosition(dockEl) & Node.DOCUMENT_POSITION_FOLLOWING),
            )
            return {
                dockOffsetVar,
                computedScrollPaddingBottom,
                dockFollowsResults,
                dockTop: dockRect?.top ?? 0,
                viewportHeight: window.innerHeight,
            }
        })

        const expectedMinClearance = Math.ceil(dockMetrics.viewportHeight - dockMetrics.dockTop)
        expect(dockMetrics.dockOffsetVar).toMatch(/^\d+px$/)
        expect(Number.parseFloat(dockMetrics.computedScrollPaddingBottom)).toBe(
            Number.parseFloat(dockMetrics.dockOffsetVar),
        )
        expect(Number.parseFloat(dockMetrics.computedScrollPaddingBottom)).toBeGreaterThanOrEqual(
            expectedMinClearance,
        )
        expect(dockMetrics.dockFollowsResults).toBe(true)
        await expect(inlineBar).toHaveAttribute('aria-hidden', 'true')
        await expect(inlineBar).toHaveAttribute('inert', '')

        // Scrolling up just enough for the bottom edge of the inline bar to enter the viewport while focus
        // is on the dock Manage button must still scroll the clipped inline Manage button fully into view
        const dockManageBtn = dock.getByRole('button', { name: 'Manage' })
        await dockManageBtn.focus()
        await expect(dockManageBtn).toBeFocused()
        await page.evaluate(() => {
            const bar = document.querySelector('[data-testid="study-bridge-bar"]')
            if (!bar) return
            const barBottomDocY = bar.getBoundingClientRect().bottom + window.scrollY
            window.scrollTo(0, Math.max(0, Math.floor(barBottomDocY - 6)))
        })
        await expect(dock).toHaveCount(0)
        const inlineManageBtn = inlineBar.getByRole('button', { name: 'Manage' })
        await expect(inlineManageBtn).toBeFocused()
        const inlineManageBox = await inlineManageBtn.boundingBox()
        expect(inlineManageBox).not.toBeNull()
        expect(inlineManageBox!.y).toBeGreaterThanOrEqual(0)
        expect(inlineManageBox!.y + inlineManageBox!.height).toBeLessThanOrEqual(800)

        // Scrolling back to top hides the dock and clears scroll-padding-bottom
        await page.evaluate(() => window.scrollTo(0, 0))
        await expect(dock).toHaveCount(0)
        const undockedMetrics = await page.evaluate(() => ({
            dockOffsetVar: document.documentElement.style.getPropertyValue('--study-dock-offset').trim(),
            computedScrollPaddingBottom: getComputedStyle(document.documentElement).scrollPaddingBottom,
        }))
        expect(undockedMetrics.dockOffsetVar).toBe('')
        expect(Number.parseFloat(undockedMetrics.computedScrollPaddingBottom) || 0).toBe(0)
        await expect(inlineBar).not.toHaveAttribute('inert')
        await expect(inlineBar).not.toHaveAttribute('aria-hidden')

        // Empty deck + fromModule + storage error in dock: keyboard dismiss scrolls off-screen back link into view
        const removeWordBtn = page.locator('section[aria-labelledby="reader-words"] button[aria-label="Remove from review"]').last()
        await removeWordBtn.scrollIntoViewIfNeeded()
        await removeWordBtn.click()
        await expect(inlineBar.getByText(/Review Deck/)).toHaveCount(0)

        await page.evaluate(() => {
            Storage.prototype.setItem = () => {
                const err = new Error('quota')
                err.name = 'QuotaExceededError'
                throw err
            }
        })
        await wordSaveButtons.last().scrollIntoViewIfNeeded()
        await page.evaluate(() => window.scrollBy(0, 120))
        await wordSaveButtons.last().click()

        await expect(dock).toBeVisible()
        const dockDismissBtn = dock.getByRole('button', { name: 'Dismiss storage warning' })
        await dockDismissBtn.focus()
        await page.keyboard.press('Enter')

        await expect(dock).toHaveCount(0)
        const backLink = inlineBar.getByRole('link', { name: /Back to Words Practice/i })
        await expect(backLink).toBeFocused()
        const backBox = await backLink.boundingBox()
        expect(backBox).not.toBeNull()
        expect(backBox!.y).toBeGreaterThanOrEqual(0)
        expect(backBox!.y + backBox!.height).toBeLessThanOrEqual(800)
    })

    test('turns Kana IME off in English and Romaji modes, preserves text, and skips Kuromoji assets on direct English links', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('/analyzer')

        const textarea = page.getByLabel('Text to read')
        const imeButton = page.getByRole('button', { name: 'Kana IME' })
        const imeHint = page.getByText('Type romaji for kana, then Space or ↓ for kanji')
        const autoRadio = page.getByRole('radio', { name: /^Auto$/i })
        const romajiRadio = page.getByRole('radio', { name: /^Romaji$/i })
        const englishRadio = page.getByRole('radio', { name: /^English$/i })

        // Enable Kana IME and type romaji -> converts to kana.
        await imeButton.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'true')
        await expect(imeHint).toBeVisible()
        await textarea.pressSequentially('neko')
        await expect(textarea).toHaveValue('ねこ')

        // Switch to English mode -> Kana IME suspends, hint hides, saved preference stays true, text stays intact, Latin typing is unconverted.
        await englishRadio.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'false')
        await expect(imeHint).toHaveCount(0)
        expect(await page.evaluate(() => localStorage.getItem('reader-ime'))).toBe('true')
        await expect(textarea).toHaveValue('ねこ')
        await textarea.click()
        await textarea.pressSequentially(' cat')
        await expect(textarea).toHaveValue('ねこ cat')

        // Reloading /analyzer restores Kana IME because switching to English did not overwrite the saved preference.
        await page.goto('/analyzer')
        await expect(imeButton).toHaveAttribute('aria-pressed', 'true')
        await expect(imeHint).toBeVisible()

        // Clicking Kana IME while suspended in English mode re-activates it and switches back to Auto.
        await englishRadio.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'false')
        await imeButton.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'true')
        await expect(autoRadio).toHaveAttribute('aria-checked', 'true')

        // Switching to Romaji suspends Kana IME and leaves Latin typing unconverted while preserving saved preference.
        await romajiRadio.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'false')
        await expect(imeHint).toHaveCount(0)
        expect(await page.evaluate(() => localStorage.getItem('reader-ime'))).toBe('true')
        await textarea.fill('')
        await textarea.click()
        await textarea.pressSequentially('watashi')
        await expect(textarea).toHaveValue('watashi')

        // Returning to Auto restores Kana IME automatically.
        await autoRadio.click()
        await expect(imeButton).toHaveAttribute('aria-pressed', 'true')
        await expect(imeHint).toBeVisible()

        // Direct English URL with saved reader-ime=true loads with Kana IME off, 0 storage writes, and 0 Kuromoji dict fetches.
        const dictRequests: string[] = []
        page.on('response', (res) => {
            if (res.url().includes('/reader/dict/')) dictRequests.push(res.url())
        })
        await page.evaluate(() => localStorage.setItem('reader-ime', 'true'))
        await page.goto('/analyzer?q=remember&m=english')
        await expect(englishRadio).toHaveAttribute('aria-checked', 'true')
        await expect(imeButton).toHaveAttribute('aria-pressed', 'false')
        await expect(imeHint).toHaveCount(0)
        await expect(page.locator('#main-content').getByText(/remember/i).first()).toBeVisible({ timeout: 30_000 })
        expect(await page.evaluate(() => localStorage.getItem('reader-ime'))).toBe('true')
        expect(dictRequests).toEqual([])
    })

    test('filters non-dictionary kanji chips and opens kanji inspector for dictionary kanji', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(`/analyzer?q=${encodeURIComponent('人々、一ヶ月、嘘')}`)

        const main = page.locator('#main-content')
        const chipFor = (char: string) => main.locator(`button[title="Show ${char} in the kanji panel"]`)

        await expect(chipFor('人').first()).toBeVisible({ timeout: 30_000 })
        await expect(chipFor('一').first()).toBeVisible()
        await expect(chipFor('月').first()).toBeVisible()

        // Non-dictionary iteration/counter marks and non-Joyo kanji do not render clickable dead-end chips.
        await expect(chipFor('々')).toHaveCount(0)
        await expect(chipFor('ヶ')).toHaveCount(0)
        await expect(chipFor('嘘')).toHaveCount(0)

        // Word breakdown for 嘘 still renders its entry text even without kanji chips.
        await expect(main.getByText('嘘').first()).toBeVisible()

        // Clicking a valid dictionary kanji chip opens the inspector with details and save action.
        await chipFor('人').first().click()
        const inspector = page.locator('aside[aria-label="Kanji"]')
        await expect(inspector).toBeVisible()
        await expect(inspector.getByRole('img', { name: /stroke order/i })).toBeVisible()
        await expect(inspector.getByText('JLPT N5')).toBeVisible()
        await expect(inspector.getByRole('button', { name: /save to review/i })).toBeVisible()
        await expect(inspector.getByText('Details are not available for this character.')).toHaveCount(0)
    })

    test('opens default language options on focus, shows empty state, and stays inside 320px and 390px viewports in Sentence and Lyrics views', async ({ page }) => {
        const LYRICS = '桜の花が咲いた\n春の風が吹く\n新しい朝が来る'
        const modes = [
            { name: 'sentence', query: SENTENCE },
            { name: 'lyrics', query: LYRICS },
        ]
        const widths = [390, 320]

        for (const width of widths) {
            await page.setViewportSize({ width, height: 844 })
            for (const mode of modes) {
                await page.goto(`/analyzer?q=${encodeURIComponent(mode.query)}`)
                const combobox = page.getByRole('combobox', { name: 'Other language' })
                await expect(combobox).toBeVisible({ timeout: 30_000 })

                // Focusing with an empty query immediately opens up to 8 default supported languages.
                await combobox.click()
                const listbox = page.getByRole('listbox', { name: 'Translation languages' })
                await expect(listbox).toBeVisible()
                const optionCount = await listbox.getByRole('option').count()
                expect(optionCount).toBeGreaterThan(0)
                expect(optionCount).toBeLessThanOrEqual(8)

                // Dropdown stays completely inside the viewport with zero horizontal overflow.
                const box = await listbox.boundingBox()
                expect(box).not.toBeNull()
                expect(box!.x).toBeGreaterThanOrEqual(0)
                expect(box!.x + box!.width).toBeLessThanOrEqual(width)
                const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
                expect(overflow).toBeLessThanOrEqual(0)

                // Unmatched query keeps the dropdown open with the muted empty-state message and clears active option.
                await combobox.fill('klingon')
                await expect(listbox).toHaveCount(0)
                const emptyMsg = page.getByRole('group', { name: 'Translation language' }).getByText('No matching languages')
                await expect(emptyMsg).toBeVisible()
                await expect(
                    page.locator('[data-live-announcer] [role="status"]').filter({ hasText: 'No matching languages' }),
                ).toHaveCount(1)
                await expect(combobox).toHaveAttribute('aria-expanded', 'false')

                const emptyBox = await emptyMsg.locator('..').boundingBox()
                expect(emptyBox).not.toBeNull()
                expect(emptyBox!.x).toBeGreaterThanOrEqual(0)
                expect(emptyBox!.x + emptyBox!.width).toBeLessThanOrEqual(width)

                // Selecting a language via Enter saves it, closes the menu, retains focus, and typing reopens suggestions.
                await combobox.fill('espanol')
                await expect(listbox).toBeVisible()
                await expect(listbox.getByRole('option').first()).toContainText('Español')
                await page.keyboard.press('Enter')
                await expect(listbox).toHaveCount(0)
                await expect(combobox).toBeFocused()

                await page.keyboard.type('fr')
                await expect(listbox).toBeVisible()
                await expect(listbox.getByRole('option').first()).toContainText('Français')
                await page.keyboard.press('Escape')
                await expect(listbox).toHaveCount(0)
                await expect(combobox).toBeFocused()
            }
        }
    })
})
