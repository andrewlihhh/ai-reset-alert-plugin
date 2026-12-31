#!/usr/bin/env node
/** Pure Node stdlib stdio NDJSON MCP server for AI Reset Radar (Codex + Antigravity). */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, summaryText } from './lib/format.mjs';
import {
  externalSnapshotPath,
  isStale,
  loadSnapshot,
  readSeen,
  refreshAndSave,
  writeSeen,
} from './lib/state.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..');
const APP_URI = 'ui://ai-reset-alert/radar.html';
const APP_HTML_PATH = path.join(PLUGIN_ROOT, 'ui', 'app.html');
const RESOURCE_STALE_TTL_MS = 15 * 60_000;

function parseDataDir(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length);
      if (value) return value;
    }
  }
  return process.env.PLUGIN_DATA || path.join(PLUGIN_ROOT, 'data');
}

const DATA_DIR = parseDataDir(process.argv.slice(2));

function toolDefs() {
  return [
    {
      name: 'open_reset_radar',
      title: 'AI 重置雷达',
      description: '打开 Codex 与 Antigravity (AGY) 官方配额重置雷达面板，查看最新重置时间、状态与历史时间轴。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: {
        ui: { resourceUri: APP_URI, visibility: ['model', 'app'] },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'AI 重置雷达' },
            { type: 'global', title: 'AI 重置雷达' },
          ],
        },
      },
    },
    {
      name: 'get_reset_radar',
      title: '读取 AI 重置雷达快照',
      description: '返回当前 Codex 与 Antigravity (AGY) 重置雷达 JSON 快照（供面板调用）。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: { ui: { visibility: ['app'] } },
    },
    {
      name: 'refresh_reset_radar',
      title: '刷新 AI 重置源',
      description: '立即轮询 Codex 与 Antigravity (AGY) 全部 6 个公开源并更新重置雷达快照。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: { ui: { visibility: ['app', 'model'] } },
    },
    {
      name: 'ack_reset_radar',
      title: '标记重置提醒已读',
      description: '将当前最新的 Codex 与 AGY 重置事件标记为已读。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: { ui: { visibility: ['app'] } },
    },
  ];
}

function injectSnapshotHtml(htmlText, snapshot) {
  const safeJson = JSON.stringify(snapshot).replace(/<\//g, '<\\/');
  const bootstrap = `<script>window.__INITIAL_RADAR_SNAPSHOT__ = ${safeJson};</script>\n`;
  const scriptIdx = htmlText.indexOf('<script>');
  if (scriptIdx !== -1) {
    return `${htmlText.slice(0, scriptIdx)}${bootstrap}${htmlText.slice(scriptIdx)}`;
  }
  const bodyIdx = htmlText.indexOf('</body>');
  if (bodyIdx !== -1) {
    return `${htmlText.slice(0, bodyIdx)}${bootstrap}${htmlText.slice(bodyIdx)}`;
  }
  return `${htmlText}${bootstrap}`;
}

async function ensureFreshSnapshot() {
  let snap = loadSnapshot(DATA_DIR);
  if (!externalSnapshotPath() && (!snap.available || isStale(snap, RESOURCE_STALE_TTL_MS))) {
    try {
      const res = await refreshAndSave(DATA_DIR, { timeoutMs: 10_000 });
      snap = res.snapshot;
    } catch {
      /* Open UI gracefully with whatever snapshot exists. */
    }
  }
  return snap;
}

async function handleRequest(msg) {
  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const protocolVersion = params.protocolVersion || '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'ai-reset-alert-radar', version: '1.0.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: toolDefs() } };
  }

  if (method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: APP_URI,
            name: 'AI 重置雷达面板',
            description: 'CRT 荧光终端风格的 Codex & Antigravity 配额重置追踪面板',
            mimeType: 'text/html;profile=mcp-app',
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      },
    };
  }

  if (method === 'resources/read') {
    if (params.uri !== APP_URI) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: `Resource not found: ${params.uri}` },
      };
    }
    const htmlPath = process.env.AI_RESET_APP_HTML || APP_HTML_PATH;
    const rawHtml = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, 'utf8')
      : '<!doctype html><html><body>UI missing</body></html>';
    const snap = await ensureFreshSnapshot();
    const htmlText = injectSnapshotHtml(rawHtml, snap);
    return {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [
          {
            uri: APP_URI,
            mimeType: 'text/html;profile=mcp-app',
            text: htmlText,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = params.name;
    if (toolName === 'open_reset_radar') {
      const snap = loadSnapshot(DATA_DIR);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: summaryText(snap) }],
          structuredContent: snap,
        },
      };
    }
    if (toolName === 'get_reset_radar') {
      const snap = loadSnapshot(DATA_DIR);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(snap) }],
          structuredContent: snap,
        },
      };
    }
    if (toolName === 'refresh_reset_radar') {
      const res = await refreshAndSave(DATA_DIR, { timeoutMs: 12_000 });
      const snap = {
        ...res.snapshot,
        refresh_ok: res.ok && res.failedSources.length === 0,
      };
      if (res.failedSources.length > 0) {
        snap.refresh_note = res.failedSources.join('; ').slice(0, 400);
      }
      let text = summaryText(snap);
      if (!res.ok) {
        text = `全部数据源刷新失败（${snap.refresh_note || 'network error'}），以下为当前快照：\n${text}`;
      } else if (res.failedSources.length > 0) {
        text = `部分数据源刷新失败（${res.succeededCount}/${res.totalCount} 成功），以下为最新快照：\n${text}`;
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
          structuredContent: snap,
        },
      };
    }
    if (toolName === 'ack_reset_radar') {
      const snap = loadSnapshot(DATA_DIR);
      const seen = readSeen(DATA_DIR) || new Set();
      for (const platform of PLATFORMS) {
        const ev = snap.latest?.[platform];
        if (ev && typeof ev.key === 'string' && ev.key) seen.add(ev.key);
      }
      writeSeen(DATA_DIR, seen);
      snap.unseen_keys = [];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(snap) }],
          structuredContent: snap,
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: `Unknown tool: ${toolName}` },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain.then(async () => {
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    try {
      const resp = await handleRequest(msg);
      if (resp) process.stdout.write(`${JSON.stringify(resp)}\n`);
    } catch (err) {
      if (msg.id !== undefined && msg.id !== null) {
        process.stdout.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        })}\n`);
      }
    }
  });
});
