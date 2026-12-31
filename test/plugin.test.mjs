import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  STATE_RANK,
  canonicalIdFrom,
  mergeEvents,
  serializeEvent,
} from '../scripts/lib/format.mjs';
import {
  parseAgyOnline,
  parseAgyResets,
  parseAiresetAgy,
  parseAiresetCodex,
  parseCodexAtom,
  parseCodexFyi,
  resolveProxyForUrl,
} from '../scripts/lib/sources.mjs';
import {
  isStale,
  loadSnapshot,
  readLang,
  refreshAndSave,
  shouldTriggerRefresh,
  writeJsonAtomic,
  writeLang,
} from '../scripts/lib/state.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(TEST_DIR, '..');
const HOOK_SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'reset-hook.mjs');
const MCP_SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'radar-mcp.mjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-reset-radar-test-'));
}

test('canonicalIdFrom normalizes tweet URLs and cross-feed prefixes', () => {
  assert.equal(
    canonicalIdFrom('operator-reset-20261228', [], ''),
    'id:operator-reset-20261228',
  );
  assert.equal(
    canonicalIdFrom('aireset:codex:operator-reset-20261228', [], ''),
    'id:operator-reset-20261228',
  );
  assert.equal(
    canonicalIdFrom('tag:codex-reset.com,2026:reset/operator-reset-20261228', [], ''),
    'id:operator-reset-20261228',
  );
  assert.equal(
    canonicalIdFrom('x-1234567890123456789', ['https://x.com/user/status/9876543210987654321'], ''),
    'tweet:9876543210987654321',
  );
});

test('all 6 feed parsers parse accurately and enforce state/audience/entity rules', () => {
  const codexFyi = parseCodexFyi(JSON.stringify({
    events: [
      {
        event_id: 'operator-reset-20261228',
        state: 'scheduled',
        published_at: '2026-12-28T01:00:00Z',
        window_end: '2026-12-28T03:00:00Z',
        scope: ['Plus', 'Pro'],
        summary: { en: 'Planned quota reset', 'zh-CN': '预计重置额度' },
        source_urls: ['https://codexreset.fyi/events/operator-reset-20261228'],
      },
      {
        event_id: 'ignored-draft',
        state: 'rumor',
      },
    ],
  }));
  assert.equal(codexFyi.length, 1);
  assert.equal(codexFyi[0].canonical_id, 'id:operator-reset-20261228');
  assert.equal(codexFyi[0].audience, 'Plus, Pro');
  assert.equal(codexFyi[0].state, 'scheduled');
  assert.equal(codexFyi[0].summary_en, 'Planned quota reset');
  const codexSerialized = serializeEvent(codexFyi[0], 1);
  assert.equal(codexSerialized.status_label_en, 'Scheduled');
  assert.equal(codexSerialized.status_label_zh, '重置预告');
  assert.equal(codexSerialized.detail_en, 'Planned quota reset');
  assert.equal(codexSerialized.detail_zh, '预计重置额度');
  assert.match(codexSerialized.time_label_en, /UTC/);

  const airesetCodex = parseAiresetCodex(`
    <rss><channel>
      <item>
        <guid>aireset:codex:operator-reset-20261228</guid>
        <title>Codex 配额已重置 &amp; 到账</title>
        <link>https://aireset.dev/director/p/codex/</link>
        <pubDate>Mon, 28 Dec 2026 02:00:00 GMT</pubDate>
        <description><![CDATA[官方确认已落地 https://x.com/openai/status/2000000000000000001]]></description>
      </item>
    </channel></rss>
  `);
  assert.equal(airesetCodex.length, 1);
  assert.equal(airesetCodex[0].canonical_id, 'tweet:2000000000000000001');
  assert.equal(airesetCodex[0].title, 'Codex 配额已重置 & 到账');
  assert.equal(airesetCodex[0].state, 'completed');

  const atom = parseCodexAtom(`
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>tag:codex-reset.com,2026:reset/operator-reset-20261228</id>
        <title>Strict completed subtitle trap</title>
        <updated>2026-12-28T01:30:00Z</updated>
        <summary>Scheduled window announced</summary>
        <link rel="alternate" href="https://codex-reset.com/#operator-reset-20261228" />
      </entry>
    </feed>
  `);
  assert.equal(atom.length, 1);
  assert.equal(atom[0].state, 'announced');
  assert.equal(STATE_RANK[atom[0].state], 1);

  const mergedScheduled = mergeEvents([codexFyi[0], atom[0]]);
  assert.equal(mergedScheduled.length, 1);
  assert.equal(mergedScheduled[0].state, 'scheduled'); // Atom never upgrades scheduled -> completed.

  const agyResets = parseAgyResets(
    JSON.stringify({
      resets: [
        {
          tweetId: '2000000000000000002',
          url: 'https://x.com/agy/status/2000000000000000002',
          timestamp: '2026-12-29T05:11:00Z',
          models: ['Gemini'],
        },
      ],
    }),
    {
      tweetId: '2000000000000000002',
      url: 'https://x.com/agy/status/2000000000000000002',
      summary: { en: 'Global quota reset completed', 'zh-CN': '全量配额已重置' },
      textI18n: { en: 'We have reset quota for everyone.', 'zh-CN': '我们已为所有人重置额度。' },
      authorHandle: '@antigravity',
    },
  );
  assert.equal(agyResets.length, 1);
  assert.equal(agyResets[0].summary_en, 'Global quota reset completed');
  assert.equal(agyResets[0].summary_zh, '全量配额已重置');
  assert.equal(agyResets[0].text_en, 'We have reset quota for everyone.');
  assert.equal(agyResets[0].text_zh, '我们已为所有人重置额度。');
  assert.equal(agyResets[0].author_handle, '@antigravity');

  const agyOnline = parseAgyOnline(JSON.stringify({
    events: [
      {
        id: 'agy-1',
        verification_status: 'verified',
        announced_at: '2026-12-29T05:11:00Z',
        models: ['Gemini 3'],
        audience: ['everyone', 'pro'],
        summary: { zh: 'AGY 已重置' },
        source_url: 'https://x.com/agy/status/2000000000000000002',
      },
      {
        id: 'agy-unconfirmed',
        verification_status: 'unconfirmed',
        announced_at: '2026-12-29T06:00:00Z',
      },
    ],
  }));
  assert.equal(agyOnline.length, 1);
  assert.equal(agyOnline[0].audience, 'everyone, pro');

  assert.equal(readLang(makeTempDir(), {}), 'en');

  const airesetAgy = parseAiresetAgy(`
    <rss><channel>
      <item>
        <guid>aireset:antigravity:agy-20261229</guid>
        <title>AGY 重置预告</title>
        <link>https://aireset.dev/director/p/antigravity/</link>
        <pubDate>Tue, 29 Dec 2026 06:00:00 GMT</pubDate>
        <description>预计稍后完成重置</description>
      </item>
    </channel></rss>
  `);
  assert.equal(airesetAgy.length, 1);
  assert.equal(airesetAgy[0].state, 'scheduled');
  assert.equal(airesetAgy[0].canonical_id, 'id:agy-20261229');
});

test('resolveProxyForUrl ignores all_proxy and respects no_proxy', () => {
  const target = new URL('https://antigravity-resets.com/api/v1/resets');
  assert.equal(
    resolveProxyForUrl(target, { all_proxy: 'socks5://127.0.0.1:7891' }),
    null,
  );
  assert.equal(
    resolveProxyForUrl(target, {
      https_proxy: 'http://127.0.0.1:7890',
      no_proxy: 'localhost,127.0.0.1,.antigravity-resets.com',
    }),
    null,
  );
  const resolved = resolveProxyForUrl(target, {
    https_proxy: 'http://127.0.0.1:7890',
    all_proxy: 'socks5://127.0.0.1:7891',
    no_proxy: 'localhost,127.0.0.1',
  });
  assert.equal(resolved?.href, 'http://127.0.0.1:7890/');
});

test('state persistence preserves history, ranks, health counts, and TTL', async () => {
  const dir = makeTempDir();
  try {
    const first = await refreshAndSave(dir, {
      fetcher: async () => [
        {
          source: 'codexreset_fyi',
          platform: 'codex',
          success: true,
          events: [{
            platform: 'codex',
            canonical_id: 'id:c1',
            state: 'completed',
            published_at: '2026-12-28T01:00:00Z',
            summary_zh: 'Codex 已完成重置',
            proof_url: 'https://x.com/openai/status/1',
            source_names: ['codexreset_fyi'],
          }],
        },
        {
          source: 'antigravity_resets_com',
          platform: 'antigravity',
          success: false,
          events: [],
          error: 'timeout',
        },
      ],
    });
    assert.equal(first.ok, true);
    assert.equal(first.snapshot.health.codex.consecutive_all_fail, 0);
    assert.equal(first.snapshot.health.antigravity.consecutive_all_fail, 1);
    assert.equal(isStale(first.snapshot, 60_000), false);
    assert.equal(shouldTriggerRefresh(dir, 60_000), true);
    assert.equal(shouldTriggerRefresh(dir, 60_000), false);

    // Second run with downgraded state & empty source keeps history and rank 2.
    const second = await refreshAndSave(dir, {
      fetcher: async () => [
        {
          source: 'codex_reset_com',
          platform: 'codex',
          success: true,
          events: [{
            platform: 'codex',
            canonical_id: 'id:c1',
            state: 'announced',
            published_at: '2026-12-28T01:00:00Z',
            source_names: ['codex_reset_com'],
          }],
        },
        {
          source: 'antigravity_resets_com',
          platform: 'antigravity',
          success: false,
          events: [],
          error: 'timeout',
        },
      ],
    });
    assert.equal(second.snapshot.latest.codex.state, 'completed');
    assert.equal(second.snapshot.latest.codex.state_rank, 2);
    assert.equal(second.snapshot.health.antigravity.consecutive_all_fail, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reset-hook handles cold-start, unseen alert, repeat suppression, and invocationNum != 0', () => {
  const dir = makeTempDir();
  try {
    const snapPath = path.join(dir, 'ext.json');
    const ev1 = serializeEvent({
      platform: 'codex',
      canonical_id: 'id:evt-1',
      state: 'completed',
      published_at: '2026-12-30T01:37:00Z',
      summary_zh: 'Codex 配额已重置',
      proof_url: 'https://x.com/openai/status/1',
      source_names: ['codexreset_fyi'],
    }, 2);
    writeJsonAtomic(snapPath, {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      latest: { codex: ev1, antigravity: null },
      events: [ev1],
      health: {},
    });

    const env = { ...process.env, PLUGIN_DATA: dir, AI_RESET_ALERT_SNAPSHOT: snapPath };

    // Cold start silently seeds baseline.
    const cold = JSON.parse(execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ invocationNum: 0 }),
      env,
      encoding: 'utf8',
    }));
    assert.deepEqual(cold, {});

    // Repeat with same event stays silent.
    const same = JSON.parse(execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ invocationNum: 0 }),
      env,
      encoding: 'utf8',
    }));
    assert.deepEqual(same, {});

    // New event triggers zero-token user_markdown callout.
    const ev2 = serializeEvent({
      platform: 'codex',
      canonical_id: 'id:evt-2',
      state: 'completed',
      published_at: '2026-12-31T02:00:00Z',
      summary_en: 'New global reset completed',
      summary_zh: '新一轮全局重置完成',
      proof_url: 'https://x.com/openai/status/2',
      source_names: ['codexreset_fyi'],
    }, 2);
    writeJsonAtomic(snapPath, {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      latest: { codex: ev2, antigravity: null },
      events: [ev2, ev1],
      health: {},
    });

    // invocationNum != 0 is ignored without consuming seen state.
    const skipped = JSON.parse(execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ invocationNum: 1 }),
      env,
      encoding: 'utf8',
    }));
    assert.deepEqual(skipped, {});

    // Default language is English.
    const alertedEn = JSON.parse(execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ invocationNum: 0 }),
      env,
      encoding: 'utf8',
    }));
    assert.equal(alertedEn.injectSteps[0].systemMessage.systemMessage, '');
    assert.match(alertedEn.injectSteps[0].systemMessage.metadata.user_markdown, /New AI Quota Reset Update/);
    assert.match(alertedEn.injectSteps[0].systemMessage.metadata.user_markdown, /New global reset completed/);

    // Subsequent call after alert is silent again.
    const after = JSON.parse(execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ invocationNum: 0 }),
      env,
      encoding: 'utf8',
    }));
    assert.deepEqual(after, {});

    // Switching persisted language to zh emits Chinese callout on the next unseen event.
    writeLang(dir, 'zh');
    assert.equal(readLang(dir), 'zh');
    const ev3 = serializeEvent({
      platform: 'codex',
      canonical_id: 'id:evt-3',
      state: 'completed',
      published_at: '2026-12-31T03:00:00Z',
      summary_en: 'Third global reset completed',
      summary_zh: '新一轮全局重置完成',
      proof_url: 'https://x.com/openai/status/3',
      source_names: ['codexreset_fyi'],
    }, 2);
    writeJsonAtomic(snapPath, {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      latest: { codex: ev3, antigravity: null },
      events: [ev3, ev2, ev1],
      health: {},
    });
    const alertedZh = JSON.parse(execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({ invocationNum: 0 }),
      env,
      encoding: 'utf8',
    }));
    assert.match(alertedZh.injectSteps[0].systemMessage.metadata.user_markdown, /AI 配额重置新动态/);
    assert.match(alertedZh.injectSteps[0].systemMessage.metadata.user_markdown, /新一轮全局重置完成/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('radar-mcp stdio server handles handshake, UI injection escaping, and tools', async () => {
  const dir = makeTempDir();
  const snapPath = path.join(dir, 'radar-state.json');
  const maliciousEv = serializeEvent({
    platform: 'codex',
    canonical_id: 'id:xss-check',
    state: 'completed',
    published_at: '2026-12-30T09:37:00Z',
    summary_zh: '安全测试 </script><script>alert(1)</script>',
    proof_url: 'https://x.com/openai/status/3',
    source_names: ['codexreset_fyi'],
  }, 2);
  writeJsonAtomic(snapPath, {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    latest: { codex: maliciousEv, antigravity: null },
    events: [maliciousEv],
    health: { codex: { consecutive_all_fail: 0 }, antigravity: { consecutive_all_fail: 0 } },
  });
  // Seed seen with a different key so unseen_keys is populated.
  writeJsonAtomic(path.join(dir, 'hook-seen.json'), { seen_keys: ['codex:id:old:2'] });

  const child = spawn(process.execPath, [MCP_SCRIPT, `--data-dir=${dir}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, AI_RESET_ALERT_SNAPSHOT: '' },
  });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', line => {
    const msg = JSON.parse(line);
    if (pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  const send = (id, method, params = {}) => new Promise(resolve => {
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  try {
    const init = await send(1, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(init.result.serverInfo.name, 'ai-reset-alert-radar');

    const tools = await send(2, 'tools/list');
    const openTool = tools.result.tools.find(t => t.name === 'open_reset_radar');
    assert.deepEqual(openTool._meta.ui.visibility, ['model', 'app']);
    assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    const getTool = tools.result.tools.find(t => t.name === 'get_reset_radar');
    assert.deepEqual(getTool._meta.ui.visibility, ['app']);
    const langTool = tools.result.tools.find(t => t.name === 'set_radar_language');
    assert.deepEqual(langTool._meta.ui.visibility, ['app', 'model']);

    const resources = await send(3, 'resources/list');
    assert.equal(resources.result.resources[0].uri, 'ui://ai-reset-alert/radar.html');

    const ui = await send(4, 'resources/read', { uri: 'ui://ai-reset-alert/radar.html' });
    const html = ui.result.contents[0].text;
    assert.match(html, /window\.__INITIAL_RADAR_SNAPSHOT__ = /);
    assert.equal(html.includes('</script><script>alert(1)'), false);
    assert.equal(html.includes('<\\/script><script>alert(1)'), true);

    const openRes = await send(5, 'tools/call', { name: 'open_reset_radar' });
    assert.equal(openRes.result.structuredContent.available, true);
    assert.equal(openRes.result.structuredContent.lang, 'en');
    assert.equal(openRes.result.structuredContent.unseen_keys.length, 1);
    assert.match(openRes.result.content[0].text, /Latest public Codex \/ Antigravity quota reset status:/);

    const getRes = await send(6, 'tools/call', { name: 'get_reset_radar' });
    const parsedText = JSON.parse(getRes.result.content[0].text);
    assert.equal(parsedText.latest.codex.canonical_id, 'id:xss-check');

    const ackRes = await send(7, 'tools/call', { name: 'ack_reset_radar' });
    assert.deepEqual(ackRes.result.structuredContent.unseen_keys, []);
    assert.deepEqual(loadSnapshot(dir).unseen_keys, []);

    const setZh = await send(8, 'tools/call', { name: 'set_radar_language', arguments: { lang: 'zh' } });
    assert.equal(setZh.result.structuredContent.lang, 'zh');
    const openZh = await send(9, 'tools/call', { name: 'open_reset_radar' });
    assert.equal(openZh.result.structuredContent.lang, 'zh');
    assert.match(openZh.result.content[0].text, /最新公开配额重置状态/);

    const setEn = await send(10, 'tools/call', { name: 'set_radar_language', arguments: { lang: 'en' } });
    assert.equal(setEn.result.structuredContent.lang, 'en');
  } finally {
    rl.close();
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
