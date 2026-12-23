import { DurableObject } from "cloudflare:workers";
import type { CacheStatus, MetricsSummary, RequestMetricEvent } from "./types";

const MAX_STORED_EVENTS = 500;

interface EventRow {
  [key: string]: SqlStorageValue;
  ts_ms: number;
  method: string;
  path: string;
  upstream: string;
  status: number;
  cache_status: string;
  rate_limited: number;
  latency_ms: number;
  country: string;
  colo: string;
  client_key: string;
}

export class MetricsDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS request_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts_ms INTEGER NOT NULL,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          upstream TEXT NOT NULL,
          status INTEGER NOT NULL,
          cache_status TEXT NOT NULL,
          rate_limited INTEGER NOT NULL,
          latency_ms REAL NOT NULL,
          country TEXT NOT NULL,
          colo TEXT NOT NULL,
          client_key TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_request_events_ts ON request_events(ts_ms DESC);
      `);
    });
  }

  async record(event: RequestMetricEvent): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO request_events (
        ts_ms, method, path, upstream, status, cache_status,
        rate_limited, latency_ms, country, colo, client_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      event.tsMs,
      event.method,
      event.path,
      event.upstream,
      event.status,
      event.cacheStatus,
      event.rateLimited ? 1 : 0,
      event.latencyMs,
      event.country,
      event.colo,
      event.clientKey
    );

    this.ctx.storage.sql.exec(
      `DELETE FROM request_events
       WHERE id NOT IN (
         SELECT id FROM request_events ORDER BY id DESC LIMIT ?
       )`,
      MAX_STORED_EVENTS
    );
  }

  async getSummary(recentLimit = 25): Promise<MetricsSummary> {
    const safeLimit = Math.max(1, Math.min(100, recentLimit));
    const rows = this.ctx.storage.sql
      .exec<EventRow>(
        `SELECT ts_ms, method, path, upstream, status, cache_status,
                rate_limited, latency_ms, country, colo, client_key
         FROM request_events
         ORDER BY id DESC`
      )
      .toArray();

    const totalRequests = rows.length;
    if (totalRequests === 0) {
      return {
        totalRequests: 0,
        cacheHits: 0,
        cacheMisses: 0,
        cacheBypasses: 0,
        cacheHitRate: 0,
        rateLimitedCount: 0,
        rateLimitedRate: 0,
        p50LatencyMs: 0,
        p95LatencyMs: 0,
        avgLatencyMs: 0,
        byStatus: {},
        byCountry: [],
        byColo: [],
        recent: [],
      };
    }

    let cacheHits = 0;
    let cacheMisses = 0;
    let cacheBypasses = 0;
    let rateLimitedCount = 0;
    let latencySum = 0;
    const latencies: number[] = [];
    const byStatus: Record<string, number> = {};
    const countryMap = new Map<string, number>();
    const coloMap = new Map<string, number>();

    for (const row of rows) {
      if (row.cache_status === "HIT") cacheHits += 1;
      else if (row.cache_status === "MISS") cacheMisses += 1;
      else cacheBypasses += 1;

      if (row.rate_limited === 1) rateLimitedCount += 1;

      latencySum += row.latency_ms;
      latencies.push(row.latency_ms);

      const statusKey = String(row.status);
      byStatus[statusKey] = (byStatus[statusKey] ?? 0) + 1;

      countryMap.set(row.country, (countryMap.get(row.country) ?? 0) + 1);
      coloMap.set(row.colo, (coloMap.get(row.colo) ?? 0) + 1);
    }

    latencies.sort((a, b) => a - b);

    const cacheEligible = cacheHits + cacheMisses;
    const cacheHitRate = cacheEligible > 0 ? Number(((cacheHits / cacheEligible) * 100).toFixed(1)) : 0;
    const rateLimitedRate = Number(((rateLimitedCount / totalRequests) * 100).toFixed(1));

    const byCountry = Array.from(countryMap.entries())
      .map(([country, count]) => ({ country, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const byColo = Array.from(coloMap.entries())
      .map(([colo, count]) => ({ colo, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const recent: RequestMetricEvent[] = rows.slice(0, safeLimit).map((row) => ({
      tsMs: row.ts_ms,
      method: row.method,
      path: row.path,
      upstream: row.upstream,
      status: row.status,
      cacheStatus: row.cache_status as CacheStatus,
      rateLimited: row.rate_limited === 1,
      latencyMs: Number(row.latency_ms.toFixed(1)),
      country: row.country,
      colo: row.colo,
      clientKey: row.client_key,
    }));

    return {
      totalRequests,
      cacheHits,
      cacheMisses,
      cacheBypasses,
      cacheHitRate,
      rateLimitedCount,
      rateLimitedRate,
      p50LatencyMs: Number(percentile(latencies, 0.5).toFixed(1)),
      p95LatencyMs: Number(percentile(latencies, 0.95).toFixed(1)),
      avgLatencyMs: Number((latencySum / totalRequests).toFixed(1)),
      byStatus,
      byCountry,
      byColo,
      recent,
    };
  }

  async clear(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM request_events");
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
}
