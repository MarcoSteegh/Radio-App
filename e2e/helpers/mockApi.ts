import type { Page, Route } from '@playwright/test'
import { playableStations, type StationFixture } from '../fixtures/stations'

type MockApiOptions = {
  stations?: StationFixture[]
  searchResults?: StationFixture[]
}

/** One second of silence so the audio element never reaches Vite's dev proxy. */
const SILENT_WAV = (() => {
  const sampleRate = 8000
  const dataLength = sampleRate * 2
  const buffer = Buffer.alloc(44 + dataLength)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataLength, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataLength, 40)
  return buffer
})()

function filterStations(list: StationFixture[], term: string): StationFixture[] {
  const q = term.trim().toLowerCase()
  if (!q) return list
  return list.filter(
    (s) => s.name.toLowerCase().includes(q) || s.tags.toLowerCase().includes(q),
  )
}

async function fulfillJson(route: Route, body: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

export async function mockRadioBrowserApi(page: Page, options: MockApiOptions = {}) {
  const stations = options.stations ?? playableStations
  const searchResults = options.searchResults ?? stations

  // Playwright uses the LAST matching route. Register the catch-all first so
  // /search, /geo and /geo-count really exercise their dedicated handlers.
  await page.route('**/api/stations**', async (route) => {
    const url = new URL(route.request().url())
    const q = url.searchParams.get('q') ?? url.searchParams.get('name') ?? ''
    await fulfillJson(route, q ? filterStations(stations, q) : stations)
  })

  await page.route('**/api/stations/search**', async (route) => {
    const url = new URL(route.request().url())
    const q = url.searchParams.get('q') ?? url.searchParams.get('name') ?? ''
    await fulfillJson(route, filterStations(searchResults, q))
  })

  await page.route('**/api/stations/geo-count**', async (route) => {
    await fulfillJson(route, { count: stations.length })
  })

  await page.route('**/api/stations/geo**', async (route) => {
    await fulfillJson(route, stations)
  })

  await page.route('**/api/stations/by-url**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(null),
    })
  })

  await page.route('**/api/submissions**', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: 1, stationuuid: 'new-station-uuid' }),
      })
    } else {
      await route.fulfill({ status: 405 })
    }
  })

  await page.route('**/api/observability/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  })

  await page.route('**/api/health**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'ok' }),
    })
  })

  await page.route('**/api/image-proxy**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.alloc(1),
    })
  })

  await page.route('**/api/audio-proxy**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      body: SILENT_WAV,
    })
  })

  await page.route('**/api/admin/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ authenticated: false }),
    })
  })
}

export async function mockRadioBrowserDirectApi(page: Page, options: MockApiOptions = {}) {
  const stations = options.stations ?? playableStations

  await page.route('**/radio-browser.info/**', async (route) => {
    const url = new URL(route.request().url())

    if (url.pathname.includes('/stations/search')) {
      const name = url.searchParams.get('name') ?? ''
      const filtered = name
        ? stations.filter((s) => s.name.toLowerCase().includes(name.toLowerCase()))
        : stations
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(filtered),
      })
    } else {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(stations),
      })
    }
  })
}

export async function mockAllApis(page: Page, options: MockApiOptions = {}) {
  await mockRadioBrowserApi(page, options)
  await mockRadioBrowserDirectApi(page, options)
}

export async function mockStationOffline(page: Page, stationUuid: string) {
  await page.route('**/api/stations**', async (route) => {
    const url = new URL(route.request().url())
    const q = url.searchParams.get('q') ?? url.searchParams.get('name') ?? ''

    // Clone before changing `lastcheckok`: the fixture is shared between
    // tests, and mutating it leaks offline state into later specs.
    const responseStations = filterStations(
      playableStations.map((station) => ({ ...station })),
      q,
    ).map((station) =>
      station.stationuuid === stationUuid
        ? { ...station, lastcheckok: 0 }
        : station,
    )

    await fulfillJson(route, responseStations)
  })
}
