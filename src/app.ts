// Builds the Fastify app: registers plugins, middleware and routes. Kept separate from server.ts so tests can import it without opening a port.
import Fastify from "fastify"
import { healthRoutes } from "./routes/health.js"
import { shortenRoutes } from "./routes/shorten.js"
import { redirectRoutes } from "./routes/redirect.js"
import { statsRoutes } from "./routes/stats.js"
import { config } from "./config.js"

interface BuildAppOptions {
    trustProxy?: boolean | string[]
}

export function buildApp({ trustProxy = config.TRUST_PROXY }: BuildAppOptions = {}) {
    // nginx stamps every request with an id; reusing it ties its log line to ours.
    const app = Fastify({logger:true, trustProxy, requestIdHeader: "x-request-id"})
    app.register(healthRoutes)
    app.register(shortenRoutes)
    app.register(statsRoutes)
    app.register(redirectRoutes)
    return app
}