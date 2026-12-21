import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { build } from 'esbuild';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function importTs(relPath) {
  const result = await build({
    entryPoints: [join(rootDir, relPath)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
}

const identity = await importTs('packages/shared/identity.ts');
const html = await importTs('packages/shared/html.ts');

test('identity normalizes equivalent JAV IDs and titles to identical workCode & editions', () => {
  assert.deepEqual(identity.identityFromId('snos-458-c'), {
    workCode: 'SNOS-458',
    editions: ['中文字幕'],
  });
  assert.deepEqual(identity.identityFromId('snos-458-chinese-subtitle'), {
    workCode: 'SNOS-458',
    editions: ['中文字幕'],
  });
  assert.deepEqual(identity.identityFromId('ipzz-961-uncensored-leak'), {
    workCode: 'IPZZ-961',
    editions: ['无码流出'],
  });
  assert.deepEqual(identity.identityFromTitle('[中文字幕] SNOS-458 标题测试'), {
    workCode: 'SNOS-458',
    editions: ['中文字幕'],
  });
  assert.deepEqual(identity.identityFromTitle('【無碼破解】 FC2 PPV 1234567 标题'), {
    workCode: 'FC2-PPV-1234567',
    editions: ['无码'],
  });
  assert.deepEqual(identity.identityFromId('not-a-code'), {
    workCode: '',
    editions: [],
  });
});

test('unpackPackedMedia decodes Dean Edwards payload in a single pass without eval', () => {
  const sample = `eval(function(p,a,c,k,e,d){return p}('0="1://2/3/4.5"',6,6,'source|https|cdn.example|v|playlist|m3u8'.split('|'),0,{}))`;
  const decoded = html.unpackPackedMedia(sample);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0], 'source="https://cdn.example/v/playlist.m3u8"');

  // Invalid radix is ignored safely
  const bad = `eval(function(p,a,c,k,e,d){return p}('0',99,1,'x'.split('|'),0,{}))`;
  assert.deepEqual(html.unpackPackedMedia(bad), []);
});

test('stripHiddenNodes removes hidden, display:none, script, and template nodes', () => {
  const { document } = parseHTML(`
    <div id="card">
      <span hidden>中文字幕</span>
      <span style="display: none">无码流出</span>
      <template><span>中文字幕</span></template>
      <script>const x = "中文字幕";</script>
      <span>HD</span>
    </div>
  `);
  const card = document.querySelector('#card');
  const cleaned = html.stripHiddenNodes(card);
  const text = [...cleaned.querySelectorAll('span')].map((el) => el.textContent.trim()).join(' ');
  assert.equal(text, 'HD');
  // Original node is untouched (template contents are inert in DOM queries)
  assert.equal(card.querySelectorAll('span').length, 3);
});

test('formatDuration and extractIsoDate normalize common site formats', () => {
  assert.equal(html.formatDuration(7265), '2:01:05');
  assert.equal(html.formatDuration('3605'), '1:00:05');
  assert.equal(html.formatDuration('时长 1:23:45'), '1:23:45');
  assert.equal(html.formatDuration(''), '');
  assert.equal(html.extractIsoDate('2026-12-10T08:00:00Z'), '2026-12-10');
  assert.equal(html.extractIsoDate('发布于 2025-04-02'), '2025-04-02');
  assert.equal(html.extractIsoDate('invalid'), '');
});

test('cleanPersonName strips trailing parenthesized alternate names', () => {
  assert.equal(html.cleanPersonName('金松季步 (金松季歩)'), '金松季步');
  assert.equal(html.cleanPersonName('Alice（アリス）'), 'Alice');
  assert.equal(html.cleanPersonName('  Bob  '), 'Bob');
});
