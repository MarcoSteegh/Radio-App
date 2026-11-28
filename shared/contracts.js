// Single source of truth for the API contract. Plain JavaScript so both the
// Node server (ESM) and the Vite client can import the exact same module at
// runtime. TypeScript consumers get the inferred types through JSDoc.

import { z } from 'zod'

const asText = (maxLength, fallback = '') =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().slice(0, maxLength) : fallback),
    z.string(),
  )

const asNonEmptyText = (maxLength) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().slice(0, maxLength) : ''),
    z.string().min(1),
  )

const asNumber = (fallback) =>
  z.preprocess((value) => {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
    return fallback
  }, z.number().finite())

const asNullableNumber = () =>
  z.preprocess((value) => {
    if (value === null || value === undefined || value === '') return null
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string') {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
    return null
  }, z.number().finite().nullable())

export const stationSchema = z.object({
  stationuuid: z.string().min(1),
  name: z.string().min(1),
  country: asText(100, 'Unknown'),
  state: asText(100),
  favicon: asText(500),
  url_resolved: z.string().min(1),
  language: asText(200),
  tags: asText(500),
  votes: asNumber(0),
  clickcount: asNumber(0),
  lastcheckok: asNumber(1),
  geo_lat: asNullableNumber(),
  geo_long: asNullableNumber(),
  isFallback: z.preprocess((value) => (value === true ? true : undefined), z.boolean().optional()),
})

export const stationListSchema = z.array(stationSchema)

export const submissionPayloadSchema = z.object({
  name: asNonEmptyText(400),
  url_resolved: asText(500),
  country: asText(100),
  language: asText(200),
  tags: asText(500),
  favicon: asText(500),
  user_note: asText(500),
}).refine(
  (value) => /^https?:\/\//i.test(value.url_resolved),
  { message: 'A valid http/https url_resolved is required.', path: ['url_resolved'] },
)

export const submissionResultSchema = z.object({
  id: z.number().int().nonnegative(),
  stationuuid: z.string(),
})

export const adminSubmissionSchema = z.object({
  id: z.number().int().nonnegative(),
  stationuuid: z.string(),
  name: z.string(),
  country: z.string(),
  state: z.string(),
  favicon: z.string(),
  url_resolved: z.string(),
  language: z.string(),
  tags: z.string(),
  user_note: z.string(),
  approved: z.number().int(),
  submitted_at: z.string(),
})

export const adminSubmissionListSchema = z.array(adminSubmissionSchema)

export const adminLoginResponseSchema = z.object({
  authenticated: z.boolean(),
  expiresAt: z.number(),
})

export const healthSchema = z.object({
  ok: z.boolean(),
  status: z.string(),
  version: z.string(),
  instance_id: z.string(),
  db_available: z.boolean(),
  uptime_seconds: z.number(),
})

/**
 * @typedef {import('zod').infer<typeof stationSchema>} Station
 * @typedef {import('zod').infer<typeof submissionPayloadSchema>} StationSubmissionPayload
 * @typedef {import('zod').infer<typeof adminSubmissionSchema>} AdminSubmission
 * @typedef {import('zod').infer<typeof adminLoginResponseSchema>} AdminLoginResponse
 */
