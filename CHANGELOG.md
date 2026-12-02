# Changelog

All notable changes to `dsh-clash-sentinel` will be documented in this file.

## [0.1.0] - 2026-12-02

### Added
- **Zero-dependency architecture**: Host (`lib/index.js`) and Web GUI Client (`lib/client.js`) build cleanly with `0` third-party runtime dependencies, enforced by build-time invariants and `<= 80 KB` minified bundle budgets.
- **Zero-config Clash / Clash Verge / Mihomo discovery**: Auto-discovers Windows named pipes (`\\.\pipe\verge-mihomo-*`), macOS/Linux Unix domain sockets (including `$XDG_CONFIG_HOME/mihomo` and `~/.config/mihomo`), `verge.yaml` mixed port, and HTTP/HTTPS External Controllers.
- **4-Stage Evaluation Pipeline**:
  - Smart leaf-node filter stripping non-leaf groups, built-ins, and traffic/expiry info nodes while preserving pinned nodes.
  - Concurrent Mihomo delay screening + Top-K multi-round P50/P95/jitter/loss retesting before changing active selection.
  - Isolated deep probing (`probe-group` with automatic pre-flight exit-IP self-check + `ISOLATION_NOT_EFFECTIVE`/`ISOLATION_CHECK_SKIPPED` degradation, or transactional `snapshot-rollback` with `DIRECT` intermediate fallback and exponential backoff restore retries).
  - Bounded LRU + Singleflight exit-IP deduplication across IPPure, IPInfo, and Cloudflare Trace geo-consensus + parallel AI anti-degradation probes (Claude, OpenAI, Gemini, GitHub) with captive-portal/hijack and non-443 redirect rejection.
- **Scoring, Hysteresis & Safe Switching**:
  - Four profiles (`ai-guard`, `balanced`, `low-latency`, `custom`), EMA history smoothing, anti-flap hysteresis delta (`scoreDelta > 0`) & cooldown, explicit `forceSwitch`, hard-failure failover bypass, and post-switch verification with automatic rollback.
  - Default-safe mode (`autoSwitch: false`): recommends optimal nodes without mutating active routing unless explicitly enabled.
- **Deep DSH Integration**:
  - Web GUI slots: sidebar status/quick-action button, 3-step guided settings wizard with embedded node ranking & audit log table, live SSE toast alerts, and custom `tool.call.toolview` cards.
  - Three Agent tools (`clash_sentinel_status`, `clash_sentinel_evaluate`, `clash_sentinel_switch`) and `/proxy-check` slash command.
  - True hot-plug lifecycle teardown (scoped Cordis injection, SSE stream & Keep-Alive agent cleanup, slot & `<style>` removal on `dispose()`).
- **Security & Test Suite**:
  - Loopback-first SSRF URL guards (blocking link-local, metadata, multicast, unspecified ranges), secret redaction (`Bearer`, `Basic`, URL credentials, sensitive query keys), and DSH `browserAuth` Cookie protection on all mutating routes.
  - 43 automated unit, architecture, security, and mock-harness integration tests across 4 test suites.
