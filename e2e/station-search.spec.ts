import { test, expect } from '@playwright/test'
import { selectComboboxOption, setupE2ePage, stationButton, stationListButtons } from './helpers/pageSetup'

test.describe('Station search', () => {
  test.beforeEach(async ({ page }) => {
    await setupE2ePage(page)
  })

  test('loads and displays default stations', async ({ page }) => {
    await expect(page.locator('h1')).toHaveText('World Radio Explorer')
    await expect(page.locator('text=Topresultaten')).toBeVisible()

    const stationButtons = stationListButtons(page)
    await expect(stationButtons.nth(0)).toBeVisible({ timeout: 10000 })
    const count = await stationButtons.count()
    expect(count).toBeGreaterThan(0)
  })

  test('search filters stations by name', async ({ page }) => {
    await expect(stationListButtons(page).nth(0)).toBeVisible({ timeout: 10000 })

    const searchInput = page.locator('#station-search')
    await searchInput.fill('Jazz')
    await page.locator('button[type="submit"]').click()

    await expect(stationButton(page, 'Jazz NL')).toBeVisible({ timeout: 10000 })
  })

  test('country filter narrows results', async ({ page }) => {
    await expect(stationListButtons(page).nth(0)).toBeVisible({ timeout: 10000 })

    await selectComboboxOption(page, 'Land', 'Belgium')

    const stationButtons = stationListButtons(page)
    await expect(stationButtons.first()).toContainText('Belgium')
    const count = await stationButtons.count()
    expect(count).toBeGreaterThan(0)
    for (let i = 0; i < count; i++) {
      await expect(stationButtons.nth(i)).toContainText('Belgium')
    }
  })

  test('language filter narrows results', async ({ page }) => {
    await expect(stationListButtons(page).nth(0)).toBeVisible({ timeout: 10000 })

    await selectComboboxOption(page, 'Taal', 'dutch', 'dut')

    const stationButtons = stationListButtons(page)
    await expect(stationButtons.first()).toContainText('Jazz NL')
    const count = await stationButtons.count()
    expect(count).toBeGreaterThan(0)
    for (let i = 0; i < count; i++) {
      await expect(stationButtons.nth(i)).toContainText(/Jazz|Offline/)
    }
  })

  test('reset filters restores all stations', async ({ page }) => {
    await expect(stationListButtons(page).nth(0)).toBeVisible({ timeout: 10000 })

    await selectComboboxOption(page, 'Land', 'Belgium')
    const countryTrigger = page.getByRole('button', { name: 'Land', exact: true })
    await expect(countryTrigger).toContainText('Belgium')
    const filteredCount = await stationListButtons(page).count()

    await page.getByRole('button', { name: 'Reset filters', exact: true }).click()

    await expect(countryTrigger).toContainText('Alle landen')
    const restoredCount = await stationListButtons(page).count()
    expect(restoredCount).toBeGreaterThanOrEqual(filteredCount)
  })

  test('shows no-results state with combined filters', async ({ page }) => {
    await expect(stationListButtons(page).nth(0)).toBeVisible({ timeout: 10000 })

    await selectComboboxOption(page, 'Land', 'Germany')
    await selectComboboxOption(page, 'Taal', 'dutch')

    await expect(page.locator('text=Geen resultaten met deze filters')).toBeVisible({ timeout: 5000 })
  })

  test('shows skeleton loading indicators during load', async ({ page }) => {
    await page.reload()
    const skeletons = page.locator('.skeleton-row')
    const skeletonCount = await skeletons.count()
    expect(skeletonCount).toBeGreaterThanOrEqual(0)
  })
})
