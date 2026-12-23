import { renderDashboardHtml } from "./dashboard";
import { MetricsDO } from "./metrics";
import {
  buildCacheKey,
  buildUpstreamHeaders,
  extractClientIdentity,
  isRequestCacheable,
  isResponseCacheable,
  parseAllowedUpstreams,
  parsePositiveNumber,
  resolveUpstreamUrl,
} from "./proxy";
import { RateLimiterDO } from "./rate-limiter";
import type { CacheStatus, RequestMetricEvent } from "./types";

export { RateLimiterDO, MetricsDO };

const METRICS_SHARD_KEY = "global-demo";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const startMs = Date.now();
    const url = new URL(request.url);

    try {
      const allowedOrigins = parseAllowedUpstreams(env.ALLOWED_UPSTREAMS);
      const capacity = parsePositiveNumber(env.RATE_LIMIT_CAPACITY, 10);
      const refillPerSec = parsePositiveNumber(env.RATE_LIMIT_REFILL_PER_SEC, 1);
      const cacheTtlSeconds = parsePositiveNumber(env.DEFAULT_CACHE_TTL_SECONDS, 30);
      const upstreamTimeoutMs = parsePositiveNumber(env.UPSTREAM_TIMEOUT_MS, 8000);

      if (url.pathname === "/" && request.method === "GET") {
        const html = renderDashboardHtml({
          allowedUpstreams: Array.from(allowedOrigins),
          defaultUpstream: env.DEFAULT_UPSTREAM,
          capacity,
          refillPerSec,
          cacheTtlSeconds,
        });
        return new Response(html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }

      if (url.pathname === "/api/health" && request.method === "GET") {
        return Response.json({
          status: "ok",
          service: "edge-gate",
          allowedUpstreams: Array.from(allowedOrigins),
          rateLimit: { capacity, refillPerSec },
          defaultCacheTtlSeconds: cacheTtlSeconds,
          timestamp: new Date().toISOString(),
        });
      }

      if (url.pathname === "/api/metrics" && request.method === "GET") {
        const limitParam = Number(url.searchParams.get("limit") ?? "25");
        const metricsStub = env.METRICS.getByName(METRICS_SHARD_KEY);
        const summary = await metricsStub.getSummary(Number.isFinite(limitParam) ? limitParam : 25);
        return Response.json(summary, {
          headers: { "Cache-Control": "no-store" },
        });
      }

      if (url.pathname === "/api/metrics/clear" && request.method === "POST") {
        const metricsStub = env.METRICS.getByName(METRICS_SHARD_KEY);
        await metricsStub.clear();
        return Response.json({ cleared: true });
      }

      if (url.pathname === "/api/ratelimit/status" && request.method === "GET") {
        const identity = await extractClientIdentity(request);
        const limiterStub = env.RATE_LIMITER.getByName(identity.clientKey);
        const state = await limiterStub.getState(capacity, refillPerSec);
        return Response.json(
          {
            client: identity.displayKey,
            source: identity.source,
            limit: capacity,
            refillPerSec,
            state,
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      if (url.pathname === "/api/ratelimit/reset" && request.method === "POST") {
        const identity = await extractClientIdentity(request);
        const limiterStub = env.RATE_LIMITER.getByName(identity.clientKey);
        const state = await limiterStub.reset(capacity);
        return Response.json({ reset: true, client: identity.displayKey, state });
      }

      if (url.pathname === "/proxy" || url.pathname.startsWith("/proxy/")) {
        return await handleProxyRequest({
          request,
          url,
          env,
          ctx,
          startMs,
          allowedOrigins,
          capacity,
          refillPerSec,
          cacheTtlSeconds,
          upstreamTimeoutMs,
        });
      }

      return Response.json({ error: "Not found", path: url.pathname }, { status: 404 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          level: "error",
          message: "unhandled_worker_error",
          path: url.pathname,
          method: request.method,
          error: message,
        })
      );
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

async function handleProxyRequest(params: {
  request: Request;
  url: URL;
  env: Env;
  ctx: ExecutionContext;
  startMs: number;
  allowedOrigins: Set<string>;
  capacity: number;
  refillPerSec: number;
  cacheTtlSeconds: number;
  upstreamTimeoutMs: number;
}): Promise<Response> {
  const {
    request,
    url,
    env,
    ctx,
    startMs,
    allowedOrigins,
    capacity,
    refillPerSec,
    cacheTtlSeconds,
    upstreamTimeoutMs,
  } = params;

  if (request.headers.get("X-EdgeGate-Hop")) {
    return Response.json({ error: "Proxy loop detected." }, { status: 508 });
  }

  const resolution = resolveUpstreamUrl(url, env.DEFAULT_UPSTREAM, allowedOrigins);
  if (!resolution.ok) {
    return Response.json({ error: resolution.error }, { status: resolution.status });
  }

  const { targetUrl, upstreamOrigin } = resolution;
  const identity = await extractClientIdentity(request);
  const country = typeof request.cf?.country === "string" ? request.cf.country : "LOCAL";
  const colo = typeof request.cf?.colo === "string" ? request.cf.colo : "DEV";

  const limiterStub = env.RATE_LIMITER.getByName(identity.clientKey);
  const decision = await limiterStub.consume(capacity, refillPerSec, 1);

  const rateLimitHeaders = new Headers({
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(decision.resetEpochSeconds),
  });

  if (!decision.allowed) {
    const latencyMs = Math.max(0.1, Date.now() - startMs);
    rateLimitHeaders.set("Retry-After", String(decision.retryAfterSeconds));
    rateLimitHeaders.set("X-EdgeGate-Cache", "BYPASS");
    rateLimitHeaders.set("X-EdgeGate-Latency-Ms", latencyMs.toFixed(1));
    rateLimitHeaders.set("Content-Type", "application/json; charset=utf-8");

    const metric: RequestMetricEvent = {
      tsMs: Date.now(),
      method: request.method,
      path: targetUrl.pathname,
      upstream: upstreamOrigin,
      status: 429,
      cacheStatus: "BYPASS",
      rateLimited: true,
      latencyMs,
      country,
      colo,
      clientKey: identity.displayKey,
    };

    ctx.waitUntil(recordMetricSafe(env, metric));
    console.log(
      JSON.stringify({
        level: "warn",
        message: "request_rate_limited",
        client: identity.displayKey,
        path: targetUrl.pathname,
        retryAfterSeconds: decision.retryAfterSeconds,
      })
    );

    return new Response(
      JSON.stringify({
        error: "Too Many Requests",
        retryAfterSeconds: decision.retryAfterSeconds,
        limit: decision.limit,
      }),
      { status: 429, headers: rateLimitHeaders }
    );
  }

  const canUseCache = isRequestCacheable(request);
  const cache = caches.default;
  const cacheKey = canUseCache ? buildCacheKey(targetUrl) : null;

  if (cacheKey) {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      const latencyMs = Math.max(0.1, Date.now() - startMs);
      const responseHeaders = new Headers(cachedResponse.headers);
      copyHeaders(rateLimitHeaders, responseHeaders);
      responseHeaders.set("X-EdgeGate-Cache", "HIT");
      responseHeaders.set("X-EdgeGate-Latency-Ms", latencyMs.toFixed(1));
      responseHeaders.set("X-EdgeGate-Upstream", upstreamOrigin);

      ctx.waitUntil(
        recordMetricSafe(env, {
          tsMs: Date.now(),
          method: request.method,
          path: targetUrl.pathname,
          upstream: upstreamOrigin,
          status: cachedResponse.status,
          cacheStatus: "HIT",
          rateLimited: false,
          latencyMs,
          country,
          colo,
          clientKey: identity.displayKey,
        })
      );

      console.log(
        JSON.stringify({
          level: "info",
          message: "proxy_request",
          cacheStatus: "HIT",
          status: cachedResponse.status,
          path: targetUrl.pathname,
          latencyMs,
        })
      );

      return new Response(cachedResponse.body, {
        status: cachedResponse.status,
        statusText: cachedResponse.statusText,
        headers: responseHeaders,
      });
    }
  }

  const upstreamHeaders = buildUpstreamHeaders(request.headers);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(targetUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body: hasBody ? request.body : undefined,
      redirect: "follow",
      signal: AbortSignal.timeout(upstreamTimeoutMs),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    const status = isTimeout ? 504 : 502;
    const latencyMs = Math.max(0.1, Date.now() - startMs);

    ctx.waitUntil(
      recordMetricSafe(env, {
        tsMs: Date.now(),
        method: request.method,
        path: targetUrl.pathname,
        upstream: upstreamOrigin,
        status,
        cacheStatus: "BYPASS",
        rateLimited: false,
        latencyMs,
        country,
        colo,
        clientKey: identity.displayKey,
      })
    );

    console.error(
      JSON.stringify({
        level: "error",
        message: "upstream_fetch_failed",
        upstream: upstreamOrigin,
        path: targetUrl.pathname,
        status,
        error: error instanceof Error ? error.message : String(error),
      })
    );

    rateLimitHeaders.set("X-EdgeGate-Cache", "BYPASS");
    rateLimitHeaders.set("X-EdgeGate-Latency-Ms", latencyMs.toFixed(1));
    return Response.json(
      { error: isTimeout ? "Upstream gateway timeout" : "Bad gateway: upstream unreachable" },
      { status, headers: rateLimitHeaders }
    );
  }

  const latencyMs = Math.max(0.1, Date.now() - startMs);
  const willCache = Boolean(cacheKey && request.method === "GET" && isResponseCacheable(upstreamResponse));
  const cacheStatus: CacheStatus = canUseCache ? (willCache ? "MISS" : "BYPASS") : "BYPASS";

  const responseHeaders = new Headers(upstreamResponse.headers);
  copyHeaders(rateLimitHeaders, responseHeaders);
  responseHeaders.set("X-EdgeGate-Cache", cacheStatus);
  responseHeaders.set("X-EdgeGate-Latency-Ms", latencyMs.toFixed(1));
  responseHeaders.set("X-EdgeGate-Upstream", upstreamOrigin);

  if (willCache && cacheKey) {
    const cacheHeaders = new Headers(upstreamResponse.headers);
    if (!cacheHeaders.has("Cache-Control")) {
      cacheHeaders.set("Cache-Control", `public, max-age=${cacheTtlSeconds}`);
    }
    const cacheEntry = new Response(upstreamResponse.clone().body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: cacheHeaders,
    });
    ctx.waitUntil(cache.put(cacheKey, cacheEntry));
  }

  ctx.waitUntil(
    recordMetricSafe(env, {
      tsMs: Date.now(),
      method: request.method,
      path: targetUrl.pathname,
      upstream: upstreamOrigin,
      status: upstreamResponse.status,
      cacheStatus,
      rateLimited: false,
      latencyMs,
      country,
      colo,
      clientKey: identity.displayKey,
    })
  );

  console.log(
    JSON.stringify({
      level: "info",
      message: "proxy_request",
      cacheStatus,
      status: upstreamResponse.status,
      path: targetUrl.pathname,
      latencyMs,
    })
  );

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}

function copyHeaders(source: Headers, target: Headers): void {
  for (const [key, value] of source.entries()) {
    target.set(key, value);
  }
}

async function recordMetricSafe(env: Env, event: RequestMetricEvent): Promise<void> {
  try {
    const metricsStub = env.METRICS.getByName(METRICS_SHARD_KEY);
    await metricsStub.record(event);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "metrics_record_failed",
        error: error instanceof Error ? error.message : String(error),
      })
    );
  }
}
