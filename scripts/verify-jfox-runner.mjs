#!/usr/bin/env node
// Verifies every built plugin in dist/ against JFox's real QuickJS source-runner
// and parseSourceRepository validator (when the sibling JFox repo is present).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(rootDir, 'dist');
const jfoxDesktop = resolve(rootDir, '..', 'JFox', 'desktop');
const probe = join(jfoxDesktop, 'scripts', 'lib', 'runner-probe.mjs');
const electronNode = join(jfoxDesktop, 'scripts', 'electron-node.mjs');
const sourcePackagesPath = join(jfoxDesktop, 'backend', 'apps', 'api', 'dist', 'source-packages.js');

if (!existsSync(probe) || !existsSync(electronNode) || !existsSync(sourcePackagesPath)) {
  console.log('[verify:runner] sibling JFox desktop build not found; skipping QuickJS runner check.');
  process.exit(0);
}

const indexPath = join(distDir, 'index.json');
if (!existsSync(indexPath)) {
  console.error('[verify:runner] dist/index.json missing; run `pnpm build` first.');
  process.exit(1);
}

const rawIndex = JSON.parse(readFileSync(indexPath, 'utf8'));
const { parseSourceRepository } = await import(pathToFileURL(sourcePackagesPath).href);
const parsed = parseSourceRepository(rawIndex, false);
const failureKeys = Object.keys(parsed.failures);

if (failureKeys.length > 0 || parsed.entries.length === 0) {
  console.error('[verify:runner] parseSourceRepository failed:', parsed.failures);
  process.exit(1);
}
console.log(`[verify:runner] parseSourceRepository PASS (${parsed.entries.length} entries, 0 failures)`);

const { electronBinary } = await import(pathToFileURL(electronNode).href);
const electron = electronBinary();
if (!electron) {
  console.error('[verify:runner] Electron binary not found in JFox/desktop.');
  process.exit(1);
}

let failed = 0;
for (const entry of parsed.entries) {
  const bundlePath = join(distDir, `${entry.key}.js`);
  const result = spawnSync(electron, [probe, bundlePath], {
    cwd: jfoxDesktop,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 90_000,
    windowsHide: true,
  });
  const lastLine = (result.stdout || '').trim().split('\n').filter(Boolean).pop();
  let payload;
  try {
    payload = JSON.parse(lastLine);
  } catch {
    payload = null;
  }

  if (!payload?.ok || payload.manifest?.key !== entry.key || payload.manifest?.version !== entry.version) {
    failed += 1;
    console.error(`[verify:runner] FAIL ${entry.key}:`, payload || result.stderr || result.error);
    continue;
  }

  const feeds = Array.isArray(payload.manifest.feeds) ? payload.manifest.feeds.map((f) => f.key).join(',') : '';
  const caps = Array.isArray(payload.manifest.capabilities)
    ? payload.manifest.capabilities.map((c) => (typeof c === 'string' ? c : c.kind)).join(',')
    : '';
  console.log(
    `[verify:runner] PASS ${entry.key.padEnd(8)} v${entry.version}  api:${payload.manifest.apiVersion}  ${payload.ms}ms  feeds:[${feeds}]  caps:[${caps}]`,
  );
}

if (failed > 0) {
  console.error(`[verify:runner] FAILED (${failed}/${parsed.entries.length})`);
  process.exit(1);
}
console.log(`[verify:runner] ALL ${parsed.entries.length} PLUGINS PASSED REAL QUICKJS RUNNER CHECK`);
