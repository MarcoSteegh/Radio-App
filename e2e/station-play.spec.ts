import { test, expect } from '@playwright/test'
import { clickStation, setupE2ePage } from './helpers/pageSetup'

test.describe('Station playback', () => {
  test.beforeEach(async ({ page }) => {
    await setupE2ePage(page)
    await expect(page.locator('#station-list button.station').nth(0)).toBeVisible({ timeout: 10000 })
  })

  test('selecting a station shows now-playing panel with audio', async ({ page }) => {
    await clickStation(page, 'Jazz NL')

    await expect(page.locator('.now-playing h2')).toHaveText('Jazz NL')
    await expect(page.locator('.now-playing')).toContainText('Netherlands')

    const audio = page.locator('audio')
    await expect(audio).toHaveCount(1)
    const src = await audio.getAttribute('src')
    expect(src).toContain('stream.example.com')
  })

  test('selected station is visually highlighted', async ({ page }) => {
    await clickStation(page, 'Jazz NL')

    const activeButton = page.locator('#station-list button.station.active')
    await expect(activeButton).toBeVisible()
    await expect(activeButton).toContainText('Jazz NL')
  })

  test('clicking a different station switches playback', async ({ page }) => {
    await clickStation(page, 'Jazz NL')
    await expect(page.locator('.now-playing h2')).toHaveText('Jazz NL')

    await clickStation(page, 'Pop BE')
    await expect(page.locator('.now-playing h2')).toHaveText('Pop BE')

    const audio = page.locator('audio')
    const src = await audio.getAttribute('src')
    expect(src).toContain('pop')
  })

  test('station metadata shows language and tags', async ({ page }) => {
    await clickStation(page, 'Jazz NL')

    const meta = page.locator('.now-playing .meta')
    await expect(meta).toContainText('dutch')
    await expect(meta).toContainText('jazz')
  })

  test('audio error marks station as offline', async ({ page }) => {
    await clickStation(page, 'Jazz NL')

    const audio = page.locator('audio')
    // The app needs two stream errors before it hides a station.
    await audio.dispatchEvent('error')
    await audio.dispatchEvent('error')

    await expect(page.locator('text=stations tijdelijk verborgen wegens streamfouten')).toBeVisible({ timeout: 5000 })
    await expect(page.locator('text=Tijdelijk offline')).toBeVisible()
  })

  test('offline station can be restored via Check offline opnieuw', async ({ page }) => {
    await clickStation(page, 'Jazz NL')

    const audio = page.locator('audio')
    // The app needs two stream errors before it hides a station.
    await audio.dispatchEvent('error')
    await audio.dispatchEvent('error')

    await expect(page.locator('text=Tijdelijk offline')).toBeVisible({ timeout: 5000 })

    await page.locator('button:has-text("Check offline opnieuw")').click()

    await expect(page.locator('text=Tijdelijk offline')).not.toBeVisible({ timeout: 5000 })
  })
})
