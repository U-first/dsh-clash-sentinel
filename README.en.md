<h1 align="center">dsh-clash-sentinel</h1>

<p align="center">
  <strong>Zero-dependency DeepSeek Harness plugin for Clash / Clash Verge / Mihomo proxy evaluation (P95 latency &amp; jitter, IPPure purity, AI anti-degradation) and hysteresis-guarded smart selection.</strong>
</p>

<p align="center">
  <a href="https://github.com/U-first/dsh-clash-sentinel/actions/workflows/ci.yml"><img src="https://github.com/U-first/dsh-clash-sentinel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/U-first/dsh-clash-sentinel/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-0F172A?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square" alt="Node >= 22">
  <img src="https://img.shields.io/badge/runtime%20deps-0-16A34A?style=flat-square" alt="Zero Runtime Dependencies">
  <img src="https://img.shields.io/badge/bundle-%3C80%20KB-2563EB?style=flat-square" alt="Bundle < 80 KB">
  <img src="https://img.shields.io/badge/DSH-Plugin%20v0.1-4B6FFF?style=flat-square" alt="DeepSeek Harness Plugin">
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#why-dsh-clash-sentinel">Comparison</a> ·
  <a href="#scoring-profiles">Profiles</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#4-stage-pipeline">Architecture</a> ·
  <a href="#dsh-integration">DSH Integration</a> ·
  <a href="#probe-isolation--security">Isolation &amp; Security</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

> **TL;DR**: Install in [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) with **zero External Controller configuration** — `dsh-clash-sentinel` auto-discovers local **Clash Verge Rev / Mihomo** named pipes or Unix domain sockets, evaluates every proxy node across **multi-round P95 latency & jitter**, **IPPure / IPInfo / Cloudflare geo-consensus purity**, and **Claude / OpenAI / Gemini / GitHub anti-degradation reachability**, and ranks candidates with full score breakdowns. Safe by default (`autoSwitch: false`); when enabled, switching is guarded by **EMA smoothing, hysteresis delta, cooldown, post-switch verification, and automatic rollback**.

---

## Why dsh-clash-sentinel

Standard Clash `URLTest` checks a single HTTP 204 latency sample, frequently routing traffic onto fast datacenter IPs that trigger Cloudflare challenges, regional AI blocks, or silent model degradation. `dsh-clash-sentinel` turns speed, IP cleanliness, and AI reachability into one transparent pipeline:

| Dimension | Standard Clash `URLTest` | `dsh-clash-sentinel` |
| --- | --- | --- |
| **Latency Quality** | Single instantaneous probe | **Concurrent full screening + multi-round Top-K retest** (P50 / P95 / jitter / loss rate) |
| **IP Risk & Purity** | Blind to IP reputation | **IPPure fraud score + Residential/ISP/DC + Native/Broadcast + 3-source geo-consensus** |
| **AI Anti-Degradation** | Blind to geo-blocks & challenges | Parallel live probes for **Claude / OpenAI / Gemini / GitHub** (detects region blocks, CF challenges, captive-portal hijacks, non-443 redirects) |
| **Zero-Config Discovery** | Manual `external-controller` & secret setup | Auto-discovers **Clash Verge Windows named pipes**, macOS/Linux **Unix sockets**, and `verge.yaml` mixed port, with HTTP fallback |
| **Switch Safety** | Flaps on minor latency noise | **Read-only by default**; optional **EMA + hysteresis + cooldown + post-switch verify & auto-rollback** |
| **Footprint** | External scripts or binaries | **0 third-party runtime dependencies**, Host & Client bundles both `< 80 KB`, true 1-click hot-plug teardown |

---

## Scoring Profiles

| Profile ID | Display Name | Weights (Purity / AI / Net) | AI-Restricted Cap | Best For |
| --- | --- | --- | --- | --- |
| `ai-guard` | **AI Anti-Degradation (Default)** | `35% / 35% / 30%` | **`45`** | Heavy Claude / OpenAI / Gemini / GitHub workflows avoiding blocks & low-reputation IPs |
| `balanced` | **Balanced** | `30% / 20% / 50%` | `60` | Everyday browsing + solid IP hygiene + AI accessibility |
| `low-latency` | **Low Latency** | `15% / 10% / 75%` | None | SSH, large downloads, package registries, and real-time latency-sensitive traffic |
| `custom` | **Custom Weights** | Interactive sliders (auto-normalize) | Custom | Fine-tuning your own proxy pool |

---

## Quick Start

Prerequisites: **Node.js >= 22**, **DeepSeek Harness (DSH)**, and a running **Clash Verge Rev / Mihomo** instance.

### 1. Install

#### Option A: DSH Desktop GUI (Recommended)
1. Open DeepSeek Harness → **Plugins → Add plugin**.
2. Enter `github:U-first/dsh-clash-sentinel`.
3. Click **Install** and **Enable**.

#### Option B: CLI (`dsh web` / custom profile)
```bash
dsh plugin --profile web add github:U-first/dsh-clash-sentinel
```

#### Option C: Local Development Build
```bash
git clone https://github.com/U-first/dsh-clash-sentinel.git
cd dsh-clash-sentinel
pnpm install
npm run check
npm run deploy:local
```

### 2. Run Your First Evaluation
Open **Settings → Clash Sentinel** (or click the sidebar footer **Proxy Sentinel** button):
1. Verify auto-detected Mihomo connection and choose your target `Selector` group (or leave empty to auto-select).
2. Pick a scoring profile (default: **AI Anti-Degradation**).
3. Keep safe recommendation-only mode or enable optional auto-switch / background health watch / automatic failover.
4. Click **Evaluate Now** to inspect full rankings, sub-scores, IP risk details, AI target statuses, and one-click switch/pin controls.

---

## 4-Stage Pipeline

```mermaid
flowchart LR
  S1["Stage 1 · Filter<br/>Strip non-leaf groups, built-ins,<br/>and traffic/expiry info nodes"]
  S2["Stage 2 · Concurrent Latency<br/>Full concurrent delay screen +<br/>Top-K multi-round P50/P95/jitter/loss"]
  S3["Stage 3 · Isolated Deep Probe<br/>Exit-IP self-check + LRU/Singleflight<br/>IPPure / IPInfo / CF + 4 AI targets"]
  S4["Stage 4 · Score & Guarded Switch<br/>Weighted score + EMA + hysteresis<br/>Post-switch verify & auto-rollback"]

  S1 --> S2 --> S3 --> S4
```

- **Bounded LRU + Singleflight Exit-IP Deduplication**: Relay nodes sharing an identical exit IP reuse risk and AI probe results within TTL, preventing redundant third-party API pressure and 429 throttling.
- **Anti-Flap Hysteresis**: Non-forced switches require strict positive improvement (`scoreDelta > 0 && scoreDelta >= hysteresisDelta`) past cooldown, eliminating equal-score tie-break flapping even when `hysteresisDelta = 0`.

---

## DSH Integration

- **Web GUI Slots**: Sidebar status/action capsule, 3-step onboarding settings card with embedded node rankings & audit logs, live SSE alert toasts, and custom `tool.call.toolview` cards.
- **Agent Tools**:
  - `clash_sentinel_status` — Inspect controller connection, active group/node, health status, and top ranked nodes.
  - `clash_sentinel_evaluate` — Run staged latency, IPPure risk, and AI reachability evaluation.
  - `clash_sentinel_switch` — Switch active Selector group with post-switch verification and automatic rollback.
- **Slash Command**:
  ```text
  /proxy-check
  /proxy-check status
  /proxy-check health
  /proxy-check --auto --profile=ai-guard --top=10
  /proxy-check --force --no-cache
  /proxy-check switch "<node-name>"
  ```

---

## Probe Isolation & Security

### Probe Isolation Modes (`isolationMode`)
- **`auto` (default)**: Uses your configured `probeGroup` if it is a dedicated `Selector` group distinct from `targetGroup`; otherwise falls back to `snapshot-rollback`.
- **`probe-group` (zero-disruption)**: Strictly requires a dedicated `Selector` group distinct from `targetGroup` (fails with `ISOLATION_UNAVAILABLE` if absent). Route probe domains (`cloudflare.com`, `ippure.com`, `ipinfo.io`, `ipify.org`, `claude.ai`, `chatgpt.com`, `gemini.google.com`, `api.github.com`) to `probeGroup` in your Clash rules. Before deep probing, Sentinel runs an automatic exit-IP self-check (1 baseline + up to 2 distinct candidates):
  - If the exit IP never changes across switches, it rolls back immediately, flags `isolationDegraded: true` (`ISOLATION_NOT_EFFECTIVE`), emits an `isolation-degraded` alert, and skips polluted deep probes.
  - If baseline exit-IP detection fails across all providers (`cfTrace` + `ipify`), it flags `isolationDegraded: true` (`ISOLATION_CHECK_SKIPPED`) and conservatively degrades to fast-screening only.
  - If no distinct alive candidate exists (e.g., `topK = 1` on the active node), it records `ISOLATION_CHECK_SKIPPED` with a warning alert.
- **`snapshot-rollback`**: Explicitly rotates `targetGroup` with guaranteed transactional restore (`DIRECT` intermediate fallback + 3x exponential backoff retries, alerting `restore-failed` on failure).

### Security & Hot-Plug Guarantees
- **SSRF Guards**: Loopback-only by default; permanently blocks unspecified (`0.0.0.0/8`), link-local/metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`), and multicast ranges even when remote LAN controllers are explicitly allowed.
- **Secret Redaction & Auth**: Automatically masks `Bearer`/`Basic` tokens, URL credentials, and sensitive query parameters (`token`, `api_key`, `secret`, `sig`, `sign`, `Signature`, etc.); all mutating HTTP routes enforce DSH `connection.browserAuth` session cookies.
- **Zero-Residue Hot-Plug**: `dispose()` aborts active runs, restores pending snapshots, closes SSE streams & Keep-Alive `http.Agent` pools, unrefs timers, and tears down all Client slots and `<style>` tags cleanly.

---

## FAQ

<details>
<summary><b>How long does a full run take, and why does Stage 3 probe candidates sequentially?</b></summary>

With `Top-K = 15` and `latencyRounds = 3`, a typical end-to-end run takes **~50–56s** (including 4–10s for the `probe-group` pre-flight exit-IP self-check). Stage 2 latency screening and per-node AI/risk probes execute concurrently; Stage 3 switches candidates sequentially because Mihomo binds `mixedPort` traffic to a single static listener/Selector and exposes no runtime API to spawn per-probe listeners without config reload disruption.

</details>

<details>
<summary><b>How does scoring behave when risk providers return 429 or fail?</b></summary>

When all risk providers fail during a deep probe, latency and AI sub-scores remain live while purity uses the conservative unverified baseline (`42` with a `-15` penalty) rather than the unprobed default (`30` with `-20`), ensuring unverified nodes cannot outrank verified clean nodes.

</details>

<details>
<summary><b>Architecture & Development Commands</b></summary>

Strict unidirectional dependency DAG enforced by automated tests (`test/engineering.test.ts`):
`shared → core → adapters → engine → host / client`

```bash
pnpm install
npm run check          # tsc --noEmit + minified zero-dep build + 80 KB budget gate + 43 Vitest tests
npm run deploy:local   # sync into local DSH profile
```

</details>

---

## Acknowledgements & License

Inspired by community Clash node auditing and smart selection tools including [tombcato/clash-ip-checker](https://github.com/tombcato/clash-ip-checker) and [Uddoo/mihomo-smart-selector](https://github.com/Uddoo/mihomo-smart-selector).

Licensed under the [MIT License](LICENSE).
