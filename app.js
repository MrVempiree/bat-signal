// bat-signal — Vempire uptime/status dashboard
// Pure logic is exported for tests; UI is guarded so importing in Node is safe.

export const HISTORY_CAP = 50;
export const STORAGE_KEY = "bat-signal-targets-v1";
export const DEMO_KEY = "bat-signal-demo-v1";
// Default probe timeout: a hung fetch used to hang "Check now" forever.
export const PROBE_TIMEOUT_MS = 10000;

// ---------- Pure logic ----------

export function isValidUrl(value) {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateTargetInput(name, url) {
  const errors = [];
  if (typeof name !== "string" || name.trim() === "") errors.push("Name is required.");
  if (!isValidUrl(url)) errors.push("A valid http:// or https:// URL is required.");
  return { valid: errors.length === 0, errors };
}

export function createTarget(name, url, id) {
  return {
    id: id || `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: String(name).trim(),
    url: String(url).trim(),
    history: [],
    lastStatus: "unknown",
    lastChecked: null,
    lastMs: null,
  };
}

export function addHistoryPoint(history, point, cap = HISTORY_CAP) {
  const next = [...(Array.isArray(history) ? history : []), point];
  return cap > 0 && next.length > cap ? next.slice(next.length - cap) : next;
}

export function computeUptime(history) {
  if (!Array.isArray(history) || history.length === 0) return null;
  // Only decisive points count: confirmed-up ("up") and confirmed-down
  // ("down"). "reachable" points prove the server answered but say nothing
  // about its health, so they are excluded — counting them either way
  // would invent uptime. Legacy points without a status fall back to `ok`.
  const decisive = history.filter((p) => {
    if (!p || typeof p !== "object") return false;
    if (typeof p.status === "string") return p.status === "up" || p.status === "down";
    return typeof p.ok === "boolean";
  });
  if (decisive.length === 0) return null;
  const up = decisive.filter((p) => (p.status ? p.status === "up" : p.ok === true)).length;
  return Math.round((up / decisive.length) * 1000) / 10;
}

export function summarize(targets) {
  const list = Array.isArray(targets) ? targets : [];
  let up = 0;
  let reachable = 0;
  let down = 0;
  let unknown = 0;
  const times = [];
  for (const t of list) {
    if (t.lastStatus === "up") up += 1;
    else if (t.lastStatus === "reachable") reachable += 1;
    else if (t.lastStatus === "down") down += 1;
    else unknown += 1;
    if (typeof t.lastMs === "number" && Number.isFinite(t.lastMs)) times.push(t.lastMs);
  }
  const avgResponseMs = times.length
    ? Math.round(times.reduce((a, b) => a + b, 0) / times.length)
    : null;
  return { total: list.length, up, reachable, down, unknown, avgResponseMs };
}

export function sparklinePoints(history, width = 120, height = 32) {
  if (!Array.isArray(history) || history.length === 0) return "";
  const pad = 2;
  const usableH = Math.max(1, height - pad * 2);
  const values = history.map((p) => (p && typeof p.ms === "number" ? p.ms : 0));
  const maxMs = Math.max(...values, 1);
  // A point plots at its latency height when it is confirmed-up or
  // reachable (the latency is real in both cases); a down point drops low.
  // The status string wins when present: legacy points stored with
  // status "up" but no ok flag used to plot low, hiding healthy history.
  const plotsHigh = (p) => {
    if (!p) return false;
    if (typeof p.status === "string") return p.status === "up" || p.status === "reachable";
    return p.ok === true;
  };
  if (history.length === 1) {
    const y = plotsHigh(history[0]) ? pad + usableH - (values[0] / maxMs) * usableH : height - pad;
    return `0,${round2(y)} ${width},${round2(y)}`;
  }
  return history
    .map((p, i) => {
      const x = (i / (history.length - 1)) * width;
      const y = plotsHigh(p) ? pad + usableH - ((p.ms || 0) / maxMs) * usableH : height - pad;
      return `${round2(x)},${round2(y)}`;
    })
    .join(" ");
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Classify one fetch response into an honest verdict.
 *
 * - readable 2xx            -> "up"        (confirmed healthy; ok: true)
 * - readable non-2xx        -> "down"      (the server answered with an
 *   error status, e.g. HTTP 500; ok: false, error names the status)
 * - opaque (no-cors)        -> "reachable" (something answered, but the
 *   browser cannot read the status — health is unknown, not "up")
 * - anything else / no data -> "down"
 *
 * "reachable" is deliberately not ok: the old code counted every opaque
 * response as up, so an HTTP 500 looked healthy. Reachable means only
 * "the network path works".
 */
export function classifyProbeResponse(response) {
  if (!response || typeof response !== "object") {
    return { status: "down", ok: false, error: "no response" };
  }
  if (response.type === "opaque") {
    return { status: "reachable", ok: false, error: null };
  }
  const status = Number(response.status);
  if (Number.isFinite(status) && status !== 0) {
    if (status >= 200 && status < 300) return { status: "up", ok: true, error: null };
    return { status: "down", ok: false, error: `HTTP ${status}` };
  }
  // A readable (non-opaque) response with status 0 carries no HTTP status
  // — e.g. the request failed at the network layer. That is down, not
  // "reachable": nothing answered with a status to read.
  return { status: "down", ok: false, error: "no HTTP status" };
}

export function simulateProbe(random = Math.random) {
  const ok = random() > 0.18;
  const ms = ok ? Math.round(40 + random() * 420) : Math.round(800 + random() * 1200);
  return { ok, ms, status: ok ? "up" : "down" };
}

export async function probeTarget(url, { fetchFn, nowFn, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const doFetch = fetchFn || (typeof fetch !== "undefined" ? fetch : null);
  const now = nowFn || (() => Date.now());
  if (!doFetch) return { ok: false, ms: null, status: "down", error: "fetch unavailable" };
  const start = now();
  const elapsed = () => Math.max(0, Math.round(now() - start));
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : PROBE_TIMEOUT_MS;

  // Race each fetch against a timer: probeTarget used to have no
  // AbortController, so a hung fetch hung "Check now" forever. The timer
  // aborts the request *and* rejects the race, so even a fetch that
  // ignores the abort signal still resolves as a timeout instead of
  // hanging. `timeoutMs` is injectable so tests can use a short timeout.
  async function fetchWithTimeout(fetchUrl, options) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer = null;
    const timeoutError = new Error(`probe timed out after ${timeout}ms`);
    timeoutError.name = "ProbeTimeoutError";
    try {
      return await Promise.race([
        doFetch(fetchUrl, { ...options, ...(controller ? { signal: controller.signal } : {}) }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller?.abort();
            reject(timeoutError);
          }, timeout);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  // First try a normal fetch: when the target allows CORS the browser can
  // read the real HTTP status, so a 500 is correctly reported as down.
  try {
    const response = await fetchWithTimeout(url, { cache: "no-store" });
    const verdict = classifyProbeResponse(response);
    return {
      ok: verdict.ok,
      ms: elapsed(),
      status: verdict.status,
      ...(verdict.error ? { error: verdict.error } : {}),
    };
  } catch (err) {
    // A timeout is a definitive non-answer: do not spend a second timeout
    // on the opaque retry.
    if (err && err.name === "ProbeTimeoutError") {
      return { ok: false, ms: elapsed(), status: "down", error: err.message };
    }
    // A rejected fetch may be a CORS block rather than a dead server, so
    // retry opaque: if *that* answers, the target is reachable (status
    // unknown); if it also rejects, the target is down.
    try {
      await fetchWithTimeout(url, { mode: "no-cors", cache: "no-store" });
      return { ok: false, ms: elapsed(), status: "reachable" };
    } catch (err2) {
      if (err2 && err2.name === "ProbeTimeoutError") {
        return { ok: false, ms: elapsed(), status: "down", error: err2.message };
      }
      return { ok: false, ms: elapsed(), status: "down", error: String(err2 && err2.message ? err2.message : err2) };
    }
  }
}

export function applyProbeResult(target, result, timestamp) {
  const t = timestamp ?? Date.now();
  const status = typeof result.status === "string" ? result.status : result.ok ? "up" : "down";
  const point = { t, ok: !!result.ok, ms: typeof result.ms === "number" ? result.ms : null, status };
  return {
    ...target,
    history: addHistoryPoint(target.history, point),
    lastStatus: status,
    lastChecked: t,
    lastMs: point.ms,
  };
}

// ---------- UI (browser only) ----------

if (typeof document !== "undefined") {
  const $ = (s) => document.querySelector(s);
  let targets = loadTargets();
  let demoMode = localStorage.getItem(DEMO_KEY) === "1";

  function loadTargets() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(targets));
    localStorage.setItem(DEMO_KEY, demoMode ? "1" : "0");
  }

  function seedDemo() {
    if (targets.length) return;
    const seeds = [
      ["Vempire HQ", "https://example.com"],
      ["Night API", "https://example.org"],
      ["Gotham Mirror", "https://example.net"],
    ];
    targets = seeds.map(([n, u]) => {
      let t = createTarget(n, u);
      for (let i = 0; i < 18; i++) t = applyProbeResult(t, simulateProbe(), Date.now() - (18 - i) * 60000);
      return t;
    });
    save();
  }

  async function checkOne(id) {
    const idx = targets.findIndex((t) => t.id === id);
    if (idx < 0) return;
    targets[idx] = { ...targets[idx], lastStatus: "unknown" };
    render();
    const result = demoMode ? simulateProbe() : await probeTarget(targets[idx].url);
    targets[idx] = applyProbeResult(targets[idx], result);
    save();
    render();
  }

  async function checkAll() {
    for (const t of [...targets]) await checkOne(t.id);
  }

  function fmtTime(ts) {
    return ts ? new Date(ts).toLocaleTimeString() : "never";
  }

  function render() {
    const s = summarize(targets);
    $("#stat-total").textContent = s.total;
    $("#stat-up").textContent = s.up;
    $("#stat-reachable").textContent = s.reachable;
    $("#stat-down").textContent = s.down;
    $("#stat-avg").textContent = s.avgResponseMs === null ? "—" : `${s.avgResponseMs} ms`;
    $("#demo-toggle").checked = demoMode;

    const grid = $("#grid");
    grid.innerHTML = "";
    if (!targets.length) {
      grid.innerHTML = `<p class="empty">No targets yet. Add a URL above — or flip Demo Mode to see the signal light up.</p>`;
      return;
    }
    for (const t of targets) {
      const uptime = computeUptime(t.history);
      const card = document.createElement("article");
      card.className = `card status-${t.lastStatus}`;
      card.innerHTML = `
        <div class="card-head">
          <span class="dot" aria-hidden="true"></span>
          <div><h3></h3><a target="_blank" rel="noopener noreferrer"></a></div>
          <span class="badge"></span>
        </div>
        <svg class="spark" viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true">
          <polyline points="${sparklinePoints(t.history)}" fill="none" stroke-width="2"></polyline>
        </svg>
        <dl>
          <div><dt>Response</dt><dd>${t.lastMs === null ? "—" : t.lastMs + " ms"}</dd></div>
          <div><dt>Uptime</dt><dd>${uptime === null ? "—" : uptime + "%"}</dd></div>
          <div><dt>Checked</dt><dd>${fmtTime(t.lastChecked)}</dd></div>
        </dl>
        <div class="card-actions">
          <button type="button" data-check="${t.id}">Check now</button>
          <button type="button" class="ghost" data-remove="${t.id}">Remove</button>
        </div>`;
      card.querySelector("h3").textContent = t.name;
      const a = card.querySelector("a");
      a.href = t.url;
      a.textContent = t.url;
      card.querySelector(".badge").textContent = t.lastStatus;
      grid.appendChild(card);
    }
    grid.querySelectorAll("[data-check]").forEach((b) => b.addEventListener("click", () => checkOne(b.dataset.check)));
    grid.querySelectorAll("[data-remove]").forEach((b) =>
      b.addEventListener("click", () => {
        targets = targets.filter((t) => t.id !== b.dataset.remove);
        save();
        render();
      })
    );
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (demoMode) seedDemo();
    render();
    $("#add-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("#name-input").value;
      const url = $("#url-input").value;
      const { valid, errors } = validateTargetInput(name, url);
      const msg = $("#form-msg");
      if (!valid) {
        msg.textContent = errors.join(" ");
        return;
      }
      msg.textContent = "";
      targets = [...targets, createTarget(name, url)];
      save();
      render();
      e.target.reset();
    });
    $("#check-all").addEventListener("click", checkAll);
    $("#demo-toggle").addEventListener("change", (e) => {
      demoMode = e.target.checked;
      if (demoMode) seedDemo();
      save();
      render();
    });
  });
}
