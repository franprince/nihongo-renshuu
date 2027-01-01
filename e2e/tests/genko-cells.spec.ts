import { test, expect } from '../fixtures'
import { fixtureManifest } from '../../src/test/wordset-fixture'
import type { WordSets } from '../../src/types/api'
import type { Page } from '@playwright/test'

async function mockSingleWord(page: Page, kana: string, romaji: string) {
    const customWordset: WordSets = {
        version: 1,
        hiraganaWords: [{ kana, romaji, type: 'hiragana', groups: ['h1'] }],
        katakanaWords: [],
        bothForms: [],
    }
    await page.route('**/wordsets/manifest.json', route =>
        route.fulfill({ json: fixtureManifest(customWordset, customWordset) }),
    )
    await page.route('**/wordsets/*-*.json', route =>
        route.fulfill({ json: customWordset }),
    )
}

const MOBILE_VIEWPORTS = [
    { width: 320, height: 640 },
    { width: 360, height: 740 },
    { width: 375, height: 812 },
] as const

const LONG_PROMPTS = [
    { kana: 'にほんご', romaji: 'nihongo', length: 4 },
    { kana: 'ありがとう', romaji: 'arigatou', length: 5 },
    { kana: 'おいしかった', romaji: 'oishikatta', length: 6 },
] as const

for (const prompt of LONG_PROMPTS) {
    test(`notebook genko cells stay 1:1 square across mobile viewports for ${prompt.length}-char prompt`, async ({ page }) => {
        await mockSingleWord(page, prompt.kana, prompt.romaji)
        await page.setViewportSize(MOBILE_VIEWPORTS[0])
        await page.goto('/words')
        await expect(page.getByTestId('question-display')).toHaveText(prompt.kana)

        for (const viewport of MOBILE_VIEWPORTS) {
            await page.setViewportSize(viewport)
            const card = page.locator('[data-game-card]')
            const cardBox = await card.boundingBox()
            expect(cardBox).not.toBeNull()

            const cells = page.locator('[data-testid="question-display"] .genko-cell')
            await expect(cells).toHaveCount(prompt.length)

            for (let i = 0; i < prompt.length; i++) {
                const box = await cells.nth(i).boundingBox()
                expect(box).not.toBeNull()
                expect(box!.width).toBeGreaterThan(30)
                expect(Math.abs(box!.width - box!.height)).toBeLessThanOrEqual(1)
                expect(box!.x).toBeGreaterThanOrEqual(cardBox!.x)
                expect(box!.x + box!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5)
            }
        }
    })
}

test('3-character prompt keeps 72x72px mobile genko cell size at 320px', async ({ page }) => {
    await mockSingleWord(page, 'あいう', 'aiu')
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/words')
    await expect(page.getByTestId('question-display')).toHaveText('あいう')

    const cells = page.locator('[data-testid="question-display"] .genko-cell')
    await expect(cells).toHaveCount(3)

    for (let i = 0; i < 3; i++) {
        const box = await cells.nth(i).boundingBox()
        expect(box).not.toBeNull()
        expect(Math.abs(box!.width - 72)).toBeLessThanOrEqual(1)
        expect(Math.abs(box!.height - 72)).toBeLessThanOrEqual(1)
    }
})

test('non-notebook themes reset aspect-ratio to auto and render inline without square boxes', async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('theme', 'daylight')
    })
    await mockSingleWord(page, 'おいしかった', 'oishikatta')
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/words')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight')
    await expect(page.getByTestId('question-display')).toHaveText('おいしかった')

    const firstCell = page.locator('[data-testid="question-display"] .genko-cell').first()
    const styles = await firstCell.evaluate(el => {
        const computed = window.getComputedStyle(el)
        return {
            aspectRatio: computed.aspectRatio,
            borderTopWidth: computed.borderTopWidth,
            backgroundImage: computed.backgroundImage,
        }
    })

    expect(styles.aspectRatio).toBe('auto')
    expect(styles.borderTopWidth).toBe('0px')
    expect(styles.backgroundImage).toBe('none')
})
