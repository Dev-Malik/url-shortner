// k6 load test for GET /:code over MANY codes (seed them first with load-tests/seed.sh).
// Env: BASE_URL (default nginx on 3001), CODES (how many seeded codes, default 10000),
//      VUS (default 50), DURATION (default 20s), MISS_RATE (0..1, share of unknown codes -> 404, default 0).
import http from "k6/http"
import { check } from "k6"

const BASE_URL = __ENV.BASE_URL || "http://localhost:3001"
const CODES = Number(__ENV.CODES || 10000)
const MISS_RATE = Number(__ENV.MISS_RATE || 0)

export const options = {
  vus: Number(__ENV.VUS || 50),
  duration: __ENV.DURATION || "20s",
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<100"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
}

const codeFor = (i) => `lt${String(i).padStart(7, "0")}`

export default function () {
  const miss = Math.random() < MISS_RATE
  const i = miss ? CODES + 1 + Math.floor(Math.random() * 1000) : 1 + Math.floor(Math.random() * CODES)
  const res = http.get(`${BASE_URL}/${codeFor(i)}`, {
    redirects: 0,
    responseCallback: http.expectedStatuses(miss ? 404 : 302),
  })
  check(res, { "expected status": (r) => r.status === (miss ? 404 : 302) })
}
