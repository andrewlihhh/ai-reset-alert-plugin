/** Cross-platform atomic JSON state persistence inside ${PLUGIN_DATA} (pure Node stdlib). */

import fs from 'node:fs';
import path from 'node:path';
import {
  PLATFORMS,
  STATE_RANK,
  asDate,
  mergeEvents,
  mergePair,
  serializeEvent,
} from './format.mjs';
import { fetchAll } from './sources.mjs';

const MAX_STORED_EVENTS = 50;
const MAX_DISPLAY_EVENTS = 30;
const MAX_SEEN_KEYS = 200;

export function stateFilePath(dataDir) {
  return path.join(dataDir, 'radar-state.json');
}

export function seenFilePath(dataDir) {
  return path.join(dataDir, 'hook-seen.json');
}

export function stampFilePath(dataDir) {
  return path.join(dataDir, 'refresh.stamp');
}

export function prefsFilePath(dataDir) {
  return path.join(dataDir, 'radar-prefs.json');
}

export function normalizeLang(value) {
  return String(value || '').trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  const content = `${JSON.stringify(data, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function readSeen(dataDir) {
  const data = readJsonSafe(seenFilePath(dataDir));
  if (!data || typeof data !== 'object' || !Array.isArray(data.seen_keys)) return null;
  return new Set(data.seen_keys.filter(k => typeof k === 'string' && k));
}

export function writeSeen(dataDir, keys) {
  const sorted = [...new Set([...keys].filter(k => typeof k === 'string' && k))].sort().slice(-MAX_SEEN_KEYS);
  writeJsonAtomic(seenFilePath(dataDir), { seen_keys: sorted });
}

export function readLang(dataDir, env = process.env) {
  const prefs = readJsonSafe(prefsFilePath(dataDir));
  if (prefs && typeof prefs === 'object' && typeof prefs.lang === 'string') {
    const normalized = prefs.lang.trim().toLowerCase();
    if (normalized === 'en' || normalized === 'zh') return normalized;
  }
  if (env?.AI_RESET_ALERT_LANG && String(env.AI_RESET_ALERT_LANG).trim()) {
    return normalizeLang(env.AI_RESET_ALERT_LANG);
  }
  return 'en';
}

export function writeLang(dataDir, lang) {
  const normalized = normalizeLang(lang);
  writeJsonAtomic(prefsFilePath(dataDir), { lang: normalized });
  return normalized;
}

function emptySnapshot(lang = 'en') {
  return {
    ok: true,
    available: false,
    lang,
    generated_at: null,
    latest: { codex: null, antigravity: null },
    events: [],
    health: {},
    unseen_keys: [],
  };
}

function computeUnseenKeys(latest, dataDir) {
  const seen = readSeen(dataDir);
  if (!seen) return [];
  const unseen = [];
  for (const platform of PLATFORMS) {
    const ev = latest?.[platform];
    if (ev && typeof ev.key === 'string' && ev.key && !seen.has(ev.key)) {
      unseen.push(ev.key);
    }
  }
  return unseen;
}

export function externalSnapshotPath(env = process.env) {
  const raw = env.AI_RESET_ALERT_SNAPSHOT;
  return raw && raw.trim() ? raw.trim() : '';
}

export function loadSnapshot(dataDir, options = {}) {
  const env = options.env || process.env;
  const lang = readLang(dataDir, env);
  const overridePath = externalSnapshotPath(env);
  const targetPath = overridePath || stateFilePath(dataDir);
  const raw = readJsonSafe(targetPath);
  if (!raw || typeof raw !== 'object') {
    return emptySnapshot(lang);
  }
  const latest = raw.latest && typeof raw.latest === 'object'
    ? { codex: raw.latest.codex || null, antigravity: raw.latest.antigravity || null }
    : { codex: null, antigravity: null };
  const events = Array.isArray(raw.events) ? raw.events.slice(0, MAX_DISPLAY_EVENTS) : [];
  const health = raw.health && typeof raw.health === 'object' ? raw.health : {};
  return {
    ok: true,
    available: true,
    lang,
    generated_at: raw.generated_at || null,
    latest,
    events,
    health,
    unseen_keys: computeUnseenKeys(latest, dataDir),
  };
}

export function isStale(snapshot, ttlMs) {
  if (!snapshot || !snapshot.available || !snapshot.generated_at) return true;
  const ts = Date.parse(snapshot.generated_at);
  if (!Number.isFinite(ts)) return true;
  return Date.now() - ts > ttlMs;
}

export function shouldTriggerRefresh(dataDir, throttleMs = 60_000) {
  const stamp = stampFilePath(dataDir);
  const now = Date.now();
  try {
    const prev = readJsonSafe(stamp);
    if (prev && Number.isFinite(prev.ts) && now - prev.ts < throttleMs) {
      return false;
    }
    writeJsonAtomic(stamp, { ts: now });
    return true;
  } catch {
    return false;
  }
}

export async function refreshAndSave(dataDir, options = {}) {
  const fetcher = options.fetcher || fetchAll;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const env = options.env || process.env;

  const existing = readJsonSafe(stateFilePath(dataDir));
  const prevEvents = Array.isArray(existing?.events) ? existing.events : [];
  const prevHealth = existing?.health && typeof existing.health === 'object' ? existing.health : {};

  const results = await fetcher({ timeoutMs, env });
  const freshEvents = mergeEvents(results.filter(r => r.success).flatMap(r => r.events || []));

  const byKey = new Map();
  for (const prev of prevEvents) {
    if (prev && prev.platform && prev.canonical_id) {
      byKey.set(`${prev.platform}\0${prev.canonical_id}`, {
        platform: prev.platform,
        canonical_id: prev.canonical_id,
        state: prev.state,
        published_at: prev.published_at || '',
        window_end: prev.window_end || '',
        models: Array.isArray(prev.models) ? prev.models : [],
        audience: prev.audience || '',
        summary_en: prev.summary_en || '',
        summary_zh: prev.summary_zh || '',
        text_en: prev.text_en || '',
        text_zh: prev.text_zh || '',
        quote_text: prev.quote_text || '',
        title: prev.title || '',
        proof_url: prev.proof_url || '',
        source_urls: prev.proof_url ? [prev.proof_url] : [],
        source_names: Array.isArray(prev.source_names) ? prev.source_names : [],
        author_name: prev.author_name || '',
        author_handle: prev.author_handle || '',
        _prevRank: prev.state_rank || STATE_RANK[prev.state] || 0,
      });
    }
  }

  for (const fresh of freshEvents) {
    const k = `${fresh.platform}\0${fresh.canonical_id}`;
    if (byKey.has(k)) {
      const prev = byKey.get(k);
      const merged = mergePair(fresh, prev);
      merged._prevRank = Math.max(prev._prevRank || 0, STATE_RANK[merged.state] || 0);
      byKey.set(k, merged);
    } else {
      byKey.set(k, { ...fresh, _prevRank: STATE_RANK[fresh.state] || 0 });
    }
  }

  const sorted = [...byKey.values()].sort((a, b) => {
    const ta = asDate(a.published_at)?.getTime() ?? 0;
    const tb = asDate(b.published_at)?.getTime() ?? 0;
    return tb - ta;
  });

  const serialized = sorted.slice(0, MAX_STORED_EVENTS).map(ev => serializeEvent(ev, ev._prevRank));
  const latest = { codex: null, antigravity: null };
  for (const item of serialized) {
    if (latest[item.platform] === null) latest[item.platform] = item;
  }

  const health = {};
  for (const platform of PLATFORMS) {
    const prevFail = Number(prevHealth[platform]?.consecutive_all_fail || 0);
    const platformResults = results.filter(r => r.platform === platform);
    const anySuccess = platformResults.some(r => r.success);
    health[platform] = {
      consecutive_all_fail: anySuccess ? 0 : prevFail + 1,
      last_alert_at: prevHealth[platform]?.last_alert_at || null,
    };
  }

  const payload = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    latest,
    events: serialized,
    health,
  };
  writeJsonAtomic(stateFilePath(dataDir), payload);

  const succeededCount = results.filter(r => r.success).length;
  const failedSources = results.filter(r => !r.success).map(r => `${r.source}: ${r.error}`);
  const snapshot = {
    ok: true,
    available: true,
    lang: readLang(dataDir, env),
    generated_at: payload.generated_at,
    latest,
    events: serialized.slice(0, MAX_DISPLAY_EVENTS),
    health,
    unseen_keys: computeUnseenKeys(latest, dataDir),
  };

  return {
    ok: succeededCount > 0,
    succeededCount,
    totalCount: results.length,
    failedSources,
    snapshot,
  };
}
