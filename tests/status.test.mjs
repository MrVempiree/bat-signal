import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidUrl,
  validateTargetInput,
  computeUptime,
  summarize,
  sparklinePoints,
  addHistoryPoint,
  probeTarget,
  classifyProbeResponse,
  simulateProbe,
  applyProbeResult,
  createTarget,
  HISTORY_CAP,
} from "../app.js";

test("isValidUrl accepts http/https and rejects junk", () => {
  assert.equal(isValidUrl("https://example.com"), true);
  assert.equal(isValidUrl("http://example.com/path"), true);
  assert.equal(isValidUrl("ftp://example.com"), false);
  assert.equal(isValidUrl("example.com"), false);
  assert.equal(isValidUrl(""), false);
  assert.equal(isValidUrl(null), false);
});

test("validateTargetInput requires name and valid URL", () => {
  assert.equal(validateTargetInput("HQ", "https://example.com").valid, true);
  assert.equal(validateTargetInput("", "https://example.com").valid, false);
  assert.equal(validateTargetInput("HQ", "nope").valid, false);
});

test("computeUptime calculates percentage and handles empty history", () => {
  assert.equal(computeUptime([]), null);
  assert.equal(computeUptime([{ ok: true }, { ok: true }, { ok: false }, { ok: true }]), 75);
  assert.equal(computeUptime([{ ok: false }, { ok: false }]), 0);
  assert.equal(computeUptime([{ ok: true }]), 100);
});

test("computeUptime ignores reachable checks (status unknown)", () => {
  // One confirmed up, one reachable: uptime is 100% of the *decisive* checks.
  assert.equal(computeUptime([{ ok: true, status: "up" }, { ok: false, status: "reachable" }]), 100);
  // Reachable only: no decisive evidence, so no percentage at all.
  assert.equal(computeUptime([{ ok: false, status: "reachable" }]), null);
  assert.equal(
    computeUptime([{ ok: true, status: "up" }, { ok: false, status: "down" }, { ok: false, status: "reachable" }]),
    50,
  );
});

test("summarize aggregates counts and average response", () => {
  const s = summarize([
    { lastStatus: "up", lastMs: 100 },
    { lastStatus: "up", lastMs: 300 },
    { lastStatus: "reachable", lastMs: 200 },
    { lastStatus: "down", lastMs: 900 },
    { lastStatus: "unknown", lastMs: null },
  ]);
  assert.deepEqual(s, { total: 5, up: 2, reachable: 1, down: 1, unknown: 1, avgResponseMs: 375 });
  assert.deepEqual(summarize([]), { total: 0, up: 0, reachable: 0, down: 0, unknown: 0, avgResponseMs: null });
});

test("sparklinePoints generates polyline points within bounds", () => {
  assert.equal(sparklinePoints([]), "");
  const pts = sparklinePoints([{ ok: true, ms: 100 }, { ok: true, ms: 200 }, { ok: false, ms: 900 }], 120, 32);
  const pairs = pts.split(" ");
  assert.equal(pairs.length, 3);
  assert.ok(pairs[0].startsWith("0,"));
  assert.ok(pairs[2].startsWith("120,"));
  for (const p of pairs) {
    const [x, y] = p.split(",").map(Number);
    assert.ok(x >= 0 && x <= 120 && y >= 0 && y <= 32);
  }
  assert.equal(sparklinePoints([{ ok: true, ms: 50 }], 120, 32).split(" ").length, 2);
});

test("sparklinePoints plots legacy status 'up' points high, not low", () => {
  // Regression: plotsHigh only checked p.ok, so history points stored
  // with status "up" (and no ok flag) plotted at the bottom, as if down.
  const pts = sparklinePoints(
    [{ status: "up", ms: 100 }, { status: "up", ms: 200 }],
    120, 32,
  );
  const pairs = pts.split(" ").map((p) => p.split(",").map(Number));
  assert.equal(pairs.length, 2);
  // Latency heights: y = 2 + 28 - (ms/200)*28 → 16 and 2. The old code
  // plotted both at the bottom (y = 30).
  assert.equal(pairs[0][1], 16);
  assert.equal(pairs[1][1], 2);
  // Legacy "down" still plots low, and ok-only points still plot high.
  const down = sparklinePoints([{ status: "down", ms: 100 }], 120, 32);
  assert.equal(down.split(" ")[0].split(",")[1], "30");
  const okOnly = sparklinePoints([{ ok: true, ms: 100 }], 120, 32);
  assert.ok(Number(okOnly.split(" ")[0].split(",")[1]) < 30);
});
test("addHistoryPoint caps history at the limit", () => {
  let h = [];
  for (let i = 0; i < 60; i++) h = addHistoryPoint(h, { t: i, ok: true, ms: i });
  assert.equal(h.length, HISTORY_CAP);
  assert.equal(h[0].t, 10);
  assert.equal(h.at(-1).t, 59);
  assert.equal(addHistoryPoint([1, 2], 3, 2).join(","), "2,3");
});

test("classifyProbeResponse distinguishes up, reachable and down", () => {
  assert.deepEqual(classifyProbeResponse({ type: "basic", status: 200, ok: true }), { status: "up", ok: true, error: null });
  assert.deepEqual(classifyProbeResponse({ type: "basic", status: 204, ok: true }), { status: "up", ok: true, error: null });
  // A readable HTTP 500 is down — this is the case the old probe got wrong.
  assert.deepEqual(classifyProbeResponse({ type: "basic", status: 500, ok: false }), { status: "down", ok: false, error: "HTTP 500" });
  assert.deepEqual(classifyProbeResponse({ type: "basic", status: 404, ok: false }), { status: "down", ok: false, error: "HTTP 404" });
  // Opaque: reachable, explicitly not up.
  assert.deepEqual(classifyProbeResponse({ type: "opaque" }), { status: "reachable", ok: false, error: null });
  // Opaque with status 0 stays reachable (nothing readable to grade).
  assert.deepEqual(classifyProbeResponse({ type: "opaque", status: 0 }), { status: "reachable", ok: false, error: null });
  // Non-opaque status 0 carries no HTTP status: down, not "reachable".
  assert.deepEqual(classifyProbeResponse({ type: "basic", status: 0 }), { status: "down", ok: false, error: "no HTTP status" });
  assert.deepEqual(classifyProbeResponse({ type: "basic" }), { status: "down", ok: false, error: "no HTTP status" });
  assert.deepEqual(classifyProbeResponse(null), { status: "down", ok: false, error: "no response" });
});

test("probeTarget counts a readable 2xx as up (mocked fetch)", async () => {
  let calls = 0;
  const fetchFn = async (url, opts) => { calls++; assert.equal(opts.mode, undefined); return { type: "basic", status: 200, ok: true }; };
  let t = 1000;
  const r = await probeTarget("https://example.com", { fetchFn, nowFn: () => (t += 120) });
  assert.equal(calls, 1);
  assert.equal(r.ok, true);
  assert.equal(r.status, "up");
  assert.equal(r.ms, 120);
});

test("probeTarget counts a readable HTTP 500 as down, not up", async () => {
  const fetchFn = async () => ({ type: "basic", status: 500, ok: false });
  const r = await probeTarget("https://example.com", { fetchFn, nowFn: () => 0 });
  assert.equal(r.ok, false);
  assert.equal(r.status, "down");
  assert.equal(r.error, "HTTP 500");
});

test("probeTarget reports reachable when CORS blocks the first fetch but no-cors answers", async () => {
  const seen = [];
  const fetchFn = async (url, opts) => {
    seen.push(opts.mode);
    if (opts.mode === "no-cors") return { type: "opaque" };
    throw new TypeError("Failed to fetch");
  };
  const r = await probeTarget("https://example.com", { fetchFn, nowFn: () => 0 });
  assert.deepEqual(seen, [undefined, "no-cors"]);
  assert.equal(r.ok, false);
  assert.equal(r.status, "reachable");
});

test("probeTarget reports down when fetch rejects", async () => {
  const r = await probeTarget("https://example.com", { fetchFn: async () => { throw new Error("boom"); }, nowFn: () => 0 });
  assert.equal(r.ok, false);
  assert.equal(r.status, "down");
});

test("probeTarget times out instead of hanging forever on a hung fetch", async () => {
  // Regression: probeTarget had no AbortController, so a hung fetch hung
  // "Check now" forever. The fetch below never resolves and ignores the
  // abort signal — the timeout race must still resolve it as down.
  let seenSignal = null;
  const fetchFn = (_url, opts) => {
    seenSignal = opts.signal;
    return new Promise(() => {}); // never resolves
  };
  const started = Date.now();
  const r = await probeTarget("https://example.com", { fetchFn, nowFn: () => 0, timeoutMs: 50 });
  const tookMs = Date.now() - started;
  assert.equal(r.ok, false);
  assert.equal(r.status, "down");
  assert.match(r.error, /timed out after 50ms/);
  assert.ok(tookMs < 5000, `probe took ${tookMs}ms — timeout did not fire`);
  assert.ok(seenSignal instanceof AbortSignal, "fetch receives an abort signal");
  assert.equal(seenSignal.aborted, true, "the hung request is aborted on timeout");
});

test("probeTarget passes the abort signal through on a normal fetch", async () => {
  let seenSignal = null;
  const fetchFn = async (_url, opts) => {
    seenSignal = opts.signal;
    return { type: "basic", status: 200, ok: true };
  };
  const r = await probeTarget("https://example.com", { fetchFn, nowFn: () => 0, timeoutMs: 5000 });
  assert.equal(r.status, "up");
  assert.ok(seenSignal instanceof AbortSignal);
  assert.equal(seenSignal.aborted, false, "a fast fetch is not aborted");
});

test("simulateProbe is deterministic with injected random", () => {
  assert.equal(simulateProbe(() => 0.9).ok, true);
  assert.equal(simulateProbe(() => 0.1).ok, false);
});

test("applyProbeResult updates target status and history", () => {
  const t0 = createTarget("HQ", "https://example.com", "fixed-id");
  const t1 = applyProbeResult(t0, { ok: true, ms: 42, status: "up" }, 1234);
  assert.equal(t1.lastStatus, "up");
  assert.equal(t1.lastMs, 42);
  assert.equal(t1.lastChecked, 1234);
  assert.equal(t1.history.length, 1);
  assert.equal(t1.history[0].status, "up");
  assert.equal(t0.history.length, 0); // original untouched

  // A reachable result is stored as reachable, never as up.
  const t2 = applyProbeResult(t1, { ok: false, ms: 90, status: "reachable" }, 2000);
  assert.equal(t2.lastStatus, "reachable");
  assert.equal(t2.history[1].status, "reachable");
  assert.equal(computeUptime(t2.history), 100); // reachable excluded from uptime
});
