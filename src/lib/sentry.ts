import * as Sentry from '@sentry/react'
import { getCorrelationId } from './correlation'

const DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined

if (DSN) {
  Sentry.init({
    dsn: DSN,
    environment: import.meta.env.MODE,
    tracesSampleRate: import.meta.env.DEV ? 1.0 : 0.2,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: import.meta.env.DEV ? 1.0 : 0.5,
    integrations: [
      Sentry.browserTracingIntegration(),
    ],
  })

  // The same anonymous id is sent as `sessionId` with analytics events and
  // errors, so a Sentry issue can be joined to the user's action funnel.
  const correlationId = getCorrelationId()
  Sentry.setTag('correlation_id', correlationId)
  Sentry.setContext('session', { id: correlationId })
}
