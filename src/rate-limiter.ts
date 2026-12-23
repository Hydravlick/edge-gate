import { DurableObject } from "cloudflare:workers";
import type { BucketSnapshot, RateLimitDecision } from "./types";

const STALE_BUCKET_TTL_MS = 24 * 60 * 60 * 1000;

interface BucketRow {
  [key: string]: SqlStorageValue;
  tokens: number;
  last_refill_ms: number;
  total_allowed: number;
  total_blocked: number;
}

export class RateLimiterDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS bucket (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          tokens REAL NOT NULL,
          last_refill_ms INTEGER NOT NULL,
          total_allowed INTEGER NOT NULL DEFAULT 0,
          total_blocked INTEGER NOT NULL DEFAULT 0
        )
      `);
    });
  }

  async consume(
    capacity: number,
    refillPerSecond: number,
    cost = 1,
    nowMs = Date.now()
  ): Promise<RateLimitDecision> {
    const safeCapacity = Math.max(1, capacity);
    const safeRefill = Math.max(0.01, refillPerSecond);
    const safeCost = Math.max(1, cost);

    const existing = this.readBucket();
    let currentTokens = safeCapacity;
    let totalAllowed = 0;
    let totalBlocked = 0;

    if (existing) {
      const elapsedSeconds = Math.max(0, (nowMs - existing.last_refill_ms) / 1000);
      currentTokens = Math.min(safeCapacity, existing.tokens + elapsedSeconds * safeRefill);
      totalAllowed = existing.total_allowed;
      totalBlocked = existing.total_blocked;
    }

    let allowed = false;
    let nextTokens = currentTokens;
    let retryAfterSeconds = 0;

    if (currentTokens >= safeCost) {
      allowed = true;
      nextTokens = currentTokens - safeCost;
      totalAllowed += 1;
    } else {
      allowed = false;
      totalBlocked += 1;
      const deficit = safeCost - currentTokens;
      retryAfterSeconds = Math.max(1, Math.ceil(deficit / safeRefill));
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO bucket (id, tokens, last_refill_ms, total_allowed, total_blocked)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         tokens = excluded.tokens,
         last_refill_ms = excluded.last_refill_ms,
         total_allowed = excluded.total_allowed,
         total_blocked = excluded.total_blocked`,
      nextTokens,
      nowMs,
      totalAllowed,
      totalBlocked
    );

    await this.ctx.storage.setAlarm(Math.max(nowMs, Date.now()) + STALE_BUCKET_TTL_MS);

    const tokensToFull = Math.max(0, safeCapacity - nextTokens);
    const secondsToFull = Math.ceil(tokensToFull / safeRefill);
    const resetEpochSeconds = Math.floor(nowMs / 1000) + secondsToFull;

    return {
      allowed,
      limit: safeCapacity,
      remaining: Math.max(0, Math.floor(nextTokens)),
      resetEpochSeconds,
      retryAfterSeconds,
    };
  }

  async getState(capacity?: number, refillPerSecond?: number, nowMs = Date.now()): Promise<BucketSnapshot | null> {
    const existing = this.readBucket();
    if (!existing) {
      return null;
    }

    let tokens = existing.tokens;
    if (capacity !== undefined && refillPerSecond !== undefined) {
      const elapsedSeconds = Math.max(0, (nowMs - existing.last_refill_ms) / 1000);
      tokens = Math.min(capacity, existing.tokens + elapsedSeconds * refillPerSecond);
    }

    return {
      tokens: Number(tokens.toFixed(2)),
      lastRefillMs: existing.last_refill_ms,
      totalAllowed: existing.total_allowed,
      totalBlocked: existing.total_blocked,
    };
  }

  async reset(capacity: number, nowMs = Date.now()): Promise<BucketSnapshot> {
    const safeCapacity = Math.max(1, capacity);
    this.ctx.storage.sql.exec(
      `INSERT INTO bucket (id, tokens, last_refill_ms, total_allowed, total_blocked)
       VALUES (1, ?, ?, 0, 0)
       ON CONFLICT(id) DO UPDATE SET
         tokens = excluded.tokens,
         last_refill_ms = excluded.last_refill_ms,
         total_allowed = 0,
         total_blocked = 0`,
      safeCapacity,
      nowMs
    );
    await this.ctx.storage.deleteAlarm();
    return {
      tokens: safeCapacity,
      lastRefillMs: nowMs,
      totalAllowed: 0,
      totalBlocked: 0,
    };
  }

  override async alarm(): Promise<void> {
    const existing = this.readBucket();
    if (!existing) {
      return;
    }
    const inactiveMs = Date.now() - existing.last_refill_ms;
    if (inactiveMs >= STALE_BUCKET_TTL_MS - 60_000) {
      this.ctx.storage.sql.exec("DELETE FROM bucket WHERE id = 1");
    }
  }

  private readBucket(): BucketRow | null {
    const rows = this.ctx.storage.sql
      .exec<BucketRow>("SELECT tokens, last_refill_ms, total_allowed, total_blocked FROM bucket WHERE id = 1")
      .toArray();
    return rows[0] ?? null;
  }
}
