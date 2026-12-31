#!/usr/bin/env node
/** PreInvocation lifecycle hook: zero-token user_markdown alerts for unseen Codex/AGY resets. */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, PLATFORM_NAMES } from './lib/format.mjs';
import {
  externalSnapshotPath,
  isStale,
  loadSnapshot,
  readSeen,
  shouldTriggerRefresh,
  writeSeen,
} from './lib/state.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..');
const REFRESH_SCRIPT = path.join(SCRIPT_DIR, 'radar-refresh.mjs');
const STALE_TTL_MS = 30 * 60_000;
const REFRESH_THROTTLE_MS = 60_000;

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function resolveDataDir() {
  return process.env.PLUGIN_DATA || path.join(PLUGIN_ROOT, 'data');
}

function spawnDetachedRefresh(dataDir) {
  try {
    const child = spawn(
      process.execPath,
      [REFRESH_SCRIPT, `--data-dir=${dataDir}`],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.unref();
  } catch {
    /* Fail-open: never block user prompts. */
  }
}

function formatMarkdown(events, lang = 'en') {
  if (lang === 'zh') {
    const lines = ['> [!TIP]', '> **⚡ AI 配额重置新动态**'];
    for (const ev of events) {
      const label = PLATFORM_NAMES[ev.platform] || ev.platform || 'AI';
      const status = ev.status_label_zh || ev.status_label || ev.state || '更新';
      const timeLabel = ev.time_label_zh || ev.time_label || ev.published_bj || '时间未知';
      const detail = String(ev.detail_zh || '').trim();
      const links = [];
      if (ev.cn_url) links.push(`[公告页](${ev.cn_url})`);
      if (ev.proof_url) links.push(`[X 原文](${ev.proof_url})`);
      let entry = `> - **${label}** · \`${status}\` · ${timeLabel}`;
      if (detail) entry += `\n>   ${detail}`;
      if (links.length) entry += ` — ${links.join(' · ')}`;
      lines.push(entry);
    }
    return lines.join('\n');
  }

  const lines = ['> [!TIP]', '> **⚡ New AI Quota Reset Update**'];
  for (const ev of events) {
    const label = PLATFORM_NAMES[ev.platform] || ev.platform || 'AI';
    const status = ev.status_label_en || ev.state || 'Update';
    const timeLabel = ev.time_label_en || ev.published_utc || 'Time unknown';
    const detail = String(ev.detail_en || ev.quote_text || ev.title || ev.detail_zh || '').trim();
    const links = [];
    if (ev.cn_url) links.push(`[Announcement](${ev.cn_url})`);
    if (ev.proof_url) links.push(`[X Post](${ev.proof_url})`);
    let entry = `> - **${label}** · \`${status}\` · ${timeLabel}`;
    if (detail) entry += `\n>   ${detail}`;
    if (links.length) entry += ` — ${links.join(' · ')}`;
    lines.push(entry);
  }
  return lines.join('\n');
}

function latestEvents(snapshot) {
  const out = [];
  for (const platform of PLATFORMS) {
    const ev = snapshot.latest?.[platform];
    if (ev && typeof ev.key === 'string' && ev.key) out.push(ev);
  }
  return out;
}

function main() {
  try {
    const rawIn = readStdin();
    const payload = rawIn.trim() ? JSON.parse(rawIn) : {};
    if (!payload || typeof payload !== 'object' || (payload.invocationNum ?? 0) !== 0) {
      process.stdout.write('{}\n');
      return;
    }

    const dataDir = resolveDataDir();
    const snapshot = loadSnapshot(dataDir);

    if (!externalSnapshotPath() && isStale(snapshot, STALE_TTL_MS) && shouldTriggerRefresh(dataDir, REFRESH_THROTTLE_MS)) {
      spawnDetachedRefresh(dataDir);
    }

    const latest = latestEvents(snapshot);
    if (!latest.length) {
      process.stdout.write('{}\n');
      return;
    }

    const seen = readSeen(dataDir);
    if (seen === null) {
      // Cold-start guard: silently record baseline so the first prompt is never spammed.
      writeSeen(dataDir, latest.map(ev => ev.key));
      process.stdout.write('{}\n');
      return;
    }

    const unseen = latest.filter(ev => !seen.has(ev.key));
    if (!unseen.length) {
      process.stdout.write('{}\n');
      return;
    }

    for (const ev of unseen) seen.add(ev.key);
    writeSeen(dataDir, seen);
    const result = {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown: formatMarkdown(unseen, snapshot.lang),
            },
          },
        },
      ],
    };
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    process.stdout.write('{}\n');
  }
}

main();
