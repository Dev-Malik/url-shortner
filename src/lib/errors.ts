// Custom error classes (NotFound, Conflict, RateLimited...) mapped to HTTP status codes.
export class AliasTakenError extends Error {
  constructor(alias: string) {
    super(`Alias already taken: ${alias}`)
    this.name = "AliasTakenError"
  }
}
