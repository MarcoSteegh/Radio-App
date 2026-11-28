import { test, expect } from '@playwright/test'
import { clickStation, setupE2ePage } from './helpers/pageSetup'

// Valid 1x1 PNG: a blocked or broken tile has naturalWidth === 0 even though
// the <img> element exists, so counting elements alone proves nothing.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test.describe('Map', () => {
  test.beforeEach(async ({ page }) => {
    await setupE2ePage(page, async (p) => {
      await p.route('**/*.tile.openstreetmap.org/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
      })
    })
  })

  test('map container renders', async ({ page }) => {
    const mapContainer = page.locator('.map-wrap')
    await expect(mapContainer).toBeVisible({ timeout: 10000 })

    const map = page.locator('.leaflet-container')
    await expect(map).toBeVisible()
  })

  test('map loads decoded tile images', async ({ page }) => {
    await expect(page.locator('.leaflet-container')).toBeVisible({ timeout: 10000 })

    const firstTile = page.locator('.leaflet-tile').first()
    await expect(firstTile).toBeVisible({ timeout: 10000 })
    await expect
      .poll(async () => firstTile.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBe(1)
  })

  test('map zoom controls are present', async ({ page }) => {
    await expect(page.locator('.leaflet-container')).toBeVisible({ timeout: 10000 })

    const zoomIn = page.locator('.leaflet-control-zoom-in')
    const zoomOut = page.locator('.leaflet-control-zoom-out')
    await expect(zoomIn).toBeVisible()
    await expect(zoomOut).toBeVisible()
  })

  test('selecting a station shows its info', async ({ page }) => {
    await clickStation(page, 'Jazz NL')

    await expect(page.locator('.now-playing h2')).toHaveText('Jazz NL')
  })

  test('OpenStreetMap attribution is present', async ({ page }) => {
    await expect(page.locator('.leaflet-container')).toBeVisible({ timeout: 10000 })

    const attribution = page.locator('.leaflet-control-attribution')
    await expect(attribution).toBeVisible()
    await expect(attribution).toContainText('OpenStreetMap')
  })
})
