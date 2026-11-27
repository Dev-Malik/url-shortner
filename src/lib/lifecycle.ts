// Tracks whether this process has started shutting down, so /health/ready can stop attracting traffic.
let shuttingDown = false

export function isShuttingDown(): boolean {
  return shuttingDown
}

export function markShuttingDown(value = true): void {
  shuttingDown = value
}
