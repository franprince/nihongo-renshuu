import { test, expect } from '../fixtures'
import { mockWordset, kanji } from '../fixtures/practice'
import type { Locator, Page } from '@playwright/test'

const THEMES = ['notebook', 'notebook-dark', 'notebook-indigo', 'midnight'] as const

type FocusAudit = {
    tag: string
    id: string
    testId: string | null
    outlineStyle: string
    outlineWidth: number
    outlineOffset: number
    outlineColor: string
    backgroundColor: string
    contrast: number
    clippedBy: string | null
}

async function applyTheme(page: Page, theme: (typeof THEMES)[number]) {
    await page.addInitScript((value) => {
        localStorage.setItem('theme', value)
    }, theme)
}

async function focusViaKeyboard(page: Page, target: Locator) {
    // Establish keyboard modality so :focus-visible matches when focusing the target.
    await page.keyboard.press('Tab')
    await target.focus()
    await expect(target).toBeFocused()
}

async function inspectFocusedElement(page: Page): Promise<FocusAudit> {
    return page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!

        const parseRgba = (color: string): [number, number, number, number] | null => {
            if (!color || color === 'transparent') return [0, 0, 0, 0]
            ctx.clearRect(0, 0, 1, 1)
            ctx.fillStyle = color
            ctx.fillRect(0, 0, 1, 1)
            const data = ctx.getImageData(0, 0, 1, 1).data
            return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 255) / 255]
        }

        const toLinear = (channel: number) => {
            const s = channel / 255
            return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
        }

        const luminance = ([r, g, b]: [number, number, number]) =>
            0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)

        const contrastRatio = (c1: [number, number, number], c2: [number, number, number]) => {
            const l1 = luminance(c1)
            const l2 = luminance(c2)
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
        }

        const resolveOpaqueBackground = (start: Element | null): [number, number, number] => {
            let current: Element | null = start
            while (current) {
                const bg = parseRgba(getComputedStyle(current).backgroundColor)
                if (bg && bg[3] >= 0.9) return [bg[0], bg[1], bg[2]]
                current = current.parentElement
            }
            return [255, 255, 255]
        }

        const el = document.activeElement as HTMLElement | null
        if (!el) throw new Error('No activeElement')

        const style = getComputedStyle(el)
        const outlineWidth = parseFloat(style.outlineWidth) || 0
        const outlineOffset = parseFloat(style.outlineOffset) || 0
        const outlineRgba = parseRgba(style.outlineColor) ?? [0, 0, 0, 1]
        // Outer outlines sit over the parent's background; inset outlines sit over the element's own background.
        const bgRgb = resolveOpaqueBackground(outlineOffset < 0 ? el : el.parentElement)
        const contrast = contrastRatio([outlineRgba[0], outlineRgba[1], outlineRgba[2]], bgRgb)

        // Check whether an ancestor with overflow: hidden/clip clips the focus outline box.
        let clippedBy: string | null = null
        const rect = el.getBoundingClientRect()
        const outward = Math.max(0, outlineOffset + outlineWidth)
        if (outward > 0) {
            const outlineRect = {
                left: rect.left - outward,
                right: rect.right + outward,
                top: rect.top - outward,
                bottom: rect.bottom + outward,
            }
            let ancestor = el.parentElement
            while (ancestor && ancestor !== document.documentElement) {
                const aStyle = getComputedStyle(ancestor)
                const clipsX = aStyle.overflowX === 'hidden' || aStyle.overflowX === 'clip'
                const clipsY = aStyle.overflowY === 'hidden' || aStyle.overflowY === 'clip'
                if (clipsX || clipsY) {
                    const aRect = ancestor.getBoundingClientRect()
                    const clippedX = clipsX && (outlineRect.left < aRect.left - 0.5 || outlineRect.right > aRect.right + 0.5)
                    const clippedY = clipsY && (outlineRect.top < aRect.top - 0.5 || outlineRect.bottom > aRect.bottom + 0.5)
                    if (clippedX || clippedY) {
                        clippedBy = `${ancestor.tagName.toLowerCase()}.${ancestor.className}`
                        break
                    }
                }
                ancestor = ancestor.parentElement
            }
        }

        return {
            tag: el.tagName.toLowerCase(),
            id: el.id,
            testId: el.getAttribute('data-testid'),
            outlineStyle: style.outlineStyle,
            outlineWidth,
            outlineOffset,
            outlineColor: style.outlineColor,
            backgroundColor: `rgb(${bgRgb.join(', ')})`,
            contrast: Number(contrast.toFixed(2)),
            clippedBy,
        }
    })
}

function expectVisibleUnclippedFocus(audit: FocusAudit, label: string) {
    expect(audit.outlineStyle, `${label} should have visible outline-style`).not.toBe('none')
    expect(audit.outlineWidth, `${label} should have outline-width >= 2px`).toBeGreaterThanOrEqual(2)
    expect(audit.clippedBy, `${label} should not be clipped by overflow: hidden`).toBeNull()
    expect(audit.contrast, `${label} should have >= 3:1 outline contrast (${audit.outlineColor} on ${audit.backgroundColor})`).toBeGreaterThanOrEqual(3)
}

test.describe('Keyboard focus visibility and contrast', () => {
    for (const theme of THEMES) {
        test(`shows visible, unclipped >=3:1 focus outlines across routes in ${theme} theme`, async ({ page }) => {
            await applyTheme(page, theme)
            await mockWordset(page)
            await page.route('**/kanji-n*.json', route => route.fulfill({ json: kanji }))

            // /words: language switcher, settings trigger, word answer input, ink-button
            await page.goto('/words')
            await expect(page.locator('#word-answer')).toBeVisible()
            await expect(page.getByTestId('question-display')).toHaveText('あいう')
            for (const { name, locator } of [
                { name: '.theme-trigger', locator: page.locator('.theme-trigger') },
                { name: '.lang-switch button', locator: page.locator('.lang-switch button').first() },
                { name: 'settings-trigger', locator: page.getByTestId('settings-trigger') },
                { name: 'input#word-answer', locator: page.locator('#word-answer') },
                { name: '.ink-button (Skip)', locator: page.getByRole('button', { name: 'Skip', exact: true }) },
            ]) {
                await focusViaKeyboard(page, locator)
                expectVisibleUnclippedFocus(await inspectFocusedElement(page), `${theme} /words ${name}`)
            }

            // /dates: date answer input and action button
            await page.goto('/dates')
            await expect(page.locator('#date-answer')).toBeVisible()
            await focusViaKeyboard(page, page.locator('#date-answer'))
            expectVisibleUnclippedFocus(await inspectFocusedElement(page), `${theme} /dates input#date-answer`)

            // /numbers: keypad button and settings trigger
            await page.goto('/numbers')
            await expect(page.locator('#number-pad button').first()).toBeVisible()
            await focusViaKeyboard(page, page.locator('#number-pad button').first())
            expectVisibleUnclippedFocus(await inspectFocusedElement(page), `${theme} /numbers .pad-key`)

            // /kanji: choice card and settings trigger
            await page.goto('/kanji')
            await expect(page.locator('#kanji-options button').first()).toBeVisible()
            await expect(page.locator('#main-content[data-hydrated]')).toBeAttached()
            await focusViaKeyboard(page, page.locator('#kanji-options button').first())
            expectVisibleUnclippedFocus(await inspectFocusedElement(page), `${theme} /kanji .choice-card`)

            // /reader (redirects to /analyzer): seg-switch, JapaneseTextarea, and LanguagePicker
            await page.goto(`/reader?q=${encodeURIComponent('私は昨日、図書館で日本語の本を読んでいました。')}`)
            await expect(page).toHaveURL(/\/analyzer/)
            const textarea = page.getByRole('textbox', { name: 'Text to read' })
            await expect(textarea).toBeVisible({ timeout: 30_000 })

            for (const { name, locator } of [
                { name: '.seg-switch button (first)', locator: page.locator('.seg-switch button').first() },
                { name: '.seg-switch button (last)', locator: page.locator('.seg-switch button').last() },
                { name: 'JapaneseTextarea', locator: textarea },
            ]) {
                await focusViaKeyboard(page, locator)
                expectVisibleUnclippedFocus(await inspectFocusedElement(page), `${theme} /reader ${name}`)
            }

            const combobox = page.getByRole('combobox', { name: 'Other language' })
            await expect(combobox).toBeVisible({ timeout: 30_000 })
            await focusViaKeyboard(page, combobox)
            expectVisibleUnclippedFocus(await inspectFocusedElement(page), `${theme} /reader LanguagePicker`)
        })
    }

    test('preserves unfocused notebook visual styling without border, radius, or shadow regressions', async ({ page }) => {
        await applyTheme(page, 'notebook')
        await mockWordset(page)
        await page.goto('/words')
        await expect(page.locator('#word-answer')).toBeVisible()

        // Blur any auto-focused input so we check unfocused styling.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

        const styles = await page.evaluate(() => {
            const card = document.querySelector('.ink-card')!
            const button = document.querySelector('[data-testid="settings-trigger"]')!
            const answer = document.querySelector('#word-answer')!
            const langSwitch = document.querySelector('.lang-switch')!
            const langFirst = langSwitch.firstElementChild!
            const langLast = langSwitch.lastElementChild!

            const cs = (el: Element) => getComputedStyle(el)
            return {
                card: { borderRadius: cs(card).borderRadius, boxShadow: cs(card).boxShadow, borderTopWidth: cs(card).borderTopWidth },
                button: { borderRadius: cs(button).borderRadius, boxShadow: cs(button).boxShadow },
                answer: { borderTopWidth: cs(answer).borderTopWidth, borderBottomWidth: cs(answer).borderBottomWidth, borderRadius: cs(answer).borderRadius, boxShadow: cs(answer).boxShadow },
                langSwitch: { overflow: cs(langSwitch).overflow, borderRadius: cs(langSwitch).borderRadius, gap: cs(langSwitch).gap },
                langFirst: { borderTopLeftRadius: cs(langFirst).borderTopLeftRadius, borderBottomLeftRadius: cs(langFirst).borderBottomLeftRadius },
                langLast: { borderTopRightRadius: cs(langLast).borderTopRightRadius, borderBottomRightRadius: cs(langLast).borderBottomRightRadius },
            }
        })

        expect(styles.card.borderRadius).toBe('16px')
        expect(styles.card.borderTopWidth).toBe('1px')
        expect(styles.card.boxShadow).not.toBe('none')

        expect(styles.button.borderRadius).toBe('10px')
        expect(styles.button.boxShadow).not.toBe('none')

        expect(styles.answer.borderTopWidth).toBe('0px')
        expect(styles.answer.borderBottomWidth).toBe('2px')
        expect(styles.answer.borderRadius).toBe('0px')
        expect(styles.answer.boxShadow).toBe('none')

        expect(styles.langSwitch.overflow).toBe('visible')
        expect(styles.langSwitch.borderRadius).toBe('9999px')
        expect(styles.langSwitch.gap).toBe('0px')
        expect(styles.langFirst.borderTopLeftRadius).toBe('9999px')
        expect(styles.langLast.borderTopRightRadius).toBe('9999px')

        // Open practice settings dialog and verify unfocused notebook dialog styling
        await page.getByTestId('settings-trigger').click()
        const dialog = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
        await expect(dialog).toBeVisible()
        const dialogStyles = await dialog.evaluate((el) => {
            const s = getComputedStyle(el)
            return { borderRadius: s.borderRadius, boxShadow: s.boxShadow }
        })
        expect(dialogStyles.borderRadius).toBe('20px')
        expect(dialogStyles.boxShadow).not.toBe('none')
    })

    test('retains visible focus outlines under forced-colors: active emulation', async ({ page }) => {
        await page.emulateMedia({ forcedColors: 'active' })
        await applyTheme(page, 'notebook')
        await mockWordset(page)
        await page.goto('/words')
        await expect(page.locator('#word-answer')).toBeVisible()

        for (const locator of [
            page.locator('.lang-switch button').first(),
            page.getByTestId('settings-trigger'),
            page.locator('#word-answer'),
            page.getByRole('button', { name: 'Skip', exact: true }),
        ]) {
            await focusViaKeyboard(page, locator)
            const audit = await inspectFocusedElement(page)
            expect(audit.outlineStyle).not.toBe('none')
            expect(audit.outlineWidth).toBeGreaterThanOrEqual(2)
        }
    })

    const LYRICS_24_LINES = Array.from({ length: 24 }, (_, i) =>
        `第${i + 1}行の音楽を静かな夜に聴いています。`,
    ).join('\n')

    for (const viewport of [
        { width: 1280, height: 720, label: 'desktop 1280x720' },
        { width: 375, height: 812, label: 'mobile 375x812' },
    ]) {
        test(`keeps focused lyrics controls below sticky toolbar when reverse-tabbing (${viewport.label})`, async ({ page }) => {
            await page.setViewportSize({ width: viewport.width, height: viewport.height })
            await page.goto(`/analyzer?q=${encodeURIComponent(LYRICS_24_LINES)}`)

            const lyricsList = page.getByRole('list', { name: 'Lyrics' })
            await expect(lyricsList).toBeVisible({ timeout: 30_000 })
            await expect(lyricsList.locator('ruby').first()).toBeVisible({ timeout: 30_000 })
            await page.evaluate(() => document.fonts.ready)

            // Verify dynamic --sticky-header-offset is applied on html scroll-padding-top
            const headerMetrics = await page.evaluate(() => {
                const toolbar = document.querySelector('.sticky.top-0') as HTMLElement | null
                const toolbarHeight = toolbar ? toolbar.getBoundingClientRect().height : 0
                const scrollPaddingTop = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
                return { toolbarHeight, scrollPaddingTop }
            })
            expect(headerMetrics.toolbarHeight).toBeGreaterThan(0)
            expect(headerMetrics.scrollPaddingTop).toBeGreaterThanOrEqual(Math.ceil(headerMetrics.toolbarHeight) + 12)

            // Focus the summary immediately after the lyrics list, then reverse-tab through the entire lyrics list
            const summaryAfterList = page.locator('details > summary').first()
            await summaryAfterList.scrollIntoViewIfNeeded()
            await focusViaKeyboard(page, summaryAfterList)

            let wordButtonsChecked = 0
            let speakButtonsChecked = 0
            const obscured: Array<{ label: string; top: number; outlineTop: number; toolbarBottom: number }> = []

            for (let step = 0; step < 300; step++) {
                await page.keyboard.press('Shift+Tab')
                const info = await page.evaluate(() => {
                    const list = document.querySelector('[role="list"][aria-label="Lyrics"]')
                    const toolbar = document.querySelector('.sticky.top-0')
                    const active = document.activeElement as HTMLElement | null
                    if (!list || !toolbar || !active || !list.contains(active)) {
                        return { insideList: false as const }
                    }
                    const rect = active.getBoundingClientRect()
                    const toolbarRect = toolbar.getBoundingClientRect()
                    const style = getComputedStyle(active)
                    const outlineWidth = parseFloat(style.outlineWidth) || 0
                    const outlineOffset = parseFloat(style.outlineOffset) || 0
                    const outward = Math.max(0, outlineOffset + outlineWidth)
                    const isSpeakButton = (active.getAttribute('aria-label') ?? '').startsWith('Listen to line')
                    const isWordButton = active.tagName === 'BUTTON' && active.hasAttribute('aria-pressed') && !isSpeakButton
                    return {
                        insideList: true as const,
                        isWordButton,
                        isSpeakButton,
                        label: active.getAttribute('aria-label') || active.textContent?.trim() || active.tagName,
                        top: rect.top,
                        bottom: rect.bottom,
                        outlineTop: rect.top - outward,
                        toolbarBottom: toolbarRect.bottom,
                        viewportHeight: window.innerHeight,
                    }
                })

                if (!info.insideList) break
                if (info.isWordButton) wordButtonsChecked++
                if (info.isSpeakButton) speakButtonsChecked++

                if (info.top < info.toolbarBottom - 0.5 || info.outlineTop < info.toolbarBottom - 0.5) {
                    obscured.push({
                        label: info.label,
                        top: Number(info.top.toFixed(1)),
                        outlineTop: Number(info.outlineTop.toFixed(1)),
                        toolbarBottom: Number(info.toolbarBottom.toFixed(1)),
                    })
                }
                expect(info.bottom, `Focused control "${info.label}" should be inside viewport`).toBeLessThanOrEqual(info.viewportHeight + 1)
            }

            expect(wordButtonsChecked, 'Should have reverse-tabbed through word buttons').toBeGreaterThanOrEqual(24)
            expect(speakButtonsChecked, 'Should have reverse-tabbed through all 24 SpeakButtons').toBe(24)
            expect(obscured, `No focused lyrics controls should be obscured by sticky toolbar`).toEqual([])
        })
    }

    for (const scenario of [
        {
            label: 'desktop kanji aside (1280x680)',
            viewport: { width: 1280, height: 680 },
            url: `/analyzer?q=${encodeURIComponent('日本語の本を読んでいます。')}`,
            containerSelector: 'aside[aria-label="Kanji"]',
            cueTestId: 'kanji-panel-scroll-cue',
        },
        {
            label: 'mobile KanjiSheet (390x844)',
            viewport: { width: 390, height: 844 },
            url: `/analyzer?q=${encodeURIComponent('日本語の本を読んでいます。')}&kanji=${encodeURIComponent('日')}`,
            containerSelector: '[role="dialog"]',
            cueTestId: 'kanji-sheet-scroll-cue',
        },
    ]) {
        test(`keeps focused example-word kanji buttons above scroll cue overlay in ${scenario.label}`, async ({ page }) => {
            await page.setViewportSize(scenario.viewport)
            await page.goto(scenario.url)

            const container = page.locator(scenario.containerSelector).first()
            await expect(container).toBeVisible({ timeout: 30_000 })

            const exampleButtons = container.locator('ul button')
            await expect(exampleButtons.first()).toBeVisible({ timeout: 30_000 })

            const scrollCue = page.getByTestId(scenario.cueTestId)
            await expect(scrollCue).toBeVisible({ timeout: 30_000 })

            const scrollPaddingBottom = await container.evaluate((root) => {
                const scroller = root.querySelector('.overflow-y-auto') as HTMLElement | null
                return scroller ? parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0 : 0
            })
            expect(scrollPaddingBottom, 'ScrollCueContainer scrollport should apply 64px scroll-padding-bottom').toBe(64)

            const buttonCount = await exampleButtons.count()
            expect(buttonCount, 'Should have multiple example-word kanji buttons to tab through').toBeGreaterThanOrEqual(6)

            const inspectStep = async () =>
                page.evaluate(({ containerSelector, cueTestId }) => {
                    const root = document.querySelector(containerSelector)
                    const scroller = root?.querySelector('.overflow-y-auto') as HTMLElement | null
                    const active = document.activeElement as HTMLElement | null
                    if (!root || !scroller || !active || !scroller.contains(active)) {
                        return { insideScroller: false as const }
                    }
                    const cue = document.querySelector(`[data-testid="${cueTestId}"]`) as HTMLElement | null
                    const rect = active.getBoundingClientRect()
                    const scrollerRect = scroller.getBoundingClientRect()
                    const style = getComputedStyle(active)
                    const outlineWidth = parseFloat(style.outlineWidth) || 0
                    const outlineOffset = parseFloat(style.outlineOffset) || 0
                    const outward = Math.max(0, outlineOffset + outlineWidth)
                    const cueRect = cue ? cue.getBoundingClientRect() : null
                    return {
                        insideScroller: true as const,
                        inExamplesList: Boolean(active.closest('ul')),
                        label: active.getAttribute('aria-label') || active.textContent?.trim() || active.tagName,
                        top: rect.top,
                        bottom: rect.bottom,
                        outlineBottom: rect.bottom + outward,
                        scrollerTop: scrollerRect.top,
                        scrollerBottom: scrollerRect.bottom,
                        cueVisible: Boolean(cueRect && cueRect.height > 0),
                        cueTop: cueRect ? cueRect.top : null,
                    }
                }, { containerSelector: scenario.containerSelector, cueTestId: scenario.cueTestId })

            const obscured: Array<{ direction: 'Tab' | 'Shift+Tab'; label: string; bottom: number; outlineBottom: number; cueTop: number }> = []
            let forwardChecked = 0
            let checkedWhileCueVisible = 0
            let sawCueHidden = false

            // Start keyboard focus on the first control inside the scroll container and Tab forward through all buttons.
            await focusViaKeyboard(page, container.locator('.overflow-y-auto button, .overflow-y-auto a').first())

            for (let step = 0; step < buttonCount + 15; step++) {
                const info = await inspectStep()
                if (!info.insideScroller) break
                if (info.inExamplesList) {
                    forwardChecked++
                    if (info.cueVisible && info.cueTop !== null) {
                        checkedWhileCueVisible++
                        if (info.bottom > info.cueTop + 0.5 || info.outlineBottom > info.cueTop + 0.5) {
                            obscured.push({
                                direction: 'Tab',
                                label: info.label,
                                bottom: Number(info.bottom.toFixed(1)),
                                outlineBottom: Number(info.outlineBottom.toFixed(1)),
                                cueTop: Number(info.cueTop.toFixed(1)),
                            })
                        }
                    } else {
                        sawCueHidden = true
                    }
                    expect(info.top, `Focused button "${info.label}" should be inside scrollport top`).toBeGreaterThanOrEqual(info.scrollerTop - 1)
                    expect(info.bottom, `Focused button "${info.label}" should be inside scrollport bottom`).toBeLessThanOrEqual(info.scrollerBottom + 1)
                }
                if (forwardChecked >= buttonCount) break
                await page.keyboard.press('Tab')
            }

            expect(forwardChecked, 'Should have tabbed forward through all example-word kanji buttons').toBe(buttonCount)
            expect(checkedWhileCueVisible, 'Should have verified focused buttons while the scroll cue was visible').toBeGreaterThan(0)
            expect(sawCueHidden, 'Scroll cue should hide once tabbing reaches the bottom of the list').toBe(true)

            // Reverse-tab back up through the example-word buttons and ensure none sit behind the cue.
            let backwardChecked = 0
            for (let step = 0; step < buttonCount + 5; step++) {
                await page.keyboard.press('Shift+Tab')
                const info = await inspectStep()
                if (!info.insideScroller || !info.inExamplesList) break
                backwardChecked++
                if (info.cueVisible && info.cueTop !== null) {
                    if (info.bottom > info.cueTop + 0.5 || info.outlineBottom > info.cueTop + 0.5) {
                        obscured.push({
                            direction: 'Shift+Tab',
                            label: info.label,
                            bottom: Number(info.bottom.toFixed(1)),
                            outlineBottom: Number(info.outlineBottom.toFixed(1)),
                            cueTop: Number(info.cueTop.toFixed(1)),
                        })
                    }
                }
                expect(info.top, `Reverse-tabbed button "${info.label}" should be inside scrollport top`).toBeGreaterThanOrEqual(info.scrollerTop - 1)
                expect(info.bottom, `Reverse-tabbed button "${info.label}" should be inside scrollport bottom`).toBeLessThanOrEqual(info.scrollerBottom + 1)
            }

            expect(backwardChecked, 'Should have reverse-tabbed through example-word kanji buttons').toBeGreaterThanOrEqual(buttonCount - 1)
            expect(obscured, `No focused example-word buttons should intersect ${scenario.cueTestId}`).toEqual([])
        })
    }

    for (const scenario of [
        {
            label: '/words desktop (1280x720) default settings',
            viewport: { width: 1280, height: 720 },
            url: '/words',
            mockWords: true,
            selectCustomMode: false,
        },
        {
            label: '/words mobile (375x667) Personalizado mode',
            viewport: { width: 375, height: 667 },
            url: '/words',
            mockWords: true,
            selectCustomMode: true,
        },
        {
            label: '/numbers compact (1280x480) settings',
            viewport: { width: 1280, height: 480 },
            url: '/numbers',
            mockWords: false,
            selectCustomMode: false,
        },
    ]) {
        test(`keeps focused controls above settings-scroll-cue in ${scenario.label}`, async ({ page }) => {
            await page.setViewportSize(scenario.viewport)
            if (scenario.mockWords) {
                await mockWordset(page)
            }
            await page.goto(scenario.url)

            const trigger = page.getByTestId('settings-trigger')
            await expect(trigger).toBeVisible({ timeout: 30_000 })
            await trigger.click()

            const dialog = page.getByRole('dialog')
            await expect(dialog).toBeVisible()

            if (scenario.selectCustomMode) {
                const customRadio = dialog.getByRole('radio', { name: /custom|personalizado/i })
                await customRadio.click()
                await expect(customRadio).toHaveAttribute('aria-checked', 'true')
                // Reset scroll to the top after WordsSettingsOverlay smooth-scrolls the expanded filter section.
                await dialog.evaluate((root) => {
                    const scroller = root.querySelector('.overflow-y-auto') as HTMLElement | null
                    if (scroller) scroller.scrollTop = 0
                })
            }

            const scrollCue = page.getByTestId('settings-scroll-cue')
            await expect(scrollCue).toBeVisible()

            const scrollPaddingBottom = await dialog.evaluate((root) => {
                const scroller = root.querySelector('.overflow-y-auto') as HTMLElement | null
                return scroller ? parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0 : 0
            })
            expect(scrollPaddingBottom, 'PracticeSettingsDialog scrollport should apply 64px scroll-padding-bottom').toBe(64)

            const inspectStep = async () =>
                page.evaluate(() => {
                    const root = document.querySelector('[role="dialog"]')
                    const scroller = root?.querySelector('.overflow-y-auto') as HTMLElement | null
                    const active = document.activeElement as HTMLElement | null
                    if (!root || !scroller || !active || !scroller.contains(active)) {
                        return { insideScroller: false as const }
                    }
                    const cue = document.querySelector('[data-testid="settings-scroll-cue"]') as HTMLElement | null
                    const rect = active.getBoundingClientRect()
                    const scrollerRect = scroller.getBoundingClientRect()
                    const style = getComputedStyle(active)
                    const outlineWidth = parseFloat(style.outlineWidth) || 0
                    const outlineOffset = parseFloat(style.outlineOffset) || 0
                    const outward = Math.max(0, outlineOffset + outlineWidth)
                    const cueRect = cue ? cue.getBoundingClientRect() : null
                    return {
                        insideScroller: true as const,
                        label: active.getAttribute('aria-label') || active.textContent?.trim() || active.tagName,
                        top: rect.top,
                        bottom: rect.bottom,
                        outlineBottom: rect.bottom + outward,
                        scrollerTop: scrollerRect.top,
                        scrollerBottom: scrollerRect.bottom,
                        cueVisible: Boolean(cueRect && cueRect.height > 0),
                        cueTop: cueRect ? cueRect.top : null,
                    }
                })

            const obscured: Array<{ direction: 'Tab' | 'Shift+Tab'; label: string; bottom: number; outlineBottom: number; cueTop: number }> = []
            let forwardChecked = 0
            let checkedWhileCueVisible = 0
            let sawCueHidden = false

            // Start keyboard focus on the first tabbable control inside the dialog scrollport and Tab forward through all controls.
            const firstTabbable = dialog.locator('.overflow-y-auto :is(button, a, input, select, textarea, [tabindex="0"]):not([disabled]):not([tabindex="-1"])').first()
            await focusViaKeyboard(page, firstTabbable)

            for (let step = 0; step < 120; step++) {
                const info = await inspectStep()
                if (!info.insideScroller) break
                forwardChecked++
                if (info.cueVisible && info.cueTop !== null) {
                    checkedWhileCueVisible++
                    if (info.bottom > info.cueTop + 0.5 || info.outlineBottom > info.cueTop + 0.5) {
                        obscured.push({
                            direction: 'Tab',
                            label: info.label,
                            bottom: Number(info.bottom.toFixed(1)),
                            outlineBottom: Number(info.outlineBottom.toFixed(1)),
                            cueTop: Number(info.cueTop.toFixed(1)),
                        })
                    }
                } else {
                    sawCueHidden = true
                }
                expect(info.top, `Focused control "${info.label}" should be inside scrollport top`).toBeGreaterThanOrEqual(info.scrollerTop - 1)
                expect(info.bottom, `Focused control "${info.label}" should be inside scrollport bottom`).toBeLessThanOrEqual(info.scrollerBottom + 1)
                await page.keyboard.press('Tab')
            }

            expect(forwardChecked, 'Should have tabbed forward through controls inside the dialog scrollport').toBeGreaterThanOrEqual(4)
            expect(checkedWhileCueVisible, 'Should have verified focused controls while settings-scroll-cue was visible').toBeGreaterThan(0)
            expect(sawCueHidden, 'settings-scroll-cue should hide once tabbing reaches the bottom').toBe(true)

            // Reverse-tab back up through the dialog scrollport controls and ensure none sit behind the cue.
            let backwardChecked = 0
            for (let step = 0; step < forwardChecked + 5; step++) {
                await page.keyboard.press('Shift+Tab')
                const info = await inspectStep()
                if (!info.insideScroller) break
                backwardChecked++
                if (info.cueVisible && info.cueTop !== null) {
                    if (info.bottom > info.cueTop + 0.5 || info.outlineBottom > info.cueTop + 0.5) {
                        obscured.push({
                            direction: 'Shift+Tab',
                            label: info.label,
                            bottom: Number(info.bottom.toFixed(1)),
                            outlineBottom: Number(info.outlineBottom.toFixed(1)),
                            cueTop: Number(info.cueTop.toFixed(1)),
                        })
                    }
                }
                expect(info.top, `Reverse-tabbed control "${info.label}" should be inside scrollport top`).toBeGreaterThanOrEqual(info.scrollerTop - 1)
                expect(info.bottom, `Reverse-tabbed control "${info.label}" should be inside scrollport bottom`).toBeLessThanOrEqual(info.scrollerBottom + 1)
            }

            expect(backwardChecked, 'Should have reverse-tabbed through all scrollport controls').toBe(forwardChecked)
            expect(obscured, 'No focused PracticeSettingsDialog controls should intersect settings-scroll-cue').toEqual([])
        })
    }
})
