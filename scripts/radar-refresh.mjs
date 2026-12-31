#!/usr/bin/env node
/** Standalone one-shot snapshot refresher CLI for AI Reset Radar. */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshAndSave } from './lib/state.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..');

function parseArgs(argv) {
  let dataDir = process.env.PLUGIN_DATA || path.join(PLUGIN_ROOT, 'data');
  let timeoutMs = 12_000;
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg.startsWith('--timeout-ms=')) {
      const parsed = Number(arg.slice('--timeout-ms='.length));
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    }
  }
  return { dataDir, timeoutMs };
}

async function main() {
  const { dataDir, timeoutMs } = parseArgs(process.argv.slice(2));
  const res = await refreshAndSave(dataDir, { timeoutMs });
  const summary = {
    ok: res.ok,
    succeeded: res.succeededCount,
    total: res.totalCount,
    failed: res.failedSources,
    generated_at: res.snapshot.generated_at,
    events: res.snapshot.events.length,
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  process.exitCode = res.ok ? 0 : 1;
}

main().catch(err => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
