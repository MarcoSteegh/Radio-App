// The station shape is inferred from the shared zod contract, so the client
// and the server cannot drift apart silently.
import type { Station } from '../../shared/contracts.js'
export type { Station } from '../../shared/contracts.js'

export type NearbyStation = Station & { distanceKm: number }

export type Toast = {
  id: number
  text: string
  tone: 'info' | 'success' | 'error'
}

export type LoadOptions = {
  silent?: boolean
}
