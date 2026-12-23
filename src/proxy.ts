const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "host",
  "x-api-key",
]);

const CACHEABLE_STATUS_CODES = new Set([200, 203, 204, 206, 300, 301, 404, 410]);

export interface ClientIdentity {
  clientKey: string;
  displayKey: string;
  source: "api-key" | "cf-connecting-ip" | "x-forwarded-for" | "anonymous";
}

export type UpstreamResolution =
  | { ok: true; targetUrl: URL; upstreamOrigin: string }
  | { ok: false; status: number; error: string };

export function parseAllowedUpstreams(csv: string): Set<string> {
  const origins = new Set<string>();
  for (const raw of csv.split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:") {
        origins.add(parsed.origin);
      }
    } catch {
      continue;
    }
  }
  return origins;
}

export function resolveUpstreamUrl(
  requestUrl: URL,
  defaultUpstream: string,
  allowedOrigins: Set<string>
): UpstreamResolution {
  const rawUpstream = requestUrl.searchParams.get("upstream") ?? defaultUpstream;

  let base: URL;
  try {
    base = new URL(rawUpstream);
  } catch {
    return { ok: false, status: 400, error: "Invalid upstream URL parameter." };
  }

  if (base.protocol !== "https:") {
    return { ok: false, status: 403, error: "Only HTTPS upstream origins are permitted." };
  }

  if (!allowedOrigins.has(base.origin)) {
    return {
      ok: false,
      status: 403,
      error: `Upstream origin '${base.origin}' is not in the allowlist.`,
    };
  }

  if (base.origin === requestUrl.origin) {
    return { ok: false, status: 400, error: "Proxy loop detected: upstream cannot match proxy origin." };
  }

  const subPath = requestUrl.pathname.replace(/^\/proxy/, "") || "/";
  const targetUrl = new URL(subPath, base.origin);

  for (const [key, value] of requestUrl.searchParams.entries()) {
    if (key !== "upstream") {
      targetUrl.searchParams.append(key, value);
    }
  }

  return { ok: true, targetUrl, upstreamOrigin: base.origin };
}

export async function extractClientIdentity(request: Request): Promise<ClientIdentity> {
  const apiKey = request.headers.get("X-API-Key")?.trim();
  if (apiKey) {
    const hashHex = await sha256Hex(apiKey);
    const shortHash = hashHex.slice(0, 16);
    return {
      clientKey: `apikey:${shortHash}`,
      displayKey: `key:${shortHash.slice(0, 8)}`,
      source: "api-key",
    };
  }

  const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) {
    return {
      clientKey: `ip:${cfIp}`,
      displayKey: maskIp(cfIp),
      source: "cf-connecting-ip",
    };
  }

  const forwarded = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded) {
    return {
      clientKey: `ip:${forwarded}`,
      displayKey: maskIp(forwarded),
      source: "x-forwarded-for",
    };
  }

  return {
    clientKey: "ip:local-dev",
    displayKey: "local-dev",
    source: "anonymous",
  };
}

export function isRequestCacheable(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return false;
  }
  if (request.headers.has("Authorization")) {
    return false;
  }
  const cacheControl = (request.headers.get("Cache-Control") ?? "").toLowerCase();
  if (cacheControl.includes("no-store") || cacheControl.includes("no-cache")) {
    return false;
  }
  return true;
}

export function isResponseCacheable(response: Response): boolean {
  if (!CACHEABLE_STATUS_CODES.has(response.status)) {
    return false;
  }
  const cacheControl = (response.headers.get("Cache-Control") ?? "").toLowerCase();
  if (cacheControl.includes("no-store") || cacheControl.includes("private")) {
    return false;
  }
  return true;
}

export function buildUpstreamHeaders(incoming: Headers): Headers {
  const headers = new Headers();
  for (const [key, value] of incoming.entries()) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower.startsWith("cf-")) {
      continue;
    }
    headers.set(key, value);
  }
  headers.set("X-EdgeGate-Hop", "1");
  if (!headers.has("User-Agent")) {
    headers.set("User-Agent", "EdgeGate-Proxy/1.0 (+https://github.com/Hydravlick/edge-gate)");
  }
  return headers;
}

export function buildCacheKey(targetUrl: URL): Request {
  const normalized = new URL(targetUrl.toString());
  normalized.searchParams.sort();
  return new Request(normalized.toString(), { method: "GET" });
}

export function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function maskIp(ip: string): string {
  if (ip.includes(".")) {
    const parts = ip.split(".");
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.x.x`;
    }
  }
  if (ip.includes(":")) {
    const parts = ip.split(":");
    return `${parts.slice(0, 3).join(":")}::`;
  }
  return ip;
}
