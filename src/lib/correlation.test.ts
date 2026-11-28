import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getCorrelationId } from './correlation'

const CORRELATION_KEY = 'world-radio-explorer-correlation-id'

describe('getCorrelationId', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.restoreAllMocks()
  })

  it('creates one anonymous id and reuses it within the tab', () => {
    const first = getCorrelationId()
    expect(first).toBeTruthy()
    expect(sessionStorage.getItem(CORRELATION_KEY)).toBe(first)
    expect(getCorrelationId()).toBe(first)
  })

  it('reuses an id that is already in sessionStorage', () => {
    sessionStorage.setItem(CORRELATION_KEY, 'existing-id')
    expect(getCorrelationId()).toBe('existing-id')
  })

  it('falls back to a page-local id when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage denied')
    })

    const first = getCorrelationId()
    expect(first).toBeTruthy()
    expect(getCorrelationId()).toBe(first)
  })
})
