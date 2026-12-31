/** Formatting, canonicalization, merging, and snapshot serialization (pure Node stdlib). */

export const STATE_RANK = { scheduled: 1, announced: 1, completed: 2 };
export const PLATFORMS = ['codex', 'antigravity'];
export const PLATFORM_NAMES = {
  codex: 'Codex',
  antigravity: 'Antigravity (AGY)',
};
export const EVENT_PAGE_URLS = {
  codex: 'https://aireset.dev/director/p/codex/',
  antigravity: 'https://aireset.dev/director/p/antigravity/',
};
export const STATE_NAMES = {
  scheduled: '预告',
  announced: '公告',
  completed: '已生效/已重置',
};
export const STATUS_LABELS = {
  scheduled: '重置预告',
  announced: '重置公告',
  completed: '已生效/已重置',
};

const TWEET_URL_RE = /https?:\/\/(?:x|twitter)\.com\/[^/\s]+\/status\/(\d+)/i;
const RAW_TWEET_ID_RE = /^(?:x-)?(\d{15,22})$/;
const KNOWN_PREFIXES = [
  'aireset:codex:',
  'aireset:antigravity:',
  'tag:codex-reset.com,2026:reset/',
];

export function asString(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

export function asList(value) {
  if (Array.isArray(value)) {
    return value.map(asString).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

export function uniqueStrings(items) {
  return [...new Set((items || []).map(asString).filter(Boolean))];
}

export function canonicalIdFrom(rawId, urls = [], text = '') {
  for (const value of [...asList(urls), asString(text)]) {
    const match = TWEET_URL_RE.exec(value);
    if (match) return `tweet:${match[1]}`;
  }
  let raw = asString(rawId);
  const idMatch = RAW_TWEET_ID_RE.exec(raw);
  if (idMatch) return `tweet:${idMatch[1]}`;
  for (const prefix of KNOWN_PREFIXES) {
    if (raw.startsWith(prefix)) {
      raw = raw.slice(prefix.length);
      break;
    }
  }
  return raw ? `id:${raw}` : '';
}

export function asDate(value) {
  const raw = asString(value);
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    let num = Number(raw);
    if (!Number.isFinite(num)) return null;
    if (num < 10_000_000_000) num *= 1000;
    const d = new Date(num);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts);
}

function bjParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    time: `${hour}:${map.minute}`,
  };
}

export function beijingTime(value) {
  const date = asDate(value);
  if (!date) return asString(value) || '未知';
  const { date: d, time: t } = bjParts(date);
  return `${d} ${t} 北京时间`;
}

export function cnEventUrl(event) {
  let slug = asString(event.canonical_id);
  for (const prefix of ['tweet:', 'id:']) {
    if (slug.startsWith(prefix)) {
      slug = slug.slice(prefix.length);
      break;
    }
  }
  const base = EVENT_PAGE_URLS[event.platform] || 'https://aireset.dev/';
  return slug ? `${base}#${slug}` : base;
}

function singleLine(text, limit) {
  const normalized = asString(text).replace(/\s+/g, ' ');
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized;
}

function cleanEventText(text) {
  return asString(text)
    .replace(/^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*[·•]?\s*/, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*[·•]\s*){2,}/g, ' · ')
    .replace(/^[\s·•；;，,]+|[\s·•；;，,]+$/g, '');
}

const GENERIC_SUMMARIES = new Set(['重置', '重置预告', '重置公告', '重置已生效', '重置已重置']);

export function buildEventMeta(event, isUpgrade = false) {
  const pubDt = asDate(event.published_at);
  const endDt = asDate(event.window_end);
  let timeText;
  if (pubDt && endDt) {
    const p = bjParts(pubDt);
    const e = bjParts(endDt);
    timeText = `${p.date} ${p.time}（预计 ${e.time} 前生效）`;
  } else if (event.published_at) {
    timeText = beijingTime(event.published_at);
  } else {
    timeText = beijingTime(new Date().toISOString());
  }

  let summary = cleanEventText(event.summary_zh);
  const genericCheck = summary.replace(/[\s·•:：/|，,。;；\-—–]+/g, '');
  if (!summary || GENERIC_SUMMARIES.has(genericCheck)) {
    summary = cleanEventText(event.quote_text) || cleanEventText(event.title) || '点击查看官方公告详情';
  }
  const parts = [];
  if (event.models && event.models.length) {
    parts.push(`模型 ${event.models.join('/')}`);
  }
  parts.push(summary);

  return {
    platform: PLATFORM_NAMES[event.platform] || event.platform,
    status: isUpgrade ? '状态升级·已生效' : (STATUS_LABELS[event.state] || event.state),
    time: timeText,
    detail: singleLine(parts.join('；'), 180),
    cn_url: cnEventUrl(event),
    proof_url: asString(event.proof_url),
  };
}

function isTweetProof(url) {
  return typeof url === 'string' && (url.includes('x.com/') || url.includes('twitter.com/'));
}

export function mergePair(left, right) {
  const result = {
    ...left,
    models: asList(left.models),
    source_names: asList(left.source_names),
    source_urls: asList(left.source_urls),
  };
  const leftRank = STATE_RANK[left.state] || 0;
  const rightRank = STATE_RANK[right.state] || 0;
  const rightPreferred =
    rightRank > leftRank ||
    (rightRank === leftRank && right.state === 'scheduled' && left.state !== 'scheduled');
  if (rightPreferred) {
    result.state = right.state;
  }
  for (const field of [
    'published_at',
    'window_end',
    'audience',
    'summary_zh',
    'text_zh',
    'quote_text',
    'title',
    'author_name',
    'author_handle',
  ]) {
    if (!result[field] && right[field]) {
      result[field] = right[field];
    }
  }
  result.models = uniqueStrings([...result.models, ...asList(right.models)]);
  result.source_names = uniqueStrings([...result.source_names, ...asList(right.source_names)]);
  result.source_urls = uniqueStrings([...result.source_urls, ...asList(right.source_urls)]);
  if (right.proof_url && (!result.proof_url || (isTweetProof(right.proof_url) && !isTweetProof(result.proof_url)))) {
    result.proof_url = right.proof_url;
  }
  return result;
}

export function mergeEvents(events) {
  const map = new Map();
  for (const ev of events || []) {
    if (!ev || !ev.platform || !ev.canonical_id) continue;
    const key = `${ev.platform}\0${ev.canonical_id}`;
    map.set(key, map.has(key) ? mergePair(map.get(key), ev) : ev);
  }
  return [...map.values()];
}

export function serializeEvent(event, notifiedRank = 0) {
  const stateRank = STATE_RANK[event.state] || 0;
  const effectiveRank = Math.max(stateRank, notifiedRank || 0);
  const meta = buildEventMeta(event, false);
  return {
    key: `${event.platform}:${event.canonical_id}:${effectiveRank}`,
    platform: event.platform,
    canonical_id: event.canonical_id,
    state: event.state,
    state_rank: stateRank,
    published_at: asString(event.published_at),
    published_bj: event.published_at ? beijingTime(event.published_at) : '',
    window_end: asString(event.window_end),
    window_end_bj: event.window_end ? beijingTime(event.window_end) : '',
    models: asList(event.models),
    audience: asString(event.audience),
    title: asString(event.title),
    summary_zh: asString(event.summary_zh),
    text_zh: asString(event.text_zh),
    quote_text: asString(event.quote_text),
    detail_zh: meta.detail,
    status_label: meta.status,
    time_label: meta.time,
    cn_url: meta.cn_url,
    proof_url: meta.proof_url,
    source_names: asList(event.source_names),
    author_name: asString(event.author_name),
    author_handle: asString(event.author_handle),
  };
}

export function summaryText(snapshot) {
  if (!snapshot || !snapshot.available) {
    return 'AI 重置快照尚未生成，请先点击刷新或调用 refresh_reset_radar。';
  }
  const lines = ['Codex / Antigravity 最新公开配额重置状态：'];
  for (const platform of PLATFORMS) {
    const ev = snapshot.latest?.[platform];
    const label = PLATFORM_NAMES[platform];
    if (ev) {
      lines.push(`- ${label}: ${ev.status_label || ev.state} · ${ev.time_label || ''}`);
      if (ev.detail_zh) lines.push(`  ${ev.detail_zh}`);
      if (ev.cn_url) lines.push(`  公告页: ${ev.cn_url}`);
    } else {
      lines.push(`- ${label}: 暂无记录`);
    }
  }
  if (snapshot.generated_at) {
    lines.push(`快照时间: ${beijingTime(snapshot.generated_at)}`);
  }
  return lines.join('\n');
}
