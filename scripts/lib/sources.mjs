/** Six public, unauthenticated feeds with pure Node stdlib HTTP/HTTPS + CONNECT proxy support. */

import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { asList, asString, canonicalIdFrom } from './format.mjs';

export const SOURCE_URLS = {
  codexreset_fyi: ['codex', 'https://codexreset.fyi/api/v1/events.json'],
  aireset_dev_codex: ['codex', 'https://aireset.dev/api/v1/codex.xml'],
  codex_reset_com: ['codex', 'https://codex-reset.com/feed.xml'],
  antigravity_resets_com: ['antigravity', 'https://antigravity-resets.com/api/v1/resets'],
  antigravityreset_online: ['antigravity', 'https://antigravityreset.online/api/resets.json'],
  aireset_dev_agy: ['antigravity', 'https://aireset.dev/api/v1/antigravity.xml'],
};

export const AGY_STATUS_URL = 'https://antigravity-resets.com/api/v1/status';

const USER_AGENT = 'ai-reset-alert-plugin/1.0 (+https://github.com/andrewlihhh/ai-reset-alert-plugin)';
const ACCEPT_HEADER = 'application/json, application/xml, text/xml, */*';
const TWEET_URL_RE = /https?:\/\/(?:x|twitter)\.com\/[^/\s]+\/status\/(\d+)/i;
const ANY_URL_RE = /https?:\/\/[^\s<>"']+/gi;
const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_TIMEOUT_MS = 12_000;

function locale(value, ...keys) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of keys) {
      if (value[key]) return asString(value[key]);
    }
    return '';
  }
  return asString(value);
}

function proofUrl(text, fallback = '') {
  const matches = [...asString(text).matchAll(ANY_URL_RE)].map(m => m[0].replace(/[.,;!?)\]}]+$/, ''));
  return matches.find(u => TWEET_URL_RE.test(u)) || matches[0] || asString(fallback);
}

function decodeXmlEntities(input) {
  return String(input || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractBlocks(xml, tagName, limit = 20) {
  const re = new RegExp(`<(?:\\w+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${tagName}>`, 'gi');
  const out = [];
  let match;
  while ((match = re.exec(xml)) !== null && out.length < limit) {
    out.push(match[1]);
  }
  return out;
}

function extractTagText(block, tagName) {
  const re = new RegExp(`<(?:\\w+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${tagName}>`, 'i');
  const match = re.exec(block);
  return match ? decodeXmlEntities(match[1]).trim() : '';
}

function extractAtomLink(block) {
  const re = /<(?:\w+:)?link\b([^>]*)\/?>/gi;
  let fallback = '';
  let match;
  while ((match = re.exec(block)) !== null) {
    const attrs = match[1];
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!hrefMatch) continue;
    const href = decodeXmlEntities(hrefMatch[1]).trim();
    const relMatch = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const rel = relMatch ? relMatch[1].toLowerCase() : 'alternate';
    if (rel === 'alternate') return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function parseJson(input, label) {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} JSON parse failed`);
  }
}

function normalizeXml(input) {
  return Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
}

export function parseCodexFyi(data) {
  const payload = parseJson(data, 'codexreset_fyi');
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.events)) {
    throw new Error('codexreset_fyi invalid payload');
  }
  const events = [];
  for (const row of payload.events.slice(0, 20)) {
    if (!row || typeof row !== 'object') continue;
    if (row.state !== 'scheduled' && row.state !== 'completed') continue;
    const urls = asList(row.source_urls);
    const canonical = canonicalIdFrom(row.event_id, urls, row.quote_text || '');
    if (!canonical) continue;
    events.push({
      platform: 'codex',
      canonical_id: canonical,
      state: row.state,
      published_at: asString(row.published_at || row.updated_at),
      window_end: asString(row.window_end),
      models: [],
      audience: asList(row.scope).join(', '),
      summary_en: locale(row.summary, 'en', 'en-US'),
      summary_zh: locale(row.summary, 'zh-CN', 'zh'),
      text_en: '',
      text_zh: '',
      quote_text: asString(row.quote_text),
      title: '',
      proof_url: proofUrl(urls.join(' '), urls[0] || ''),
      source_urls: urls,
      source_names: ['codexreset_fyi'],
      author_name: '',
      author_handle: '',
    });
  }
  return events;
}

function parseRssEvent(itemXml, platform, sourceName) {
  const rawId = extractTagText(itemXml, 'guid');
  const title = extractTagText(itemXml, 'title');
  const link = extractTagText(itemXml, 'link');
  const published = extractTagText(itemXml, 'pubDate');
  const description = extractTagText(itemXml, 'description');
  const proof = proofUrl(description, link);
  const canonical = canonicalIdFrom(rawId, [proof, link], description);
  if (!canonical) return null;

  const combined = `${title} ${description}`;
  let state;
  if (platform === 'codex') {
    if (['落地', '已重置', '已确认', '已到账'].some(w => combined.includes(w))) {
      state = 'completed';
    } else if (combined.includes('预告')) {
      state = 'scheduled';
    } else {
      state = 'announced';
    }
  } else {
    state = combined.includes('预告') ? 'scheduled' : 'completed';
  }

  return {
    platform,
    canonical_id: canonical,
    state,
    published_at: published,
    window_end: '',
    models: [],
    audience: '',
    summary_en: '',
    summary_zh: description,
    text_en: '',
    text_zh: '',
    quote_text: '',
    title,
    proof_url: proof,
    source_urls: [proof, link].filter(Boolean),
    source_names: [sourceName],
    author_name: '',
    author_handle: '',
  };
}

export function parseAiresetCodex(data) {
  const xml = normalizeXml(data);
  if (!/<rss\b/i.test(xml)) throw new Error('aireset_dev_codex invalid RSS');
  return extractBlocks(xml, 'item', 20)
    .map(item => parseRssEvent(item, 'codex', 'aireset_dev_codex'))
    .filter(Boolean);
}

export function parseAiresetAgy(data) {
  const xml = normalizeXml(data);
  if (!/<rss\b/i.test(xml)) throw new Error('aireset_dev_agy invalid RSS');
  return extractBlocks(xml, 'item', 20)
    .map(item => parseRssEvent(item, 'antigravity', 'aireset_dev_agy'))
    .filter(Boolean);
}

export function parseCodexAtom(data) {
  const xml = normalizeXml(data);
  if (!/<(?:\w+:)?feed\b/i.test(xml)) throw new Error('codex_reset_com invalid Atom');
  const events = [];
  for (const entry of extractBlocks(xml, 'entry', 20)) {
    const rawId = extractTagText(entry, 'id');
    const title = extractTagText(entry, 'title');
    const updated = extractTagText(entry, 'updated');
    const summary = extractTagText(entry, 'summary');
    const alternate = extractAtomLink(entry);
    const proof = proofUrl(summary, alternate);
    const canonical = canonicalIdFrom(rawId, [proof, alternate], summary);
    if (!canonical) continue;
    events.push({
      platform: 'codex',
      canonical_id: canonical,
      state: 'announced', // Intentionally rank 1 so scheduled events are never falsely upgraded.
      published_at: updated,
      window_end: '',
      models: [],
      audience: '',
      summary_en: '',
      summary_zh: '',
      text_en: '',
      text_zh: '',
      quote_text: summary,
      title,
      proof_url: proof,
      source_urls: [proof, alternate].filter(Boolean),
      source_names: ['codex_reset_com'],
      author_name: '',
      author_handle: '',
    });
  }
  return events;
}

export function parseAgyResets(data, statusLatest = null) {
  const payload = parseJson(data, 'antigravity_resets_com');
  const rows = Array.isArray(payload) ? payload : payload?.resets;
  if (!Array.isArray(rows)) throw new Error('antigravity_resets_com invalid payload');

  const statusCanonical = statusLatest && typeof statusLatest === 'object'
    ? canonicalIdFrom(statusLatest.tweetId || statusLatest.id, [statusLatest.url || ''])
    : '';

  const events = [];
  for (const row of rows.slice(0, 20)) {
    if (!row || typeof row !== 'object') continue;
    const rawId = row.tweetId || row.id;
    const url = asString(row.url);
    const canonical = canonicalIdFrom(rawId, [url], row.quoteText || '');
    if (!canonical) continue;
    const extra = statusCanonical && statusCanonical === canonical ? statusLatest : {};
    events.push({
      platform: 'antigravity',
      canonical_id: canonical,
      state: 'completed',
      published_at: asString(row.timestamp),
      window_end: '',
      models: asList(row.models || extra.models),
      audience: '',
      summary_en: locale(row.summary, 'en', 'en-US') || locale(extra.summary, 'en', 'en-US'),
      summary_zh: locale(row.summary, 'zh-CN') || locale(extra.summary, 'zh-CN'),
      text_en: locale(row.textI18n, 'en', 'en-US') || locale(extra.textI18n, 'en', 'en-US'),
      text_zh: locale(row.textI18n, 'zh-CN') || locale(extra.textI18n, 'zh-CN'),
      quote_text: asString(row.quoteText || extra.quoteText),
      title: '',
      proof_url: url,
      source_urls: url ? [url] : [],
      source_names: ['antigravity_resets_com'],
      author_name: asString(row.authorName || extra.authorName),
      author_handle: asString(row.authorHandle || extra.authorHandle),
    });
  }
  return events;
}

export function parseAgyOnline(data) {
  const payload = parseJson(data, 'antigravityreset_online');
  const rows = Array.isArray(payload) ? payload : payload?.events;
  if (!Array.isArray(rows)) throw new Error('antigravityreset_online invalid payload');

  const events = [];
  for (const row of rows.slice(0, 20)) {
    if (!row || typeof row !== 'object') continue;
    if (row.verification_status === 'unconfirmed' || row.verification_status === 'rejected') {
      continue;
    }
    const url = asString(row.source_url);
    const canonical = canonicalIdFrom(row.id, [url], row.quote || '');
    if (!canonical) continue;
    events.push({
      platform: 'antigravity',
      canonical_id: canonical,
      state: 'completed',
      published_at: asString(row.announced_at),
      window_end: '',
      models: asList(row.models),
      audience: asList(row.audience).join(', '),
      summary_en: locale(row.summary, 'en', 'en-US'),
      summary_zh: locale(row.summary, 'zh'),
      text_en: '',
      text_zh: '',
      quote_text: asString(row.quote),
      title: '',
      proof_url: url,
      source_urls: url ? [url] : [],
      source_names: ['antigravityreset_online'],
      author_name: '',
      author_handle: '',
    });
  }
  return events;
}

export const PARSERS = {
  codexreset_fyi: parseCodexFyi,
  aireset_dev_codex: parseAiresetCodex,
  codex_reset_com: parseCodexAtom,
  antigravity_resets_com: parseAgyResets,
  antigravityreset_online: parseAgyOnline,
  aireset_dev_agy: parseAiresetAgy,
};

function matchesNoProxy(hostname, noProxyValue) {
  if (!noProxyValue) return false;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const entries = noProxyValue.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const entry of entries) {
    if (entry === '*') return true;
    const bare = entry.replace(/:\d+$/, '');
    if (bare.startsWith('.')) {
      if (host === bare.slice(1) || host.endsWith(bare)) return true;
    } else if (host === bare || host.endsWith(`.${bare}`)) {
      return true;
    }
  }
  return false;
}

export function resolveProxyForUrl(targetUrl, env = process.env) {
  const noProxy = env.no_proxy || env.NO_PROXY || '';
  if (matchesNoProxy(targetUrl.hostname, noProxy)) return null;
  // Intentionally ignore ALL_PROXY / all_proxy (often socks5:// which HTTP tunnel cannot speak).
  const raw = targetUrl.protocol === 'https:'
    ? (env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || '')
    : (env.http_proxy || env.HTTP_PROXY || '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function proxyAuthHeader(proxyUrl) {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
  return `Basic ${Buffer.from(creds).toString('base64')}`;
}

function openConnectTunnel(proxyUrl, targetUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const targetPort = Number(targetUrl.port || 443);
    const proxyPort = Number(proxyUrl.port || (proxyUrl.protocol === 'https:' ? 443 : 80));
    const transport = proxyUrl.protocol === 'https:' ? https : http;
    const headers = { Host: `${targetUrl.hostname}:${targetPort}` };
    const auth = proxyAuthHeader(proxyUrl);
    if (auth) headers['Proxy-Authorization'] = auth;

    const req = transport.request({
      host: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    });

    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: targetUrl.hostname,
      });
      tlsSocket.once('error', reject);
      resolve(tlsSocket);
    });
    req.once('timeout', () => req.destroy(new Error('Proxy CONNECT timeout')));
    req.once('error', reject);
    req.end();
  });
}

function readResponseBody(res, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    res.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        res.destroy();
        reject(new Error('Response exceeds max size'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
  });
}

export async function httpGet(urlString, options = {}) {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_BYTES,
    maxRedirects = 3,
    env = process.env,
  } = options;

  let currentUrl = new URL(urlString);
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
      throw new Error(`Unsupported protocol: ${currentUrl.protocol}`);
    }
    const proxyUrl = resolveProxyForUrl(currentUrl, env);
    let tlsSocket = null;
    if (proxyUrl && currentUrl.protocol === 'https:') {
      tlsSocket = await openConnectTunnel(proxyUrl, currentUrl, timeoutMs);
    }

    const result = await new Promise((resolve, reject) => {
      const headers = {
        'User-Agent': USER_AGENT,
        Accept: ACCEPT_HEADER,
        Connection: 'close',
      };
      let transport;
      let reqOpts;
      if (proxyUrl && currentUrl.protocol === 'http:') {
        transport = proxyUrl.protocol === 'https:' ? https : http;
        const auth = proxyAuthHeader(proxyUrl);
        if (auth) headers['Proxy-Authorization'] = auth;
        headers.Host = currentUrl.host;
        reqOpts = {
          host: proxyUrl.hostname,
          port: Number(proxyUrl.port || (proxyUrl.protocol === 'https:' ? 443 : 80)),
          method: 'GET',
          path: currentUrl.toString(),
          headers,
          timeout: timeoutMs,
        };
      } else if (tlsSocket) {
        transport = https;
        reqOpts = {
          hostname: currentUrl.hostname,
          port: Number(currentUrl.port || 443),
          path: `${currentUrl.pathname}${currentUrl.search}`,
          method: 'GET',
          headers,
          timeout: timeoutMs,
          createConnection: () => tlsSocket,
        };
      } else {
        transport = currentUrl.protocol === 'https:' ? https : http;
        reqOpts = {
          hostname: currentUrl.hostname,
          port: Number(currentUrl.port || (currentUrl.protocol === 'https:' ? 443 : 80)),
          path: `${currentUrl.pathname}${currentUrl.search}`,
          method: 'GET',
          headers,
          timeout: timeoutMs,
        };
      }

      const req = transport.request(reqOpts, res => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          resolve({ redirect: new URL(res.headers.location, currentUrl) });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        readResponseBody(res, maxBytes).then(body => resolve({ body }), reject);
      });

      req.once('timeout', () => req.destroy(new Error('Request timeout')));
      req.once('error', err => {
        if (tlsSocket && !tlsSocket.destroyed) tlsSocket.destroy();
        reject(err);
      });
      req.end();
    });

    if (result.redirect) {
      if (redirects === maxRedirects) throw new Error('Too many redirects');
      currentUrl = result.redirect;
      continue;
    }
    return result.body;
  }
  throw new Error('Too many redirects');
}

export async function fetchSource(name, options = {}) {
  const [platform, url] = SOURCE_URLS[name];
  const get = options.httpGet || httpGet;
  try {
    const body = await get(url, options);
    if (name === 'antigravity_resets_com') {
      let events = parseAgyResets(body);
      if (events.length && (!events[0].summary_zh || !events[0].text_zh || !events[0].summary_en)) {
        try {
          const statusBody = await get(AGY_STATUS_URL, options);
          const statusPayload = parseJson(statusBody, 'antigravity_status');
          if (statusPayload?.latest) {
            events = parseAgyResets(body, statusPayload.latest);
          }
        } catch {
          // Optional enrichment failure does not invalidate /resets.
        }
      }
      return { source: name, platform, success: true, events, error: '' };
    }
    return { source: name, platform, success: true, events: PARSERS[name](body), error: '' };
  } catch (err) {
    return {
      source: name,
      platform,
      success: false,
      events: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchAll(options = {}) {
  return Promise.all(Object.keys(SOURCE_URLS).map(name => fetchSource(name, options)));
}
