import { describe, expect, it } from 'vitest'
import { OSM_TILE_URL_PATTERN } from './pwaPatterns'

describe('OSM_TILE_URL_PATTERN', () => {
  it('matches the canonical host and all tile shards', () => {
    for (const host of [
      'tile.openstreetmap.org',
      'a.tile.openstreetmap.org',
      'b.tile.openstreetmap.org',
      'c.tile.openstreetmap.org',
    ]) {
      expect(OSM_TILE_URL_PATTERN.test(`https://${host}/12/2048/1350.png`)).toBe(true)
    }
  })

  it('does not match lookalike hosts or plain http', () => {
    expect(OSM_TILE_URL_PATTERN.test('https://tile.openstreetmap.org.evil.test/1/2/3.png')).toBe(false)
    expect(OSM_TILE_URL_PATTERN.test('https://evil.tile.openstreetmap.org/1/2/3.png')).toBe(false)
    expect(OSM_TILE_URL_PATTERN.test('http://a.tile.openstreetmap.org/1/2/3.png')).toBe(false)
  })
})
