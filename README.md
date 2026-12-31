# AI Reset Radar (`ai-reset-alert`)

A standalone, cross-platform, zero-runtime-dependency Antigravity plugin that tracks public global quota reset announcements for **Codex** and **Antigravity (AGY)**.

追踪 **Codex** 与 **Antigravity (AGY)** 官方公开全局配额重置公告，提供零 Token 消耗的对话前新动态提示与 CRT 荧光终端风格的侧边栏雷达面板。零运行时依赖，开箱即用。

## Features / 功能特点

- **6 public unauthenticated sources / 6 个公开无鉴权数据源**
  - Codex: `codexreset.fyi`, `aireset.dev/api/v1/codex.xml`, `codex-reset.com/feed.xml`
  - Antigravity (AGY): `antigravity-resets.com`, `antigravityreset.online`, `aireset.dev/api/v1/antigravity.xml`
- **CRT Phosphor Radar MCP App (`ui://ai-reset-alert/radar.html`)**: Side-pane & global launcher displaying latest resets, UTC (English default) or Beijing time (UTC+8, Chinese), source health, **`EN | 中文` language switcher**, light/CRT theme toggle, one-click sync, and timeline history with reset gap calculation.
- **Bilingual (English default, switchable to Chinese)**: Defaults to English across the panel UI, MCP tool summaries, and `PreInvocation` hook callouts. Toggle anytime via the panel's `EN | 中文` switch, the `set_radar_language` MCP tool, or `AI_RESET_ALERT_LANG=en|zh`.
- **Zero-Token PreInvocation Hook**: Silently seeds a baseline on cold start, surfaces only unseen reset updates via `user_markdown` (`systemMessage: ""`), and refreshes stale snapshots in the background (throttled detached process).
- **Zero Runtime Dependencies**: Pure Node.js standard library (`node:http`, `node:https`, `node:net`, `node:tls`, `node:fs`, `node:path`) with built-in HTTP/HTTPS proxy `CONNECT` tunneling (`http_proxy` / `https_proxy` / `no_proxy`). Works on Linux, macOS, and Windows with Node.js >= 18.
- **Cross-Feed Canonical Deduplication**: Prefers X status IDs, normalizes cross-feed prefixes (`aireset:codex:...`, `tag:codex-reset.com,2026:reset/...`), and never downgrades or falsely upgrades state rank (`codex-reset.com` stays `announced` rank 1).

## Install / 安装方式

Require **Node.js 18+** available on `PATH`.

```bash
agy plugin install https://github.com/andrewlihhh/ai-reset-alert-plugin
```

Or validate locally before installing:

```bash
agy plugin validate --strict .
```

## Components / 插件组件

| Component | Path | Purpose |
| :--- | :--- | :--- |
| Manifest | `plugin.json` | Antigravity plugin metadata & suggested prompts |
| MCP Server | `scripts/radar-mcp.mjs` | Stdio MCP server serving `open_reset_radar`, `get_reset_radar`, `refresh_reset_radar`, `ack_reset_radar`, `set_radar_language` and `ui://ai-reset-alert/radar.html` |
| Lifecycle Hook | `scripts/reset-hook.mjs` | `PreInvocation` zero-token reminder hook with detached stale refresh |
| Refresh CLI | `scripts/radar-refresh.mjs` | Standalone one-shot snapshot refresher (`--data-dir=...`) |
| Skill | `skills/reset-radar/SKILL.md` | Guidance for inspecting and summarizing quota resets |
| Panel UI | `ui/app.html` | Pre-built single-file MCP App bundle (no runtime install needed) |

## Configuration / 可选环境变量

No configuration or API keys are required. All state is stored atomically inside `${PLUGIN_DATA}` (`radar-state.json`, `radar-prefs.json`, `hook-seen.json`, `refresh.stamp`).

- `AI_RESET_ALERT_LANG`: Optional default display language (`en` or `zh`, defaults to `en` when no preference is saved in `radar-prefs.json`).
- `HTTPS_PROXY` / `https_proxy` / `HTTP_PROXY` / `http_proxy`: Optional HTTP proxy for outbound feed fetches (respects `NO_PROXY` / `no_proxy`; intentionally ignores `ALL_PROXY`).
- `AI_RESET_ALERT_SNAPSHOT`: Optional path to an external JSON snapshot file if you prefer feeding the plugin from a separate background daemon.

## Limitations & Disclaimer / 限制与声明

- **Local stdio MCP**: Works in Antigravity App and CLI on Linux, macOS, and Windows. Remote Agents cloud sessions do not carry over local `stdio` MCP servers.
- **Unofficial community plugin**: Public global reset announcements do **not** represent or guarantee your individual account quota reset time.

## Data Sources & Credits / 数据来源与致谢

- [antigravityreset.online](https://antigravityreset.online/) — licensed under **CC BY 4.0**
- [codexreset.fyi](https://codexreset.fyi/)
- [codex-reset.com](https://codex-reset.com/) (also inspired the CRT phosphor terminal visual style)
- [antigravity-resets.com](https://antigravity-resets.com/)
- [aireset.dev](https://aireset.dev/)

## License

[MIT](./LICENSE) © 2026 andrewlihhh
