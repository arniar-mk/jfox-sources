#!/usr/bin/env node
// Builds each adapter in config/sources.json into a standalone QuickJS-safe IIFE bundle
// in dist/<key>.js, inspects each bundle's registered manifest, computes SHA-256 digests,
// and generates dist/index.json matching JFox's parseSourceRepository schema.
//
// Usage:
//   node scripts/build.mjs [--base-url=https://raw.githubusercontent.com/<user>/<repo>/main/dist]

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = join(rootDir, 'config', 'sources.json');
const distDir = join(rootDir, 'dist');

const cliBaseUrl = process.argv.find((arg) => arg.startsWith('--base-url='))?.slice('--base-url='.length);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const baseUrl = (cliBaseUrl || process.env.JFOX_SOURCES_BASE_URL || config.baseUrl).replace(/\/+$/, '');

if (!/^https:\/\/[^/\s?#]+/.test(baseUrl)) {
  console.error('[build] baseUrl must be a valid public HTTPS URL:', baseUrl);
  process.exit(1);
}

const FORBIDDEN_PATTERNS = [
  { name: 'eval(', re: /\beval\s*\(/ },
  { name: 'new Function', re: /\bnew\s+Function\s*\(/ },
  { name: 'node: import/require', re: /['"]node:[a-z0-9/_-]+['"]/ },
];

function extractManifest(code, key) {
  let captured = null;
  const park = {
    __pending: null,
    register(def) {
      this.__pending = def;
      captured = def;
    },
    enableUpdateSubscriptions() {},
    error(errCode, message) {
      return new Error(`${errCode}: ${message}`);
    },
    html: { parse: () => ({}), text: () => '' },
    url: { parse: () => null },
    crypto: { digestBytes: async () => [], md5Hex: async () => [], uuid: async () => '' },
  };
  const context = vm.createContext({ Park: park, URL, TextEncoder, atob, setTimeout });
  vm.runInContext(code, context, { filename: `${key}.js`, timeout: 2000 });
  if (!captured || typeof captured !== 'object') {
    throw new Error(`Bundle ${key}.js did not call Park.register(...)`);
  }
  return captured;
}

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const indexSources = [];
const seenKeys = new Set();

for (const source of config.sources) {
  if (!source?.key || seenKeys.has(source.key)) {
    throw new Error(`Duplicate or missing source key in config/sources.json: ${source?.key}`);
  }
  seenKeys.add(source.key);

  const entryPoint = join(rootDir, source.entry);
  const outfile = join(distDir, `${source.key}.js`);

  await build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    platform: 'neutral',
    legalComments: 'none',
    banner: {
      js: `/* jfox-sources:${source.key} v${source.version} — built from ${source.entry} */`,
    },
    define: {
      __JFOX_SOURCE_VERSION__: JSON.stringify(source.version),
      __JFOX_SOURCE_BASE_URL__: JSON.stringify(source.baseUrl),
      __JFOX_SOURCE_DOMAINS__: JSON.stringify(source.domains),
    },
    outfile,
  });

  const bytes = readFileSync(outfile);
  const code = bytes.toString('utf8');

  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(code)) {
      throw new Error(`Bundle dist/${source.key}.js contains forbidden pattern: ${rule.name}`);
    }
  }

  const manifest = extractManifest(code, source.key);
  if (manifest.key !== source.key) {
    throw new Error(`Manifest key mismatch for ${source.key}: got ${manifest.key}`);
  }
  if (manifest.version !== source.version) {
    throw new Error(`Manifest version mismatch for ${source.key}: expected ${source.version}, got ${manifest.version}`);
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const entry = {
    key: manifest.key,
    name: manifest.name,
    version: manifest.version,
    minAppVersion: manifest.minAppVersion || config.minAppVersion || '0.13.6',
    apiVersion: config.apiVersion || 2,
    url: `${baseUrl}/${source.key}.js`,
    sha256,
  };
  const published = source.published !== false;
  if (published) {
    indexSources.push(entry);
  }

  console.log(
    `[build] ${entry.key.padEnd(8)} v${entry.version}  ${(bytes.length / 1024).toFixed(1).padStart(5)} KB  sha256:${sha256.slice(0, 12)}...${published ? '' : '  (unpublished)'}`,
  );
}

const index = {
  apiVersion: config.apiVersion || 2,
  sources: indexSources,
};
const indexPath = join(distDir, 'index.json');
writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n', 'utf8');
console.log(`[build] wrote dist/index.json (${indexSources.length} sources) -> ${baseUrl}/index.json`);
