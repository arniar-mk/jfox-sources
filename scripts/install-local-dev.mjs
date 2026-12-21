#!/usr/bin/env node
// Installs built plugins from dist/ directly into a local JFox development profile
// (default: <appData>/JFox-dev) using JFox's own createCore + QuickJS inspection +
// host.install(), so you can test all sources live before pushing to GitHub.
//
// Stop any running `pnpm dev:live` first so the profile is unlocked.
//
// Usage:
//   pnpm install:local
//   pnpm install:local -- --only=jable,missav
//   pnpm install:local -- --user-data="/path/to/JFox-dev"

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const rootDir = resolve(dirname(scriptPath), '..');
const distDir = join(rootDir, 'dist');
const indexPath = join(distDir, 'index.json');
const jfoxDesktop = resolve(rootDir, '..', 'JFox', 'desktop');
const electronNodePath = join(jfoxDesktop, 'scripts', 'electron-node.mjs');
const coreEntryPath = join(jfoxDesktop, 'packages', 'core', 'dist', 'index.js');

const args = process.argv.slice(2);
const readFlag = (prefix) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);

function defaultUserData() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'JFox-dev');
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'JFox-dev');
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'JFox-dev');
}

if (process.env.JFOX_INSTALL_INNER !== '1') {
  if (!existsSync(indexPath)) {
    console.error('[install:local] dist/index.json missing; run `pnpm build` first.');
    process.exit(1);
  }
  if (!existsSync(electronNodePath) || !existsSync(coreEntryPath)) {
    console.error('[install:local] sibling JFox desktop build not found at:', jfoxDesktop);
    process.exit(1);
  }
  const { electronBinary } = await import(pathToFileURL(electronNodePath).href);
  const electron = electronBinary();
  if (!electron) {
    console.error('[install:local] Electron binary not found in JFox/desktop.');
    process.exit(1);
  }
  const child = spawnSync(electron, [scriptPath, ...args], {
    cwd: jfoxDesktop,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', JFOX_INSTALL_INNER: '1' },
    stdio: 'inherit',
    windowsHide: true,
  });
  process.exit(child.status ?? 1);
}

const userData = resolve(readFlag('--user-data=') || defaultUserData());
const onlyArg = readFlag('--only=');
const onlySet = onlyArg
  ? new Set(
      onlyArg
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    )
  : null;

const index = JSON.parse(readFileSync(indexPath, 'utf8'));
const entries = (index.sources || []).filter((entry) => !onlySet || onlySet.has(entry.key));
if (entries.length === 0) {
  console.error('[install:local] no matching sources to install.');
  process.exit(1);
}

const { createCore } = await import(pathToFileURL(coreEntryPath).href);
const core = await createCore({
  dataDir: join(userData, 'data'),
  keyDir: join(userData, 'keys'),
});

try {
  for (const entry of entries) {
    const bundlePath = join(distDir, `${entry.key}.js`);
    if (!existsSync(bundlePath)) {
      throw new Error(`Missing bundle: ${bundlePath}`);
    }
    const manifest = await core.host.inspect(bundlePath);
    const repositoryUrl = new URL('index.json', entry.url).href;
    await core.host.install(entry.key, bundlePath, manifest, entry.sha256, {
      url: entry.url,
      repository: repositoryUrl,
      official: false,
    });
    const record = core.host.registry.get(entry.key);
    if (record && !record.enabled) {
      await core.host.setEnabled(entry.key, true);
    }
    console.log(
      `[install:local] installed ${entry.key.padEnd(8)} v${entry.version} (${entry.sha256.slice(0, 12)}...) -> ${userData}`,
    );
  }
} finally {
  await core.close();
}
console.log(`[install:local] DONE (${entries.length} sources installed and enabled).`);
