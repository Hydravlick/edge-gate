export function renderDashboardHtml(config: {
  allowedUpstreams: string[];
  defaultUpstream: string;
  capacity: number;
  refillPerSec: number;
  cacheTtlSeconds: number;
}): string {
  const upstreamOptions = config.allowedUpstreams
    .map(
      (origin) =>
        `<option value="${escapeHtml(origin)}"${origin === config.defaultUpstream ? " selected" : ""}>${escapeHtml(origin)}</option>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>EdgeGate | Rate Limiter &amp; Caching Proxy</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #111827;
      --panel-alt: #1e293b;
      --border: #334155;
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #f38020;
      --accent-hover: #ea580c;
      --green: #22c55e;
      --yellow: #eab308;
      --red: #ef4444;
      --blue: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container {
      max-width: 1120px;
      margin: 0 auto;
      padding: 28px 20px 60px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 20px;
      margin-bottom: 24px;
    }
    .brand h1 {
      margin: 0;
      font-size: 1.65rem;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .badge {
      font-size: 0.75rem;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(243, 128, 32, 0.16);
      color: var(--accent);
      border: 1px solid rgba(243, 128, 32, 0.4);
      font-weight: 600;
    }
    .subtitle {
      margin: 6px 0 0;
      color: var(--muted);
      font-size: 0.92rem;
    }
    .config-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 0.8rem;
      color: var(--muted);
    }
    .pill {
      background: var(--panel);
      border: 1px solid var(--border);
      padding: 5px 10px;
      border-radius: 8px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 14px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .kpi-label {
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
    }
    .kpi-value {
      font-size: 1.75rem;
      font-weight: 700;
      margin-top: 6px;
    }
    .kpi-sub {
      font-size: 0.8rem;
      color: var(--muted);
      margin-top: 2px;
    }
    .section-grid {
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 16px;
      margin-bottom: 24px;
    }
    @media (max-width: 860px) {
      .section-grid { grid-template-columns: 1fr; }
    }
    h2 {
      margin: 0 0 12px;
      font-size: 1.05rem;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 12px;
    }
    select, input[type="text"] {
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 11px;
      font-size: 0.88rem;
    }
    input[type="text"] { flex: 1; min-width: 140px; }
    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 14px;
    }
    button {
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--panel-alt);
      color: var(--text);
      padding: 8px 13px;
      border-radius: 8px;
      font-size: 0.85rem;
      font-weight: 600;
      transition: background 0.15s, border-color 0.15s;
    }
    button:hover { border-color: var(--accent); }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #0b1120;
    }
    button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    button.danger { border-color: rgba(239, 68, 68, 0.5); color: #fca5a5; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .console {
      background: #020617;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.8rem;
      max-height: 220px;
      overflow-y: auto;
      white-space: pre-wrap;
    }
    .tag {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 0.74rem;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .tag-hit { background: rgba(34, 197, 94, 0.18); color: var(--green); }
    .tag-miss { background: rgba(56, 189, 248, 0.18); color: var(--blue); }
    .tag-bypass { background: rgba(234, 179, 8, 0.18); color: var(--yellow); }
    .tag-429 { background: rgba(239, 68, 68, 0.2); color: var(--red); }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }
    th, td {
      text-align: left;
      padding: 8px 10px;
      border-bottom: 1px solid rgba(51, 65, 85, 0.6);
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 0.76rem;
      text-transform: uppercase;
    }
    .table-wrap { overflow-x: auto; }
    .arch-list {
      margin: 0;
      padding-left: 18px;
      color: var(--muted);
      font-size: 0.88rem;
    }
    .arch-list li { margin-bottom: 7px; }
    .arch-list strong { color: var(--text); }
    .mini-bars { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
    .bar-row { display: flex; align-items: center; gap: 8px; font-size: 0.82rem; }
    .bar-track { flex: 1; height: 8px; background: var(--bg); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; background: var(--accent); border-radius: 999px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <h1>EdgeGate <span class="badge">Cloudflare Workers + SQLite DO</span></h1>
        <p class="subtitle">Per-client token bucket rate limiter, edge cache, and request metrics</p>
      </div>
      <div class="config-pills">
        <span class="pill">Bucket: ${config.capacity} reqs / ${config.refillPerSec}/s refill</span>
        <span class="pill">Cache TTL: ${config.cacheTtlSeconds}s</span>
      </div>
    </header>

    <div class="kpi-grid">
      <div class="card">
        <div class="kpi-label">Total Requests</div>
        <div class="kpi-value" id="kpi-total">—</div>
        <div class="kpi-sub" id="kpi-bucket">Bucket: checking…</div>
      </div>
      <div class="card">
        <div class="kpi-label">Cache Hit Ratio</div>
        <div class="kpi-value" id="kpi-hitrate">—</div>
        <div class="kpi-sub" id="kpi-cache-counts">HIT 0 / MISS 0</div>
      </div>
      <div class="card">
        <div class="kpi-label">Rate Limited (429)</div>
        <div class="kpi-value" id="kpi-blocked">—</div>
        <div class="kpi-sub" id="kpi-blocked-rate">0% blocked</div>
      </div>
      <div class="card">
        <div class="kpi-label">Latency (P50 / P95)</div>
        <div class="kpi-value" id="kpi-latency">—</div>
        <div class="kpi-sub" id="kpi-avg-latency">Avg: —</div>
      </div>
    </div>

    <div class="section-grid">
      <div class="card">
        <h2>Interactive Proxy &amp; Rate-Limit Tester</h2>
        <div class="controls">
          <select id="upstream-select" aria-label="Upstream Origin">${upstreamOptions}</select>
          <input id="path-input" type="text" value="/todos/1" placeholder="/todos/1" aria-label="Upstream Path" />
        </div>
        <div class="btn-row">
          <button class="primary" id="btn-one">Send 1 Request</button>
          <button id="btn-five">Send 5 Requests</button>
          <button id="btn-burst">Burst 14 (Trigger 429)</button>
          <button id="btn-reset-bucket">Reset My Bucket</button>
          <button class="danger" id="btn-clear-metrics">Clear Metrics</button>
        </div>
        <div class="console" id="test-console">Click "Send 1 Request" or "Burst 14" to inspect live X-EdgeGate-Cache and X-RateLimit-* headers.</div>
      </div>

      <div class="card">
        <h2>How it works</h2>
        <ul class="arch-list">
          <li><strong>Rate limiting:</strong> Each client routes to its own SQLite <code>RateLimiterDO</code> via <code>getByName()</code> for token-bucket checks.</li>
          <li><strong>Edge caching:</strong> Eligible <code>GET/HEAD</code> responses stream through while populating <code>caches.default</code> via <code>ctx.waitUntil()</code>.</li>
          <li><strong>Upstream guards:</strong> HTTPS allowlist, loop header check, and <code>AbortSignal.timeout()</code> returning <code>502/504</code> on failure.</li>
          <li><strong>Metrics:</strong> Request logs persist to <code>MetricsDO</code> asynchronously after the response is returned.</li>
        </ul>
        <h2 style="margin-top: 16px;">Traffic by Country / Colo</h2>
        <div class="mini-bars" id="geo-bars"><span style="color: var(--muted); font-size: 0.84rem;">No requests recorded yet.</span></div>
      </div>
    </div>

    <div class="card">
      <h2>Recent Proxied Requests</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Method</th>
              <th>Path</th>
              <th>Status</th>
              <th>Cache</th>
              <th>Latency</th>
              <th>Country / Colo</th>
              <th>Client</th>
            </tr>
          </thead>
          <tbody id="recent-body">
            <tr><td colspan="8" style="color: var(--muted);">Waiting for requests…</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    const consoleEl = document.getElementById("test-console");
    const upstreamEl = document.getElementById("upstream-select");
    const pathEl = document.getElementById("path-input");

    function logLine(text) {
      const time = new Date().toLocaleTimeString();
      if (consoleEl.textContent.startsWith("Click ")) consoleEl.textContent = "";
      consoleEl.textContent = "[" + time + "] " + text + "\\n" + consoleEl.textContent;
    }

    async function sendProxyRequest() {
      const upstream = upstreamEl.value;
      const rawPath = pathEl.value.trim() || "/";
      const cleanPath = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
      const url = "/proxy" + cleanPath + (cleanPath.includes("?") ? "&" : "?") + "upstream=" + encodeURIComponent(upstream);

      const res = await fetch(url);
      const cache = res.headers.get("X-EdgeGate-Cache") || "—";
      const rem = res.headers.get("X-RateLimit-Remaining") || "—";
      const lim = res.headers.get("X-RateLimit-Limit") || "—";
      const lat = res.headers.get("X-EdgeGate-Latency-Ms") || "—";
      const retry = res.headers.get("Retry-After");
      const extra = retry ? " | Retry-After=" + retry + "s" : "";
      logLine("HTTP " + res.status + " | Cache=" + cache + " | RateLimit=" + rem + "/" + lim + " | Latency=" + lat + "ms" + extra);
    }

    async function runBatch(count) {
      const buttons = document.querySelectorAll("button");
      buttons.forEach(b => b.disabled = true);
      try {
        for (let i = 0; i < count; i++) {
          await sendProxyRequest();
        }
      } finally {
        buttons.forEach(b => b.disabled = false);
        await refreshDashboard();
      }
    }

    async function refreshDashboard() {
      try {
        const [metricsRes, rlRes] = await Promise.all([
          fetch("/api/metrics"),
          fetch("/api/ratelimit/status")
        ]);
        const m = await metricsRes.json();
        const rl = await rlRes.json();

        document.getElementById("kpi-total").textContent = m.totalRequests;
        document.getElementById("kpi-bucket").textContent = rl.state
          ? "Tokens left: " + rl.state.tokens + " / " + rl.limit
          : "Tokens left: " + rl.limit + " / " + rl.limit + " (fresh)";
        document.getElementById("kpi-hitrate").textContent = m.cacheHitRate + "%";
        document.getElementById("kpi-cache-counts").textContent = "HIT " + m.cacheHits + " / MISS " + m.cacheMisses + " / BYPASS " + m.cacheBypasses;
        document.getElementById("kpi-blocked").textContent = m.rateLimitedCount;
        document.getElementById("kpi-blocked-rate").textContent = m.rateLimitedRate + "% blocked";
        document.getElementById("kpi-latency").textContent = m.p50LatencyMs + " / " + m.p95LatencyMs + " ms";
        document.getElementById("kpi-avg-latency").textContent = "Avg: " + m.avgLatencyMs + " ms";

        const geoBars = document.getElementById("geo-bars");
        if (!m.byCountry.length) {
          geoBars.innerHTML = '<span style="color: var(--muted); font-size: 0.84rem;">No requests recorded yet.</span>';
        } else {
          const max = Math.max(...m.byCountry.map(x => x.count), 1);
          geoBars.innerHTML = m.byCountry.map(item => {
            const pct = Math.round((item.count / max) * 100);
            return '<div class="bar-row"><span style="width: 44px; font-weight: 600;">' + item.country + '</span><div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div><span style="width: 36px; text-align: right; color: var(--muted);">' + item.count + '</span></div>';
          }).join("");
        }

        const tbody = document.getElementById("recent-body");
        if (!m.recent.length) {
          tbody.innerHTML = '<tr><td colspan="8" style="color: var(--muted);">No requests recorded yet.</td></tr>';
        } else {
          tbody.innerHTML = m.recent.map(ev => {
            const statusBadge = ev.status === 429
              ? '<span class="tag tag-429">429</span>'
              : '<span class="tag tag-hit">' + ev.status + '</span>';
            const cacheClass = ev.cacheStatus === "HIT" ? "tag-hit" : ev.cacheStatus === "MISS" ? "tag-miss" : "tag-bypass";
            return "<tr>"
              + "<td>" + new Date(ev.tsMs).toLocaleTimeString() + "</td>"
              + "<td>" + ev.method + "</td>"
              + "<td><code>" + ev.path + "</code></td>"
              + "<td>" + statusBadge + "</td>"
              + '<td><span class="tag ' + cacheClass + '">' + ev.cacheStatus + "</span></td>"
              + "<td>" + ev.latencyMs + " ms</td>"
              + "<td>" + ev.country + " / " + ev.colo + "</td>"
              + "<td><code>" + ev.clientKey + "</code></td>"
              + "</tr>";
          }).join("");
        }
      } catch (err) {
        console.error(err);
      }
    }

    document.getElementById("btn-one").addEventListener("click", () => runBatch(1));
    document.getElementById("btn-five").addEventListener("click", () => runBatch(5));
    document.getElementById("btn-burst").addEventListener("click", () => runBatch(14));
    document.getElementById("btn-reset-bucket").addEventListener("click", async () => {
      await fetch("/api/ratelimit/reset", { method: "POST" });
      logLine("Rate limit bucket reset to full capacity.");
      await refreshDashboard();
    });
    document.getElementById("btn-clear-metrics").addEventListener("click", async () => {
      await fetch("/api/metrics/clear", { method: "POST" });
      logLine("Metrics cleared.");
      await refreshDashboard();
    });

    refreshDashboard();
    setInterval(refreshDashboard, 5000);
  </script>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
