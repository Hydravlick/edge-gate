# EdgeGate

HTTP reverse proxy with per-client rate limiting, edge caching, and request metrics built on Cloudflare Workers and SQLite Durable Objects.

Live demo: https://edge-gate.hydravlick.workers.dev

## How it works

1. Incoming `/proxy/*` requests are checked against an HTTPS upstream allowlist (`ALLOWED_UPSTREAMS`) and a hop header (`X-EdgeGate-Hop`) to block SSRF and proxy loops.
2. Each client (by hashed `X-API-Key` or `CF-Connecting-IP`) is routed to its own `RateLimiterDO` instance using `getByName()`. The Durable Object runs a token bucket persisted in SQLite and cleans up inactive rows with a 24h alarm.
3. Cacheable `GET`/`HEAD` requests check `caches.default`. On a miss, the upstream response body is streamed back to the client while `ctx.waitUntil()` stores a copy in cache and records metrics in `MetricsDO`.
4. `/` serves a small dashboard to send test requests, trigger `429` responses, and inspect latency percentiles (P50/P95) and cache hit rate.

## Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Live dashboard and request tester |
| `ANY` | `/proxy/*` | Rate-limited caching proxy (supports `?upstream=https://...`) |
| `GET` | `/api/health` | Health check and active config |
| `GET` | `/api/metrics` | Latency percentiles, cache hit ratio, status/country stats |
| `POST` | `/api/metrics/clear` | Clear stored metrics |
| `GET` | `/api/ratelimit/status` | Current client's token bucket state |
| `POST` | `/api/ratelimit/reset` | Reset current client's bucket |

## Running locally

```bash
npm install
npm run types
npm run typecheck
npm test
npm run dev
```

## Deploy

Uses SQLite-backed Durable Objects (`new_sqlite_classes`), which work on the Cloudflare Workers free tier:

```bash
npx wrangler login
npm run deploy
```
