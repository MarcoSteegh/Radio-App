import os from 'node:os'

// Stable for the lifetime of the process, unique across API replicas. Included
// in health and admin metrics so a mixed response can be traced to one pod.
export const INSTANCE_ID = `${os.hostname()}:${process.pid}`
