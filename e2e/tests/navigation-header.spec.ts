import { test, expect } from '../fixtures'
import en from '../../src/locales/en.json'
import es from '../../src/locales/es.json'
import ja from '../../src/locales/ja.json'

const INNER_ROUTES = [
    { href: '/words', label: en['nav.romaji'], subtitle: en['tipTyping'] },
    { href: '/numbers', label: en['nav.numbers'], subtitle: en['numbersSubtitle'] },
    { href: '/kanji', label: en['nav.kanji'], subtitle: en['kanjiSubtitle'] },
    { href: '/dates', label: en['nav.dates'], subtitle: en['datesSubtitle'] },
    { href: '/analyzer', label: en['nav.analyzer'], subtitle: null },
] as const

test.describe('Header module navigation, theme trigger, and stacked subtitles', () => {
    test('renders Home + 5 module tabs with aria-current and navigates in one click', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('/words')

        const nav = page.getByRole('navigation', { name: en['nav.modules'] })
        await expect(page.getByRole('link', { name: en['home'], exact: true })).toHaveAttribute('href', '/')

        for (const route of INNER_ROUTES) {
            await expect(nav.getByRole('link', { name: route.label, exact: true })).toHaveAttribute('href', route.href)
        }
        await expect(nav.getByRole('link', { name: en['nav.romaji'], exact: true })).toHaveAttribute('aria-current', 'page')

        // One-click navigation from /words -> /kanji -> /analyzer -> /dates -> /numbers
        for (const target of ['/kanji', '/analyzer', '/dates', '/numbers'] as const) {
            const item = INNER_ROUTES.find(r => r.href === target)!
            await nav.getByRole('link', { name: item.label, exact: true }).click()
            await expect(page).toHaveURL(target)
            await expect(nav.getByRole('link', { name: item.label, exact: true })).toHaveAttribute('aria-current', 'page')
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        }
    })

    test('renders both configuration pill and subtitle on all four practice routes', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        for (const route of INNER_ROUTES.filter(r => r.subtitle !== null)) {
            await page.goto(route.href)
            await expect(page.locator('.config-tag')).toBeVisible()
            await expect(page.getByText(route.subtitle!, { exact: true })).toBeVisible()
        }
    })

    test('shows localized theme prefix and active theme label across en, es, and ja', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto('/words')

        await expect(page.getByRole('button', { name: `${en['themes.prefix']}: ${en['themes.notebook.label']}`, exact: true })).toBeVisible()

        await page.getByRole('radio', { name: `ES (${en['languages.es']})`, exact: true }).click()
        await expect(page.getByRole('button', { name: `${es['themes.prefix']}: ${es['themes.notebook.label']}`, exact: true })).toBeVisible()

        await page.getByRole('radio', { name: `JA (${es['languages.ja']})`, exact: true }).click()
        await expect(page.getByRole('button', { name: `${ja['themes.prefix']}: ${ja['themes.notebook.label']}`, exact: true })).toBeVisible()
    })

    test.describe('mobile navigation without overflow', () => {
        const viewports = [
            { width: 360, height: 800 },
            { width: 375, height: 812 },
            { width: 390, height: 844 },
        ] as const
        const locales = [
            { code: 'es', dict: es, lastLabel: es['nav.analyzer'] },
            { code: 'en', dict: en, lastLabel: en['nav.analyzer'] },
            { code: 'ja', dict: ja, lastLabel: ja['nav.analyzer'] },
        ] as const

        for (const locale of locales) {
            test(`fits 360x800, 375x812 and 390x844 in ${locale.code}`, async ({ page }) => {
                await page.addInitScript(lang => {
                    localStorage.setItem('kana-words-lang', lang)
                }, locale.code)

                for (const viewport of viewports) {
                    await page.setViewportSize(viewport)
                    for (const route of INNER_ROUTES) {
                        await page.goto(route.href)
                        const nav = page.getByRole('navigation', { name: locale.dict['nav.modules'] })
                        await expect(nav).toBeVisible()

                        const metrics = await nav.evaluate(el => ({
                            scrollWidth: el.scrollWidth,
                            clientWidth: el.clientWidth,
                            navRight: el.getBoundingClientRect().right,
                            docFits: document.documentElement.scrollWidth <= innerWidth,
                        }))
                        expect(metrics.docFits).toBe(true)
                        expect(metrics.scrollWidth).toBe(metrics.clientWidth)

                        const lastTab = nav.getByRole('link', { name: locale.lastLabel, exact: true })
                        const lastBox = await lastTab.boundingBox()
                        expect(lastBox).not.toBeNull()
                        expect(lastBox!.height).toBeGreaterThanOrEqual(44)
                        expect(lastBox!.x + lastBox!.width).toBeLessThanOrEqual(metrics.navRight + 1)

                        await expect(page.locator('[data-scroll-fade="left"]')).toHaveCount(0)
                        await expect(page.locator('[data-scroll-fade="right"]')).toHaveCount(0)
                    }
                }
            })
        }
    })

    test('renders dynamic edge fades and scrolls active tab into view when narrow viewport overflows', async ({ page }) => {
        await page.addInitScript(() => {
            localStorage.setItem('kana-words-lang', 'es')
        })
        await page.setViewportSize({ width: 320, height: 640 })
        await page.goto('/words')

        const nav = page.getByRole('navigation', { name: es['nav.modules'] })
        await expect(nav).toBeVisible()

        // Force overflow check at 320px (with slight font scale if needed, though 320px es already overflows)
        const hasOverflow = await nav.evaluate(el => el.scrollWidth > el.clientWidth + 1)
        expect(hasOverflow).toBe(true)

        // Initially at scrollLeft=0: right fade visible, left fade hidden
        await expect(page.locator('[data-scroll-fade="right"]')).toBeVisible()
        await expect(page.locator('[data-scroll-fade="left"]')).toHaveCount(0)

        // Scroll to the end: left fade visible, right fade hidden
        await nav.evaluate(el => {
            el.scrollLeft = el.scrollWidth - el.clientWidth
            el.dispatchEvent(new Event('scroll'))
        })
        await expect(page.locator('[data-scroll-fade="left"]')).toBeVisible()
        await expect(page.locator('[data-scroll-fade="right"]')).toHaveCount(0)

        // Navigating to /analyzer scrolls the active tab into full view
        await page.goto('/analyzer')
        const analyzerNav = page.getByRole('navigation', { name: es['nav.modules'] })
        const analyzerTab = analyzerNav.getByRole('link', { name: es['nav.analyzer'], exact: true })
        await expect(analyzerTab).toHaveAttribute('aria-current', 'page')
        await expect.poll(async () => {
            return analyzerNav.evaluate(el => {
                const active = el.querySelector<HTMLElement>('[aria-current="page"]')
                if (!active) return false
                const navRect = el.getBoundingClientRect()
                const activeRect = active.getBoundingClientRect()
                return activeRect.left >= navRect.left - 1 && activeRect.right <= navRect.right + 1
            })
        }).toBe(true)
    })

    test('renders all 11 theme labels and descriptions without clipping across en, es, and ja on desktop and mobile', async ({ page }) => {
        const viewports = [
            { name: 'desktop', width: 1440, height: 900, expectedColumns: 2 },
            { name: 'mobile', width: 390, height: 844, expectedColumns: 1 },
        ] as const
        const locales = [
            { code: 'en', dict: en },
            { code: 'es', dict: es },
            { code: 'ja', dict: ja },
        ] as const

        await page.goto('/')

        for (const locale of locales) {
            await page.evaluate(lang => {
                localStorage.setItem('kana-words-lang', lang)
            }, locale.code)
            await page.reload()

            for (const viewport of viewports) {
                await page.setViewportSize({ width: viewport.width, height: viewport.height })

                const trigger = page.getByRole('button', {
                    name: `${locale.dict['themes.prefix']}: ${locale.dict['themes.notebook.label']}`,
                    exact: true,
                })
                await expect(trigger).toBeVisible()
                await trigger.click()

                const dialog = page.getByRole('dialog', { name: locale.dict['themes.prefix'], exact: true })
                await expect(dialog).toBeVisible()

                const measurements = await dialog.evaluate(panel => {
                    const panelRect = panel.getBoundingClientRect()
                    const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>('button'))
                    const clipped: Array<{ text: string; scrollWidth: number; clientWidth: number }> = []

                    for (const button of buttons) {
                        const textNodes = Array.from(
                            button.querySelectorAll<HTMLElement>(':scope > span > span:first-child, :scope > span:last-child'),
                        )
                        for (const node of textNodes) {
                            if (node.scrollWidth > node.clientWidth) {
                                clipped.push({
                                    text: node.textContent?.trim() ?? '',
                                    scrollWidth: node.scrollWidth,
                                    clientWidth: node.clientWidth,
                                })
                            }
                        }
                    }

                    const firstGrid = panel.querySelector<HTMLElement>('.grid')
                    const columnCount = firstGrid
                        ? getComputedStyle(firstGrid).gridTemplateColumns.split(' ').filter(Boolean).length
                        : 0

                    return {
                        buttonCount: buttons.length,
                        clipped,
                        columnCount,
                        left: panelRect.left,
                        right: panelRect.right,
                        viewportWidth: window.innerWidth,
                    }
                })

                expect(measurements.buttonCount, `${locale.code} ${viewport.name}`).toBe(11)
                expect(measurements.columnCount, `${locale.code} ${viewport.name}`).toBe(viewport.expectedColumns)
                expect(measurements.left, `${locale.code} ${viewport.name}`).toBeGreaterThanOrEqual(0)
                expect(measurements.right, `${locale.code} ${viewport.name}`).toBeLessThanOrEqual(measurements.viewportWidth)
                expect(measurements.clipped, `${locale.code} ${viewport.name}`).toEqual([])

                await page.keyboard.press('Escape')
                await expect(dialog).toBeHidden()
            }
        }
    })

    test('renders icon-only 44x44 theme trigger below 640px and full label at 640px+ while keeping single-row mobile top controls', async ({ page }) => {
        const mobileRoutes = ['/', '/words', '/analyzer', '/__not_found_check__'] as const
        await page.goto('/')

        for (const theme of ['notebook', 'notebook-indigo', 'daylight', 'ocean'] as const) {
            await page.evaluate(value => {
                localStorage.setItem('theme', value)
                localStorage.setItem('kana-words-lang', 'es')
            }, theme)

            await page.setViewportSize({ width: 360, height: 800 })
            for (const route of mobileRoutes) {
                await page.goto(route)
                const trigger = page.locator('.theme-trigger')
                await expect(trigger).toBeVisible()
                await expect(trigger).toHaveAttribute('aria-label', `${es['themes.prefix']}: ${es[`themes.${theme}.label`]}`)

                const box = await trigger.boundingBox()
                expect(box, `${theme} ${route} boundingBox`).not.toBeNull()
                expect(box!.width, `${theme} ${route} width`).toBeGreaterThanOrEqual(44)
                expect(box!.height, `${theme} ${route} height`).toBeGreaterThanOrEqual(44)

                const visibility = await trigger.evaluate(el => {
                    const svgs = Array.from(el.querySelectorAll('svg'))
                    const labelSpan = el.querySelector(':scope > span')
                    return {
                        paletteVisible: svgs[0] ? getComputedStyle(svgs[0]).display !== 'none' : false,
                        chevronVisible: svgs[1] ? getComputedStyle(svgs[1]).display !== 'none' : false,
                        labelVisible: labelSpan ? getComputedStyle(labelSpan).display !== 'none' : false,
                    }
                })
                expect(visibility, `${theme} ${route} mobile icon-only visibility`).toEqual({
                    paletteVisible: true,
                    chevronVisible: false,
                    labelVisible: false,
                })
            }

            // At 640px+, palette icon, prefix + theme label, and chevron are all visible.
            await page.setViewportSize({ width: 640, height: 800 })
            await page.goto('/words')
            const desktopTrigger = page.locator('.theme-trigger')
            await expect(desktopTrigger).toBeVisible()
            const desktopVisibility = await desktopTrigger.evaluate(el => {
                const svgs = Array.from(el.querySelectorAll('svg'))
                const labelSpan = el.querySelector(':scope > span')
                return {
                    paletteVisible: svgs[0] ? getComputedStyle(svgs[0]).display !== 'none' : false,
                    chevronVisible: svgs[1] ? getComputedStyle(svgs[1]).display !== 'none' : false,
                    labelVisible: labelSpan ? getComputedStyle(labelSpan).display !== 'none' : false,
                }
            })
            expect(desktopVisibility, `${theme} 640px visibility`).toEqual({
                paletteVisible: true,
                chevronVisible: true,
                labelVisible: true,
            })
        }

        // Single-row top controls on practice and reader pages at 360px and 390px across es, en, and ja.
        for (const locale of [
            { code: 'es', dict: es },
            { code: 'en', dict: en },
            { code: 'ja', dict: ja },
        ] as const) {
            await page.evaluate(lang => {
                localStorage.setItem('kana-words-lang', lang)
                localStorage.setItem('theme', 'ocean')
            }, locale.code)

            for (const viewport of [
                { width: 360, height: 800 },
                { width: 390, height: 844 },
            ] as const) {
                await page.setViewportSize(viewport)
                for (const route of ['/words', '/analyzer'] as const) {
                    await page.goto(route)
                    const homeLink = page.getByRole('link', { name: locale.dict['home'], exact: true })
                    const trigger = page.locator('.theme-trigger')
                    const langSwitch = page.locator('.lang-switch')
                    const moduleNav = page.getByRole('navigation', { name: locale.dict['nav.modules'] })

                    await expect(homeLink).toBeVisible()
                    await expect(trigger).toBeVisible()
                    await expect(langSwitch).toBeVisible()
                    await expect(moduleNav).toBeVisible()

                    const [homeBox, triggerBox, langBox, navBox] = await Promise.all([
                        homeLink.boundingBox(),
                        trigger.boundingBox(),
                        langSwitch.boundingBox(),
                        moduleNav.boundingBox(),
                    ])
                    expect(homeBox && triggerBox && langBox && navBox).toBeTruthy()
                    // Home, theme icon trigger, and language switcher share a single top row above the module nav.
                    expect(Math.abs(homeBox!.y + homeBox!.height / 2 - (triggerBox!.y + triggerBox!.height / 2))).toBeLessThanOrEqual(4)
                    expect(Math.abs(triggerBox!.y + triggerBox!.height / 2 - (langBox!.y + langBox!.height / 2))).toBeLessThanOrEqual(4)
                    expect(triggerBox!.y + triggerBox!.height).toBeLessThanOrEqual(navBox!.y + 2)
                    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
                }
            }
        }
    })
})
