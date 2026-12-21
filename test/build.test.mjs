import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(rootDir, 'dist');

const PUBLISHED_BASE_URL = 'https://raw.githubusercontent.com/arniar-mk/jfox-sources/main/dist/';

function assertNoForbiddenPatterns(code, filename) {
  assert.equal(/\beval\s*\(/.test(code), false, `${filename} must not contain eval(`);
  assert.equal(/\bnew\s+Function\s*\(/.test(code), false, `${filename} must not contain new Function`);
  assert.equal(/['"]node:[a-z0-9/_-]+['"]/.test(code), false, `${filename} must not import Node built-ins`);
}

test('dist/index.json matches every published bundle and contains no forbidden patterns', () => {
  const index = JSON.parse(readFileSync(join(distDir, 'index.json'), 'utf8'));
  assert.equal(index.apiVersion, 2);
  assert.deepEqual(
    index.sources.map((s) => s.key),
    ['jable', 'missav', 'av123'],
  );

  for (const entry of index.sources) {
    assert.match(entry.version, /^\d+\.\d+\.\d+$/);
    assert.match(entry.minAppVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(entry.apiVersion, 2);
    assert.match(entry.url, /^https:\/\/[^/\s?#]+\/.+\.js$/);
    assert.equal(entry.url.startsWith(PUBLISHED_BASE_URL), true, `Unexpected URL prefix for ${entry.key}: ${entry.url}`);
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);

    const bytes = readFileSync(join(distDir, `${entry.key}.js`));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(entry.sha256, digest, `SHA-256 mismatch for ${entry.key}.js`);

    assertNoForbiddenPatterns(bytes.toString('utf8'), `${entry.key}.js`);
  }

  // Unpublished adapters are still built and checked locally.
  const supjavCode = readFileSync(join(distDir, 'supjav.js'), 'utf8');
  assertNoForbiddenPatterns(supjavCode, 'supjav.js');
});
