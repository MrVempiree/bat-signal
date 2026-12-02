![bat-signal banner](assets/banner.svg)

# bat-signal

A dark, Vempire-themed uptime/status dashboard for monitoring URLs from the browser.

## Features

- Add and remove monitored URLs (name + URL), persisted in `localStorage`.
- **Check now** per target and **Check all** for the whole board.
- Status cards with up / reachable / down / unknown state, last-checked time, response time in ms, uptime % from stored history, and an inline SVG history sparkline (history capped at 50 points per target).
- Summary header: total targets, confirmed-up count, reachable count, down count, and average response time.
- **Demo Mode** toggle that generates realistic simulated up/down/latency data, so the dashboard looks alive with no network calls.
- Vempire theme: black/crimson glass design with bat motifs — no build step, no dependencies.

## Usage

Open `index.html` in a browser (or serve the folder with any static file server, e.g. `python3 -m http.server`), add a target, and hit **Check now**. Flip **Demo Mode** on to explore with simulated data.

## How it works

Targets and their history are stored in `localStorage`. Live checks first try a normal `fetch`, so a target that allows CORS reports its real HTTP status. When the target blocks CORS, the check falls back to `fetch` with `mode: "no-cors"` and the result is labelled **reachable**, not up. Each probe attempt has a 10-second timeout (`PROBE_TIMEOUT_MS` in `app.js`): a hung target reports **down** instead of hanging "Check now" forever. A readable response with no HTTP status (status 0) is also **down** — nothing answered with a status to read.

**Probe verdicts — labelled honestly, never conflated:**

| Verdict | Meaning |
| --- | --- |
| **up** | Readable HTTP 2xx response — the target confirmed it is healthy. |
| **reachable** | Something answered, but the browser cannot read the status (opaque `no-cors` response). The server is up *as far as the network path proves* — its health is unknown. An HTTP 500 behind CORS looks like this, never like "up". |
| **down** | The fetch was rejected (network error / timeout), or the server answered with a readable non-2xx status such as HTTP 500. |

Uptime % counts confirmed-up vs confirmed-down checks only; reachable checks are excluded from the calculation, so they can neither inflate nor deflate it. A target with no decisive checks shows "—" instead of a percentage. For authoritative status monitoring, use a server-side prober. Demo Mode sidesteps the network entirely with simulated results.

The pure logic (`computeUptime`, `summarize`, `sparklinePoints`, `addHistoryPoint`, `probeTarget`, …) is exported from `app.js` and is fully testable in Node; the UI only runs when `document` exists. The fetch function is injectable, so tests mock it instead of touching the network.

## Tests

```bash
node --test
```

Tests cover uptime math (including that reachable checks are excluded), summary aggregation, sparkline point generation, history capping, URL validation, and the mocked fetch probe — including the three-way classification (readable 2xx → up, readable 500 → down, opaque → reachable, double rejection → down).

## License

MIT — see [LICENSE](LICENSE). Copyright © 2026 Lavish Gangwar.
