import { test, expect } from '../fixtures'
import { kanji, mockWordset } from '../fixtures/practice'

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const

test.describe('Card-scoped digit shortcuts (WCAG 2.2 SC 2.1.4)', () => {
    test('/kanji ignores digits on idle body focus, outside controls, and dialogs, activates inside card, chains rounds, and renders desktop keycaps', async ({ kanjiPage, page }) => {
        await page.route('**/kanji-n*.json', route =>
            route.fulfill({ json: route.request().url().endsWith('kanji-n5.json') ? kanji : [] }),
        )
        await kanjiPage.goto()
        const card = page.locator('[data-game-card]')
        const options = page.locator('#kanji-options button')
        const nextBtn = page.getByRole('button', { name: 'Next Kanji', exact: true })
        await expect(options).toHaveCount(3)

        // Desktop keycap badges 1, 2, 3 are visible with aria-keyshortcuts
        for (let i = 0; i < 3; i++) {
            const option = options.nth(i)
            await expect(option).toHaveAttribute('aria-keyshortcuts', String(i + 1))
            await expect(option.locator('kbd')).toBeVisible()
            await expect(option.locator('kbd')).toHaveText(String(i + 1))
        }

        // Idle focus on document.body suppresses bare digits 0-9
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        for (const digit of DIGITS) await page.keyboard.press(digit)
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)
        await expect(nextBtn).toBeHidden()

        // Out-of-card interactive controls: header home link and settings trigger suppress digits
        await page.locator('header a[href="/"]').focus()
        for (const digit of DIGITS) await page.keyboard.press(digit)
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)
        await expect(nextBtn).toBeHidden()

        await page.getByTestId('settings-trigger').focus()
        for (const digit of ['1', '2', '3']) await page.keyboard.press(digit)
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)

        // Open PracticeSettingsDialog -> digits do not fire behind the modal
        await page.getByTestId('settings-trigger').click()
        const dialog = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
        await expect(dialog).toBeVisible()
        await page.keyboard.press('1')
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(page.getByTestId('settings-trigger')).toBeFocused()
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)

        // Click blank area of [data-game-card] -> focuses card and activates digit shortcut
        await card.click({ position: { x: 10, y: 10 } })
        await expect(card).toBeFocused()
        await page.keyboard.press('1')
        await expect(nextBtn).toBeVisible()
        await expect(nextBtn).toBeFocused()

        // Press Enter -> moves focus to first option of next round; next digit works immediately
        await page.keyboard.press('Enter')
        await expect(nextBtn).toBeHidden()
        await expect(options.first()).toBeFocused()
        await page.keyboard.press('2')
        await expect(nextBtn).toBeVisible()
        await expect(nextBtn).toBeFocused()
    })

    test('/words guess mode ignores digits on idle body focus, outside controls, and dialogs, activates inside card, chains rounds, and renders desktop keycaps', async ({ wordsPage, page }) => {
        await mockWordset(page)
        await wordsPage.goto()

        // Switch to Guess mode
        await page.getByTestId('settings-trigger').click()
        const dialog = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
        await expect(dialog).toBeVisible()
        await dialog.getByRole('radio', { name: /Guess/i }).click()
        await dialog.getByRole('button', { name: 'Save Settings', exact: true }).click()
        await expect(dialog).toBeHidden()

        // Reload /words with saved Guess preference -> preference reconciliation must not auto-focus the card
        await wordsPage.goto()

        const card = page.locator('[data-game-card]')
        const options = page.getByTestId('guess-option')
        const nextBtn = page.getByRole('button', { name: 'Next Word', exact: true })
        await expect(options).toHaveCount(3)

        // Desktop keycap badges 1, 2, 3 are visible with aria-keyshortcuts
        for (let i = 0; i < 3; i++) {
            const option = options.nth(i)
            await expect(option).toHaveAttribute('aria-keyshortcuts', String(i + 1))
            await expect(option.locator('kbd')).toBeVisible()
            await expect(option.locator('kbd')).toHaveText(String(i + 1))
        }

        // Initial load (without manual blur) keeps focus outside [data-game-card] and suppresses bare digits 0-9
        await expect(options.first()).not.toBeFocused()
        for (const digit of DIGITS) await page.keyboard.press(digit)
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)
        await expect(nextBtn).toBeHidden()

        // Out-of-card interactive controls: header home link and settings trigger suppress digits
        await page.locator('header a[href="/"]').focus()
        for (const digit of DIGITS) await page.keyboard.press(digit)
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)
        await expect(nextBtn).toBeHidden()

        await page.getByTestId('settings-trigger').focus()
        for (const digit of ['1', '2', '3']) await page.keyboard.press(digit)
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)

        // Open PracticeSettingsDialog -> digits do not fire behind the modal
        await page.getByTestId('settings-trigger').click()
        await expect(dialog).toBeVisible()
        await page.keyboard.press('1')
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(page.getByTestId('settings-trigger')).toBeFocused()
        await expect(card).not.toHaveAttribute('data-feedback', /.+/)

        // Click blank area of [data-game-card] -> focuses card and activates digit shortcut
        await card.click({ position: { x: 10, y: 10 } })
        await expect(card).toBeFocused()
        await page.keyboard.press('1')
        await expect(nextBtn).toBeVisible()
        await expect(nextBtn).toBeFocused()

        // Press Enter -> moves focus to first guess option of next round; next digit works immediately
        await page.keyboard.press('Enter')
        await expect(nextBtn).toBeHidden()
        await expect(options.first()).toBeFocused()
        await page.keyboard.press('2')
        await expect(nextBtn).toBeVisible()
        await expect(nextBtn).toBeFocused()
    })

    test('/numbers kanjiToArabic mode ignores digits on idle body focus, outside controls, and dialogs, activates inside card, and chains rounds', async ({ numbersPage, page }) => {
        await numbersPage.goto()

        // Switch to kanjiToArabic mode
        await page.getByTestId('settings-trigger').click()
        const dialog = page.getByRole('dialog', { name: 'Practice Settings', exact: true })
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', { name: '漢 → 123', exact: true }).click()
        await dialog.getByRole('button', { name: 'Save Settings', exact: true }).click()
        await expect(dialog).toBeHidden()
        await expect(page.getByText('Write in Arabic', { exact: true })).toBeVisible()

        const card = page.locator('[data-game-card]')
        const answerGroup = page.getByRole('group', { name: 'Your answer' })
        const nextBtn = page.getByRole('button', { name: 'Next Number', exact: true })

        // Idle focus on document.body suppresses bare digits 0-9
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        for (const digit of DIGITS) await page.keyboard.press(digit)
        await expect(answerGroup).toContainText('Use the keypad below')

        // Out-of-card interactive controls: header home link and settings trigger suppress digits
        await page.locator('header a[href="/"]').focus()
        for (const digit of DIGITS) await page.keyboard.press(digit)
        await expect(answerGroup).toContainText('Use the keypad below')

        await page.getByTestId('settings-trigger').focus()
        for (const digit of ['7', '8']) await page.keyboard.press(digit)
        await expect(answerGroup).toContainText('Use the keypad below')

        // Open PracticeSettingsDialog -> digits do not fire behind the modal
        await page.getByTestId('settings-trigger').click()
        await expect(dialog).toBeVisible()
        await page.keyboard.press('5')
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(page.getByTestId('settings-trigger')).toBeFocused()
        await expect(answerGroup).toContainText('Use the keypad below')

        // Click blank area of [data-game-card] -> focuses card and accepts digits 0-9
        await card.click({ position: { x: 10, y: 10 } })
        await expect(card).toBeFocused()
        await page.keyboard.press('4')
        await page.keyboard.press('2')
        await expect(answerGroup).toHaveText('42')

        // Submit via Enter, then press Enter on Next Number -> focus moves to first keypad button
        await page.keyboard.press('Enter')
        await expect(nextBtn).toBeVisible()
        await expect(nextBtn).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(nextBtn).toBeHidden()
        await expect(page.locator('#number-pad button').first()).toBeFocused()

        // Next digit press works immediately while focused on first keypad button
        await page.keyboard.press('9')
        await expect(answerGroup).toHaveText('9')
    })
})
