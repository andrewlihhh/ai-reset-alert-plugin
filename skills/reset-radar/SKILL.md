---
name: reset-radar
description: Check, refresh, and summarize public global quota reset announcements for Codex and Antigravity (AGY) using the AI Reset Radar MCP tools.
---

# AI Reset Radar

Use this skill when the user asks about recent or upcoming public **Codex** or **Antigravity (AGY)** quota resets, wants to open the reset radar panel, or asks to refresh the public announcement feeds.

## Available MCP Tools

- `open_reset_radar`: Opens the interactive CRT-styled **AI Reset Radar** panel (`ui://ai-reset-alert/radar.html`) and returns a concise summary plus structured snapshot.
- `refresh_reset_radar`: Immediately fetches all 6 public unauthenticated sources (3 Codex + 3 AGY), merges updates atomically into `${PLUGIN_DATA}/radar-state.json`, and returns the updated summary and snapshot.
- `set_radar_language`: Switches the persisted display language between English (`en`, default) and Chinese (`zh`).

## Guidelines

1. Prefer `open_reset_radar` when the user wants to inspect the panel, latest timestamps, or timeline visually.
2. Call `refresh_reset_radar` when the user asks for a live check or reports stale data.
3. Call `set_radar_language` if the user asks to change the plugin's default language between English (`en`) and Chinese (`zh`).
4. Match the user's preferred language (`en` uses UTC timestamps by default; `zh` uses Beijing time UTC+8), and remind the user clearly when citing public announcements that they reflect **global public resets** rather than individual account billing/quota cycles.
5. Keep source attribution concise when asked about provenance (`antigravityreset.online` is CC BY 4.0; other sources: `codexreset.fyi`, `codex-reset.com`, `antigravity-resets.com`, `aireset.dev`).
