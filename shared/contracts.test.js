import { describe, expect, it } from 'vitest'
import {
  adminLoginResponseSchema,
  stationListSchema,
  stationSchema,
  submissionPayloadSchema,
} from './contracts.js'

describe('shared API contracts', () => {
  it('normalizes station data coming from Radio Browser or MySQL', () => {
    const parsed = stationSchema.parse({
      stationuuid: 'abc',
      name: 'Jazz NL',
      url_resolved: 'https://stream.example/jazz',
      country: undefined,
      votes: '12',
      geo_lat: '52.1',
      geo_long: null,
      isFallback: true,
    })

    expect(parsed).toMatchObject({
      country: 'Unknown',
      state: '',
      votes: 12,
      clickcount: 0,
      lastcheckok: 1,
      geo_lat: 52.1,
      geo_long: null,
      isFallback: true,
    })
  })

  it('rejects stations without an id, name or stream URL', () => {
    expect(stationSchema.safeParse({ name: 'x', url_resolved: 'https://x.test' }).success).toBe(false)
    expect(stationSchema.safeParse({ stationuuid: 'x', url_resolved: 'https://x.test' }).success).toBe(false)
    expect(stationSchema.safeParse({ stationuuid: 'x', name: 'x' }).success).toBe(false)
    expect(stationListSchema.safeParse([{ stationuuid: 'x', name: 'x', url_resolved: 'https://x.test' }]).success)
      .toBe(true)
  })

  it('enforces the same submission rules on both sides of the wire', () => {
    expect(submissionPayloadSchema.safeParse({ name: 'Test', url_resolved: 'javascript:alert(1)' }).success)
      .toBe(false)
    expect(submissionPayloadSchema.safeParse({ name: '', url_resolved: 'https://x.test' }).success)
      .toBe(false)

    const parsed = submissionPayloadSchema.parse({
      name: '  Test FM  ',
      url_resolved: 'https://stream.example/test',
      country: 'NL',
    })
    expect(parsed.name).toBe('Test FM')
    expect(parsed.country).toBe('NL')
    expect(parsed.user_note).toBe('')
  })

  it('describes the admin login response used by the client', () => {
    expect(adminLoginResponseSchema.safeParse({ authenticated: true, expiresAt: 123 }).success).toBe(true)
    expect(adminLoginResponseSchema.safeParse({ authenticated: 'yes' }).success).toBe(false)
  })
})
