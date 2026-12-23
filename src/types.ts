export type CacheStatus = "HIT" | "MISS" | "BYPASS";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetEpochSeconds: number;
  retryAfterSeconds: number;
}

export interface BucketSnapshot {
  tokens: number;
  lastRefillMs: number;
  totalAllowed: number;
  totalBlocked: number;
}

export interface RequestMetricEvent {
  tsMs: number;
  method: string;
  path: string;
  upstream: string;
  status: number;
  cacheStatus: CacheStatus;
  rateLimited: boolean;
  latencyMs: number;
  country: string;
  colo: string;
  clientKey: string;
}

export interface MetricsSummary {
  totalRequests: number;
  cacheHits: number;
  cacheMisses: number;
  cacheBypasses: number;
  cacheHitRate: number;
  rateLimitedCount: number;
  rateLimitedRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  avgLatencyMs: number;
  byStatus: Record<string, number>;
  byCountry: Array<{ country: string; count: number }>;
  byColo: Array<{ colo: string; count: number }>;
  recent: RequestMetricEvent[];
}
