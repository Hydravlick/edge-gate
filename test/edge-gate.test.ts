import { env, exports } from "cloudflare:workers";
import { evictDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RateLimiterDO (SQLite Token Bucket)", () => {
  it("enforces capacity, computes Retry-After, refills over time, and survives eviction", async () => {
    const stub = env.RATE_LIMITER.getByName("test-client-refill");
    const t0 = Date.now();

    const d1 = await stub.consume(3, 1, 1, t0);
    const d2 = await stub.consume(3, 1, 1, t0);
    const d3 = await stub.consume(3, 1, 1, t0);
    const d4 = await stub.consume(3, 1, 1, t0);

    expect(d1.allowed).toBe(true);
    expect(d1.remaining).toBe(2);
    expect(d2.remaining).toBe(1);
    expect(d3.remaining).toBe(0);

    expect(d4.allowed).toBe(false);
    expect(d4.remaining).toBe(0);
    expect(d4.retryAfterSeconds).toBe(1);

    await evictDurableObject(stub);

    const d5 = await stub.consume(3, 1, 1, t0 + 2500);
    expect(d5.allowed).toBe(true);
    expect(d5.remaining).toBe(1);

    const snapshot = await stub.getState();
    expect(snapshot).not.toBeNull();
    expect(snapshot?.totalAllowed).toBe(4);
    expect(snapshot?.totalBlocked).toBe(1);
  });

  it("isolates buckets across different client identities", async () => {
    const clientA = env.RATE_LIMITER.getByName("client-A");
    const clientB = env.RATE_LIMITER.getByName("client-B");
    const now = Date.now();

    await clientA.consume(1, 0.1, 1, now);
    const blockedA = await clientA.consume(1, 0.1, 1, now);
    const allowedB = await clientB.consume(1, 0.1, 1, now);

    expect(blockedA.allowed).toBe(false);
    expect(allowedB.allowed).toBe(true);
  });

  it("resets bucket back to full capacity", async () => {
    const stub = env.RATE_LIMITER.getByName("client-reset");
    const now = Date.now();

    await stub.consume(1, 0.1, 1, now);
    expect((await stub.consume(1, 0.1, 1, now)).allowed).toBe(false);

    const state = await stub.reset(5, now);
    expect(state.tokens).toBe(5);
    expect((await stub.consume(5, 0.1, 1, now)).allowed).toBe(true);
  });
});

describe("MetricsDO (SQLite Telemetry)", () => {
  it("records events and computes cache hit rate and latency percentiles", async () => {
    const metrics = env.METRICS.getByName("test-metrics-shard");
    await metrics.clear();

    const samples = [
      { latencyMs: 10, cacheStatus: "HIT" as const, status: 200, rateLimited: false, country: "PT", colo: "LIS" },
      { latencyMs: 20, cacheStatus: "HIT" as const, status: 200, rateLimited: false, country: "PT", colo: "LIS" },
      { latencyMs: 50, cacheStatus: "MISS" as const, status: 200, rateLimited: false, country: "DE", colo: "FRA" },
      { latencyMs: 100, cacheStatus: "MISS" as const, status: 200, rateLimited: false, country: "PT", colo: "LIS" },
      { latencyMs: 5, cacheStatus: "BYPASS" as const, status: 429, rateLimited: true, country: "US", colo: "IAD" },
    ];

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      await metrics.record({
        tsMs: 1_700_000_000_000 + i * 1000,
        method: "GET",
        path: `/todos/${i + 1}`,
        upstream: "https://jsonplaceholder.typicode.com",
        status: s.status,
        cacheStatus: s.cacheStatus,
        rateLimited: s.rateLimited,
        latencyMs: s.latencyMs,
        country: s.country,
        colo: s.colo,
        clientKey: "ip:192.0.x.x",
      });
    }

    const summary = await metrics.getSummary(10);
    expect(summary.totalRequests).toBe(5);
    expect(summary.cacheHits).toBe(2);
    expect(summary.cacheMisses).toBe(2);
    expect(summary.cacheBypasses).toBe(1);
    expect(summary.cacheHitRate).toBe(50);
    expect(summary.rateLimitedCount).toBe(1);
    expect(summary.rateLimitedRate).toBe(20);
    expect(summary.p50LatencyMs).toBe(20);
    expect(summary.p95LatencyMs).toBe(100);
    expect(summary.byCountry[0]).toEqual({ country: "PT", count: 3 });
  });
});

describe("EdgeGate Worker HTTP Integration", () => {
  it("serves dashboard HTML and health JSON", async () => {
    const dashRes = await exports.default.fetch("https://edge-gate.local/");
    expect(dashRes.status).toBe(200);
    expect(dashRes.headers.get("Content-Type")).toContain("text/html");
    expect(await dashRes.text()).toContain("EdgeGate");

    const healthRes = await exports.default.fetch("https://edge-gate.local/api/health");
    expect(healthRes.status).toBe(200);
    const body = await healthRes.json<{ status: string; service: string }>();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("edge-gate");
  });

  it("blocks disallowed upstreams and non-HTTPS targets (SSRF guard)", async () => {
    const badHost = await exports.default.fetch(
      "https://edge-gate.local/proxy/secret?upstream=https://169.254.169.254"
    );
    expect(badHost.status).toBe(403);

    const httpTarget = await exports.default.fetch(
      "https://edge-gate.local/proxy/get?upstream=http://httpbin.org"
    );
    expect(httpTarget.status).toBe(403);
  });

  it("prevents proxy recursion loops via X-EdgeGate-Hop", async () => {
    const res = await exports.default.fetch("https://edge-gate.local/proxy/todos/1", {
      headers: { "X-EdgeGate-Hop": "1" },
    });
    expect(res.status).toBe(508);
  });

  it("caches GET responses at the edge (MISS then HIT) and enforces 429 on burst", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(JSON.stringify({ id: 42, title: "Edge cached todo" }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=60",
        },
      });
    });

    const headers = { "X-API-Key": "integration-cache-test-key" };

    await exports.default.fetch("https://edge-gate.local/api/ratelimit/reset", {
      method: "POST",
      headers,
    });

    const first = await exports.default.fetch("https://edge-gate.local/proxy/todos/42", { headers });
    expect(first.status).toBe(200);
    expect(first.headers.get("X-EdgeGate-Cache")).toBe("MISS");
    expect(first.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(first.headers.get("X-RateLimit-Remaining")).toBe("9");
    expect(await first.json()).toEqual({ id: 42, title: "Edge cached todo" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const second = await exports.default.fetch("https://edge-gate.local/proxy/todos/42", { headers });
    expect(second.status).toBe(200);
    expect(second.headers.get("X-EdgeGate-Cache")).toBe("HIT");
    expect(second.headers.get("X-RateLimit-Remaining")).toBe("8");
    expect(await second.json()).toEqual({ id: 42, title: "Edge cached todo" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 8; i++) {
      const r = await exports.default.fetch("https://edge-gate.local/proxy/todos/42", { headers });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    const blocked = await exports.default.fetch("https://edge-gate.local/proxy/todos/42", { headers });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("1");
    expect(blocked.headers.get("X-RateLimit-Remaining")).toBe("0");
    const errBody = await blocked.json<{ error: string }>();
    expect(errBody.error).toBe("Too Many Requests");
  });
});
