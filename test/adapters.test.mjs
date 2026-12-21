import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { loadBundle } from './mock-park.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));

function encodeVoe(obj) {
  const json = JSON.stringify(obj);
  const b1 = Buffer.from(json, 'utf8').toString('base64');
  const shifted = [...b1].reverse().map((c) => String.fromCharCode(c.charCodeAt(0) + 3)).join('');
  const b2 = Buffer.from(shifted, 'latin1').toString('base64');
  const rot13 = b2.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
  return rot13.slice(0, 6) + '@$' + rot13.slice(6, 12) + '!!' + rot13.slice(12);
}

test('jable: unified feeds, sorted search, metadata extraction, and detail->videos cache reuse', async () => {
  const listHtml = `
    <div class="video-img-box">
      <div class="img-box"><img data-src="https://assets-cdn.jable.tv/contents/videos_screenshots/1/1/preview.jpg" />
      <span class="label">1:58:20</span><span class="badge">中文字幕</span></div>
      <div class="detail"><h6><a href="https://jable.tv/videos/snos-458-c/">SNOS-458 测试作品</a></h6></div>
    </div>
    <div class="pagination"><a href="/hot/3/?sort_by=video_viewed_week">3</a></div>
  `;
  const detailHtml = `
    <html>
      <head>
        <meta property="og:image" content="https://assets-cdn.jable.tv/snos-458.jpg" />
        <meta property="og:video:release_date" content="2026-11-20" />
        <meta property="og:video:duration" content="7100" />
      </head>
      <body>
        <div class="video-info">
          <h4>SNOS-458 完整标题</h4>
          <div class="desc">简介内容</div>
          <div class="models"><a href="https://jable.tv/models/alice/">Alice</a></div>
          <div class="tags"><a href="https://jable.tv/tags/chinese-subtitle/">中文字幕</a></div>
        </div>
        ${listHtml.replace('snos-458-c', 'abp-123')}
        <script>var hlsUrl = 'https://cdn.example-jable.test/hls/snos-458/index.m3u8';</script>
      </body>
    </html>
  `;

  const { plugin, requests } = loadBundle('jable', {
    fetch: async (req) => {
      if (req.url.includes('/videos/snos-458-c/')) return { status: 200, body: detailHtml };
      return { status: 200, body: listHtml };
    },
  });

  const hot = await plugin.feed('hot', { page: 1 });
  assert.equal(hot.items.length, 1);
  assert.equal(hot.items[0].workCode, 'SNOS-458');
  assert.deepEqual(plain(hot.items[0].editions), ['中文字幕']);
  assert.equal(hot.totalPages, 3);
  assert.equal(hot.hasNext, true);

  await plugin.feed('chinese', { page: 1 });
  assert.match(requests.at(-1).url, /\/categories\/chinese-subtitle\/$/);

  await plugin.search({ keyword: 'SNOS', filters: { sort: 'video_viewed' } });
  assert.match(requests.at(-1).url, /\/search\/SNOS\/\?sort_by=video_viewed$/);

  const beforeDetail = requests.length;
  const detail = await plugin.detail('snos-458-c');
  assert.equal(detail.workCode, 'SNOS-458');
  assert.equal(detail.uploaded, '2026-11-20');
  assert.equal(detail.releaseDate, '2026-11-20');
  assert.equal(detail.duration, '1:58:20');
  assert.deepEqual(plain(detail.actors), ['Alice']);
  assert.deepEqual(plain(detail.authors), ['Alice']);
  assert.deepEqual(
    plain(detail.tags.find((g) => g.namespace === 'genre')?.tags.map((t) => t.name)),
    ['中文字幕'],
  );
  assert.deepEqual(
    plain(detail.tags.find((g) => g.namespace === 'actor')?.tags.map((t) => t.name)),
    ['Alice'],
  );
  assert.equal(detail.related.length, 1);

  const streams = await plugin.videos('snos-458-c');
  assert.equal(streams[0].url, 'https://cdn.example-jable.test/hls/snos-458/index.m3u8');
  assert.equal(requests.length - beforeDetail, 1, 'videos() must reuse cached detail page HTML');
});

test('missav: strips hidden badges, decodes packed HLS, and safely fetches Recombee related', async () => {
  const packed = `eval(function(p,a,c,k,e,d){return p}('0="1://2/3/4/5.6";7="1://2/3/8/9.6";',10,10,'source|https|surrit.example|id|1080p|video|m3u8|low|720p|video'.split('|'),0,{}))`;
  const listHtml = `
    <div class="thumbnail">
      <a class="text-secondary" href="https://missav.ai/cn/snos-458">SNOS-458 标题</a>
      <img data-src="https://fourhoi.com/snos-458/cover-t.jpg" />
      <span hidden>中文字幕</span>
      <span style="display: none">无码流出</span>
      <span>1:45:00</span>
    </div>
    <a href="/cn/today-hot?page=4">4</a>
  `;
  const detailHtml = `
    <html>
      <head>
        <meta property="og:title" content="SNOS-458 MissAV 标题" />
        <meta property="og:image" content="https://fourhoi.com/snos-458/cover-n.jpg" />
        <meta property="og:video:duration" content="6300" />
        <script src="https://missav.ai/build/assets/app.abc123.js"></script>
      </head>
      <body>
        <h1>SNOS-458 MissAV 标题</h1>
        <time datetime="2026-10-05T00:00:00Z"></time>
        <div class="space-y-2">
          <a href="https://missav.ai/cn/actresses/alice">Alice (アリス)</a>
          <a href="https://missav.ai/cn/directors/taro">Taro (タロウ)</a>
          <a href="https://missav.ai/cn/series/night-series">Night Series</a>
          <a href="https://missav.ai/cn/makers/s1">S1</a>
          <a href="https://missav.ai/cn/labels/s1-label">S1 Label</a>
          <a href="https://missav.ai/cn/genres/drama">Drama</a>
          <a href="https://missav.ai/cn/chinese-subtitle">中文字幕</a>
        </div>
        <script>${packed}</script>
      </body>
    </html>
  `;
  const appJs = `new n.ApiClient("missav-db","0123456789abcdef012345",{baseUri:"client-rapi.recombee.com"})`;
  let verifiedSign = false;

  const { plugin, requests } = loadBundle('missav', {
    config: { quality: '720' },
    fetch: async (req) => {
      if (req.url.includes('/build/assets/app.abc123.js')) return { status: 200, body: appJs };
      if (req.url.includes('recombee.com')) {
        const u = new URL(req.url);
        const sign = u.searchParams.get('frontend_sign');
        const unsigned = `${u.pathname}?frontend_timestamp=${u.searchParams.get('frontend_timestamp')}`;
        const expected = createHmac('sha1', '0123456789abcdef012345').update(unsigned).digest('hex');
        verifiedSign = sign === expected;
        return {
          status: 200,
          body: JSON.stringify({ recomms: [{ id: 'ipzz-100', values: { title_cn: '相似作品', duration: 3600 } }] }),
        };
      }
      if (req.url.includes('/cn/snos-458-chinese-subtitle')) return { status: 200, body: detailHtml };
      return { status: 200, body: listHtml };
    },
  });

  const hot = await plugin.feed('today-hot', { page: 1 });
  assert.equal(hot.items[0].workCode, 'SNOS-458');
  assert.equal(hot.items[0].cover, 'https://d.surrit.com/snos-458/cover-t.jpg');
  assert.deepEqual(plain(hot.items[0].editions), [], 'hidden subtitle/leak badges must be ignored');
  assert.equal(hot.totalPages, 4);

  const beforeDetail = requests.length;
  const detail = await plugin.detail('snos-458-chinese-subtitle');
  assert.equal(detail.workCode, 'SNOS-458');
  assert.equal(detail.cover, 'https://d.surrit.com/snos-458/cover-n.jpg');
  assert.deepEqual(plain(detail.editions), ['中文字幕']);
  assert.equal(detail.uploaded, '2026-10-05');
  assert.equal(detail.releaseDate, '2026-10-05');
  assert.deepEqual(plain(detail.actors), ['Alice']);
  assert.equal(detail.director, 'Taro');
  assert.equal(detail.series, 'Night Series');
  assert.equal(detail.studio, 'S1');
  assert.equal(detail.publisher, 'S1 Label');
  assert.deepEqual(
    plain(detail.tags.find((g) => g.namespace === 'genre')?.tags.map((t) => t.name)),
    ['Drama'],
  );
  assert.equal(detail.related.length, 1);
  assert.equal(detail.related[0].cover, 'https://d.surrit.com/ipzz-100/cover-t.jpg');
  assert.equal(verifiedSign, true, 'Recombee HMAC-SHA1 signature must match');
  assert.deepEqual(plain(detail.qualities), [1080, 720]);

  const streams = await plugin.videos('snos-458-chinese-subtitle');
  const preferred = streams.find((s) => s.preferred);
  assert.equal(preferred?.quality, 720);
  assert.deepEqual(plain(preferred?.headers), {
    Referer: 'https://missav.ai/',
    Origin: 'https://missav.ai',
  });
  // Detail fetched once; app.js + recombee fetched once; videos reused cached HTML
  assert.equal(requests.filter((r) => r.url.includes('/cn/snos-458-chinese-subtitle')).length, 1);
  assert.ok(requests.length - beforeDetail === 3);
});

test('av123: fixes inverted new/release feeds and falls back to second episode on error', async () => {
  const listHtml = `
    <div class="card">
      <img class="card__img" src="https://icdn.123av.me/cover.jpg" />
      <div class="card__title"><a href="/cn/v/snos-458-chinese-subtitle">SNOS-458 123AV 标题</a></div>
      <div class="card__dur">5400</div>
      <div class="card__badge">中文字幕</div>
    </div>
    <a href="/cn/recent?page=2">2</a>
  `;
  const episodes = JSON.stringify([
    { url: 'https://sadie-shop.site/e/dead_ep?poster=https%3A%2F%2Ficdn.123av.me%2Fp.jpg' },
    { url: 'https://sadie-shop.site/e/live_ep?poster=https%3A%2F%2Ficdn.123av.me%2Fp.jpg' },
  ])
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;');
  const detailHtml = `
    <h1>SNOS-458 详情</h1>
    <div class="watch__main" x-data="player(JSON.parse('${episodes}'))"></div>
    <div class="watch__info-row"><dt>时长</dt><dd>5400</dd></div>
    <div class="watch__info-row"><dt>发布日期</dt><dd>2026-12-01</dd></div>
    <div class="watch__info-row"><dt>演员</dt><dd><a href="/cn/actresses/alice">Alice</a></dd></div>
    <div class="watch__info-row"><dt>制作商</dt><dd><a href="/cn/makers/s1">S1</a></dd></div>
    <div class="watch__info-row"><dt>系列</dt><dd><a href="/cn/series/night">Night</a></dd></div>
    <div class="watch__info-row"><dt>导演</dt><dd><a href="/cn/directors/taro">Taro</a></dd></div>
    <div class="watch__info-row"><dt>类别</dt><dd><a href="/cn/genres/drama">剧情</a></dd></div>
    <div class="watch__info-row"><dt>标签</dt><dd><a href="/cn/tags/snos">SNOS</a></dd></div>
  `;

  const { plugin, requests } = loadBundle('av123', {
    fetch: async (req) => {
      if (req.url.includes('/stream?id=dead_ep')) return { status: 502, body: '' };
      if (req.url.includes('/stream?id=live_ep')) {
        return { status: 200, body: JSON.stringify({ media: { stream: 'https://cdn.123av.test/ok.m3u8' } }) };
      }
      if (req.url.includes('/cn/v/snos-458-chinese-subtitle')) return { status: 200, body: detailHtml };
      return { status: 200, body: listHtml };
    },
  });

  await plugin.feed('new', { page: 1 });
  assert.match(requests.at(-1).url, /\/cn\/recent$/);

  await plugin.feed('release', { page: 1 });
  assert.match(requests.at(-1).url, /\/cn\/new$/);

  await plugin.feed('today-hot', { page: 1 });
  assert.match(requests.at(-1).url, /\/cn\/hot$/);

  const detail = await plugin.detail('snos-458-chinese-subtitle');
  assert.equal(detail.workCode, 'SNOS-458');
  assert.deepEqual(plain(detail.editions), ['中文字幕']);
  assert.equal(detail.uploaded, '2026-12-01');
  assert.equal(detail.releaseDate, '2026-12-01');
  assert.equal(detail.duration, '1:30:00');
  assert.deepEqual(plain(detail.actors), ['Alice']);
  assert.deepEqual(plain(detail.authors), ['Alice']);
  assert.equal(detail.studio, 'S1');
  assert.equal(detail.series, 'Night');
  assert.equal(detail.director, 'Taro');
  assert.deepEqual(
    plain(detail.tags.find((g) => g.namespace === 'genre')?.tags.map((t) => t.name)),
    ['剧情'],
  );

  const streams = await plugin.videos('snos-458-chinese-subtitle');
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, 'https://cdn.123av.test/ok.m3u8');
});

test('supjav: handles soft-404, multi-CD chapters, OLID+VAS+VOE+FST, and probes live segments', async () => {
  const tokVas = 'a'.repeat(40);
  const tokVoe = 'b'.repeat(40);
  const tokFst = 'c'.repeat(40);
  const olid = 'Z'.repeat(32) + '1';
  const olidRev = olid.split('').reverse().join('');
  const voeEncoded = encodeVoe({ source: 'https://cdn-voe.example.test/live/index.m3u8' });
  const fstPacked = `eval(function(p,a,c,k,e,d){return p}('0="1://2/3/4.5"',6,6,'file|https|cdn-fst.example.test|dead|index|m3u8'.split('|'),0,{}))`;

  const detailHtml = `
    <div class="archive-title"><h1>[中文字幕] SNOS-458 SupJav 标题</h1></div>
    <div class="video-wrap"><img class="img" src="https://img.supjav.test/snos.jpg" /></div>
    <div class="post-meta">
      <time datetime="2026-09-12"></time>
      <div class="cats"><a href="https://supjav.com/zh/category/chinese-subtitles/">中文字幕</a><a href="https://supjav.com/zh/category/cast/alice/">Alice</a></div>
    </div>
    <div class="cd-server">
      <a class="btn-server" data-link="${tokVas}">VAS</a>
      <a class="btn-server" data-link="${tokVoe}">VOE</a>
      <a class="btn-server" data-link="${tokFst}">FST</a>
    </div>
    <div class="cd-server">
      <a class="btn-server" data-link="${tokVas}">VAS</a>
    </div>
  `;

  const { plugin } = loadBundle('supjav', {
    fetch: async (req) => {
      if (req.url.includes('/zh/999.html')) return { status: 200, body: '<div class="e404">Not found</div>' };
      if (req.url.includes('/zh/455086.html')) return { status: 200, body: detailHtml };
      if (req.url.includes('supjav.php?l=')) {
        const tag = req.url.includes(tokVas) ? 'vas' : req.url.includes(tokVoe) ? 'voe' : 'fst';
        return {
          status: 200,
          body: `var OLID = '${tag}${olid}'; OLID = OLID.split('').reverse().join(''); src="?c=' + OLID`,
        };
      }
      if (req.url.includes('supjav.php?c=' + olidRev + 'sav')) {
        return { status: 302, headers: { location: 'https://vas.example.test/e/file1234' } };
      }
      if (req.url.includes('supjav.php?c=' + olidRev + 'eov')) {
        return { status: 302, headers: { location: 'https://voe.example.test/e/voe12345' } };
      }
      if (req.url.includes('supjav.php?c=' + olidRev + 'tsf')) {
        return { status: 302, headers: { location: 'https://fst.example.test/e/fst12345' } };
      }
      if (req.url === 'https://vas.example.test/api/stream') {
        return { status: 200, body: JSON.stringify({ streaming_url: 'https://cdn-vas.example.test/master.m3u8' }) };
      }
      if (req.url === 'https://voe.example.test/e/voe12345') {
        return { status: 200, body: `<script type="application/json">["${voeEncoded}"]</script>` };
      }
      if (req.url === 'https://fst.example.test/e/fst12345') {
        return { status: 200, body: `<script>${fstPacked}</script>` };
      }
      if (req.url === 'https://cdn-vas.example.test/master.m3u8') {
        return { status: 200, body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nsub/index.m3u8' };
      }
      if (req.url === 'https://cdn-vas.example.test/sub/index.m3u8') {
        return { status: 200, body: '#EXTM3U\n#EXTINF:4,\nseg0.ts' };
      }
      if (req.url === 'https://cdn-vas.example.test/sub/seg0.ts') {
        return { status: 206, body: 'AAAA' };
      }
      if (req.url === 'https://cdn-voe.example.test/live/index.m3u8') {
        return { status: 200, body: '#EXTM3U\n#EXTINF:4,\nseg0.ts' };
      }
      if (req.url === 'https://cdn-voe.example.test/live/seg0.ts') {
        return { status: 200, body: 'AAAA' };
      }
      if (req.url === 'https://cdn-fst.example.test/dead/index.m3u8') {
        return { status: 200, body: '#EXTM3U\n#EXTINF:4,\nseg0.ts' };
      }
      if (req.url === 'https://cdn-fst.example.test/dead/seg0.ts') {
        return { status: 404, body: '' };
      }
      return { status: 404, body: '' };
    },
  });

  await assert.rejects(() => plugin.detail('999'), /影片不存在/);

  const detail = await plugin.detail('455086');
  assert.equal(detail.workCode, 'SNOS-458');
  assert.deepEqual(plain(detail.editions), ['中文字幕']);
  assert.equal(detail.uploaded, '2026-09-12');
  assert.equal(detail.releaseDate, '2026-09-12');
  assert.deepEqual(plain(detail.actors), ['Alice']);
  assert.deepEqual(plain(detail.authors), ['Alice']);
  assert.deepEqual(
    plain(detail.tags.find((g) => g.namespace === 'actor')?.tags.map((t) => t.name)),
    ['Alice'],
  );
  assert.deepEqual(
    plain(detail.tags.find((g) => g.namespace === 'genre')?.tags.map((t) => t.name)),
    ['中文字幕'],
  );
  assert.deepEqual(plain(detail.chapters), [
    { id: '1', title: 'CD 1' },
    { id: '2', title: 'CD 2' },
  ]);

  const streams = await plugin.videos('455086', '1');
  assert.deepEqual(
    plain(streams.map((s) => s.url)),
    [
      'https://cdn-vas.example.test/master.m3u8',
      'https://cdn-voe.example.test/live/index.m3u8',
    ],
  );
  assert.equal(streams[0].preferred, true);
  assert.equal(streams[1].preferred, false);
});

test('cross-source alignment: all 4 plugins emit identical workCode and edition label for SNOS-458', async () => {
  const jable = loadBundle('jable', {
    fetch: async () => ({
      status: 200,
      body: `<div class="video-img-box"><div class="img-box"><img data-src="https://a.test/1.jpg"/><span class="badge">中文字幕</span></div><div class="detail"><a href="https://jable.tv/videos/snos-458-c/">SNOS-458</a></div></div>`,
    }),
  });
  const missav = loadBundle('missav', {
    fetch: async () => ({
      status: 200,
      body: `<div class="thumbnail"><a class="text-secondary" href="https://missav.ai/cn/snos-458-chinese-subtitle">SNOS-458</a><img data-src="https://a.test/1.jpg"/></div>`,
    }),
  });
  const av123 = loadBundle('av123', {
    fetch: async () => ({
      status: 200,
      body: `<div class="card"><img class="card__img" src="https://a.test/1.jpg"/><div class="card__title"><a href="/cn/v/snos-458-chinese-subtitle">SNOS-458</a></div></div>`,
    }),
  });
  const supjav = loadBundle('supjav', {
    fetch: async () => ({
      status: 200,
      body: `<div class="post"><img class="thumb" data-original="https://a.test/1.jpg"/><h3><a href="https://supjav.com/zh/123.html">[中文字幕] SNOS-458 标题</a></h3></div>`,
    }),
  });

  const results = await Promise.all([
    jable.plugin.feed('hot', {}),
    missav.plugin.feed('hot', {}),
    av123.plugin.feed('hot', {}),
    supjav.plugin.feed('hot', {}),
  ]);

  for (const page of results) {
    assert.equal(page.items[0].workCode, 'SNOS-458');
    assert.ok(page.items[0].editions.includes('中文字幕'));
  }
});

test('categoryOptions caps gracefully at 500 items for av123 and missav', async () => {
  const av123Html = Array.from({ length: 550 }, (_, i) => `<a href="/cn/genres/genre-${i}">分类${i}</a>`).join('');
  const av123 = loadBundle('av123', {
    fetch: async () => ({ status: 200, body: av123Html }),
  });
  const av123Opts = await av123.plugin.filterOptions({
    scope: 'feed',
    feed: 'categories',
    filter: 'category',
    values: {},
  });
  assert.equal(av123Opts.length, 500);
  assert.equal(av123Opts[0].value, '');

  const missavHtml = Array.from({ length: 550 }, (_, i) => `<a href="https://missav.ai/cn/genres/g-${i}">类型${i}</a>`).join('');
  const missav = loadBundle('missav', {
    fetch: async () => ({ status: 200, body: missavHtml }),
  });
  const missavOpts = await missav.plugin.filterOptions({
    scope: 'feed',
    feed: 'categories',
    filter: 'category',
    values: {},
  });
  assert.equal(missavOpts.length, 500);
  assert.equal(missavOpts[0].value, '');
});

test('search passes sort filter through on taxonomy category pages for jable, missav and av123', async () => {
  const seen = { jable: '', missav: '', av123: '' };
  const jable = loadBundle('jable', {
    fetch: async (req) => {
      seen.jable = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await jable.plugin.search({
    keyword: '',
    filters: { category: '/models/abc123/', sort: 'video_viewed' },
  });
  assert.match(seen.jable, /\/models\/abc123\/\?sort_by=video_viewed/);

  const missav = loadBundle('missav', {
    fetch: async (req) => {
      seen.missav = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await missav.plugin.search({
    keyword: '',
    filters: { category: '/cn/actresses/test-person', sort: 'saved' },
  });
  assert.match(seen.missav, /\/cn\/actresses\/test-person\?sort=saved/);

  const av123 = loadBundle('av123', {
    fetch: async (req) => {
      seen.av123 = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await av123.plugin.search({
    keyword: '',
    filters: { category: '/cn/actresses/test-person', sort: 'hot' },
  });
  assert.match(seen.av123, /\/cn\/actresses\/test-person\?sort=hot/);
});

test('missav and av123 honor language setting (cn default, en, ja)', async () => {
  const missavSeen = [];
  const missavEn = loadBundle('missav', {
    config: { language: 'en' },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      missavSeen.push(url);
      if (url.includes('/en/snos-458')) {
        return {
          status: 200,
          body: `<html><head><meta property="og:title" content="SNOS-458 English Title" /><meta property="og:image" content="https://d.surrit.com/snos-458/cover-n.jpg" /></head><body><h1>SNOS-458 English Title</h1></body></html>`,
        };
      }
      return {
        status: 200,
        body: `<div class="thumbnail"><a class="text-secondary" href="https://missav.ai/en/snos-458">SNOS-458 English</a><img data-src="https://d.surrit.com/snos-458/cover-t.jpg" /></div>`,
      };
    },
  });
  const mFeed = await missavEn.plugin.feed('today-hot', {});
  assert.match(missavSeen[0], /\/en\/today-hot$/);
  assert.equal(mFeed.items[0].id, 'snos-458');
  const mDetail = await missavEn.plugin.detail('snos-458');
  assert.match(mDetail.url, /\/en\/snos-458$/);

  const av123Seen = [];
  const av123En = loadBundle('av123', {
    config: { language: 'en' },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      av123Seen.push(url);
      if (url.includes('/en/v/snos-458')) {
        return {
          status: 200,
          body: `<h1>SNOS-458 — English Title</h1>
            <div class="watch__info-row"><dt>Duration</dt><dd>1:30:00</dd></div>
            <div class="watch__info-row"><dt>Release date</dt><dd>2026-12-01</dd></div>
            <div class="watch__info-row"><dt>Cast</dt><dd><a href="/en/actresses/alice">Alice</a></dd></div>
            <div class="watch__info-row"><dt>Maker</dt><dd><a href="/en/makers/s1">S1</a></dd></div>
            <div class="watch__info-row"><dt>Genres</dt><dd><a href="/en/genres/drama">Drama</a></dd></div>`,
        };
      }
      return {
        status: 200,
        body: `<div class="card"><img class="card__img" src="https://icdn.123av.me/cover.jpg" /><div class="card__title"><a href="/en/v/snos-458">SNOS-458 English</a></div></div>`,
      };
    },
  });
  await av123En.plugin.feed('hot', {});
  assert.match(av123Seen[0], /\/en\/hot$/);
  const aDetailEn = await av123En.plugin.detail('snos-458');
  assert.equal(aDetailEn.duration, '1:30:00');
  assert.equal(aDetailEn.releaseDate, '2026-12-01');
  assert.equal(aDetailEn.studio, 'S1');
  assert.deepEqual(plain(aDetailEn.actors), ['Alice']);
  assert.match(aDetailEn.url, /\/en\/v\/snos-458$/);

  const av123Ja = loadBundle('av123', {
    config: { language: 'ja' },
    fetch: async () => ({
      status: 200,
      body: `<h1>SNOS-458 — 日本語タイトル</h1>
        <div class="watch__info-row"><dt>再生時間</dt><dd>2:00:00</dd></div>
        <div class="watch__info-row"><dt>発売日</dt><dd>2026-12-02</dd></div>
        <div class="watch__info-row"><dt>出演者</dt><dd><a href="/ja/actresses/alice">アリス</a></dd></div>
        <div class="watch__info-row"><dt>メーカー</dt><dd><a href="/ja/makers/s1">S1</a></dd></div>`,
    }),
  });
  const aDetailJa = await av123Ja.plugin.detail('snos-458');
  assert.equal(aDetailJa.duration, '2:00:00');
  assert.equal(aDetailJa.releaseDate, '2026-12-02');
  assert.equal(aDetailJa.studio, 'S1');
  assert.deepEqual(plain(aDetailJa.actors), ['アリス']);
  assert.match(aDetailJa.url, /\/ja\/v\/snos-458$/);
});

test('missav and av123 rewrite stored /cn/ category paths to active language', async () => {
  const seen = { missavEn: '', missavJa: '', av123En: '', av123Ja: '' };

  const missavEn = loadBundle('missav', {
    config: { language: 'en' },
    fetch: async (req) => {
      seen.missavEn = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await missavEn.plugin.search({ keyword: '', filters: { category: '/cn/actresses/test-person', sort: 'saved' } });
  assert.match(seen.missavEn, /\/en\/actresses\/test-person\?sort=saved/);

  const missavJa = loadBundle('missav', {
    config: { language: 'ja' },
    fetch: async (req) => {
      seen.missavJa = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await missavJa.plugin.search({ keyword: '', filters: { category: '/dm12/cn/actresses/test-person' } });
  assert.match(seen.missavJa, /\/dm12\/ja\/actresses\/test-person$/);

  const av123En = loadBundle('av123', {
    config: { language: 'en' },
    fetch: async (req) => {
      seen.av123En = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await av123En.plugin.search({ keyword: '', filters: { category: '/cn/actresses/test-person', sort: 'hot' } });
  assert.match(seen.av123En, /\/en\/actresses\/test-person\?sort=hot/);

  const av123Ja = loadBundle('av123', {
    config: { language: 'ja' },
    fetch: async (req) => {
      seen.av123Ja = typeof req === 'string' ? req : req.url;
      return { status: 200, body: '' };
    },
  });
  await av123Ja.plugin.search({ keyword: '', filters: { category: '/cn/actresses/test-person' } });
  assert.match(seen.av123Ja, /\/ja\/actresses\/test-person$/);
});

test('missav: categoryOptions follows genre pagination across multiple pages', async () => {
  const { plugin, requests } = loadBundle('missav', {
    config: { language: 'cn' },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      if (url.includes('page=2')) {
        return {
          status: 200,
          body: `<a href="https://missav.ai/cn/genres/office">办公室</a>`,
        };
      }
      return {
        status: 200,
        body: `
          <a href="https://missav.ai/cn/genres/drama">剧情</a>
          <a href="https://missav.ai/cn/genres?page=2">2</a>
        `,
      };
    },
  });
  const opts = await plugin.filterOptions({ scope: 'feed', feed: 'categories', filter: 'category', values: {} });
  assert.deepEqual(
    plain(opts.map((item) => item.label)),
    ['全部', '剧情', '办公室'],
  );
  assert.equal(requests.filter((r) => r.url.includes('/cn/genres')).length, 2);
});

test('av123, missav, and jable: dynamic maker/actor filterOptions and actresses ranking board', async () => {
  const av123MakerHtml = `
    <div class="mgrid">
      <a class="mcard" href="/cn/makers/s1-number-one-style">
        <span class="mcard__name">S1 NO.1 STYLE</span>
        <span class="mcard__meta">9,117个视频</span>
      </a>
      <a class="mcard" href="/cn/makers/baltan">
        <span class="mcard__name">Baltan&lt;ﾊﾞﾙﾀﾝ&gt;</span>
        <span class="mcard__meta">120个视频</span>
      </a>
    </div>
  `;
  const av123ActressHtml = `
    <div class="agrid">
      <div class="actress">
        <a class="actress__avatar" href="/ja/actresses/shinoda-yu" style="background-image:url('https://icdn.123av.me/images/actresses/1008785.jpg?v2')"></a>
        <div class="actress__detail">
          <a class="actress__name" href="/ja/actresses/shinoda-yu">篠田ﾕｳ (Shinoda Yu)</a>
          <a class="actress__meta" href="/ja/actresses/shinoda-yu"><span>3,190</span></a>
        </div>
      </div>
    </div>
    <a href="/ja/actresses?sort=views&amp;page=3">3</a>
  `;
  const av123Seen = [];
  const av123 = loadBundle('av123', {
    config: { language: 'cn' },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      av123Seen.push(url);
      if (url.includes('/makers')) return { status: 200, body: av123MakerHtml };
      return { status: 200, body: av123ActressHtml };
    },
  });
  const makers = await av123.plugin.filterOptions({ scope: 'search', filter: 'maker', values: {} });
  assert.deepEqual(plain(makers), [
    { value: '/cn/makers/s1-number-one-style', label: 'S1 NO.1 STYLE' },
    { value: '/cn/makers/baltan', label: 'Baltan' },
  ]);
  const makerSearch = await av123.plugin.filterOptions({ scope: 'search', filter: 'maker', keyword: 'S1', values: {} });
  assert.equal(makerSearch[0].value, '/cn/makers/s1-number-one-style');
  assert.match(av123Seen.at(-1), /\/cn\/makers\?q=S1$/);

  const actors = await av123.plugin.filterOptions({ scope: 'search', filter: 'actor', values: {} });
  assert.deepEqual(plain(actors), [{ value: '/cn/actresses/shinoda-yu', label: '篠田ユウ' }]);
  assert.ok(av123Seen.some((u) => /\/ja\/actresses\?sort=views$/.test(u)));
  assert.ok(av123Seen.some((u) => /\/ja\/actresses\?sort=views&page=3$/.test(u)));

  const av123Rank = await av123.plugin.ranking('actresses', { page: 1, options: { sort: 'count' } });
  assert.equal(av123Rank.items.length, 1);
  assert.equal(av123Rank.items[0].kind, 'actress');
  assert.equal(av123Rank.items[0].name, '篠田ユウ');
  assert.equal(av123Rank.items[0].avatar, 'https://icdn.123av.me/images/actresses/1008785.jpg?v2');
  assert.equal(av123Rank.items[0].subtitle, '3190');
  assert.equal(av123Rank.items[0].url, 'https://123av.com/cn/actresses/shinoda-yu');
  assert.equal(av123Rank.hasNext, true);
  assert.equal(av123Rank.totalPages, 3);

  const missav = loadBundle('missav', {
    config: { language: 'cn' },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      if (url.includes('/makers')) {
        return { status: 200, body: `<a href="https://missav.ai/cn/makers/moodyz">MOODYZ</a>` };
      }
      return {
        status: 200,
        body: `
          <div>
            <a href="https://missav.ai/cn/actresses/yui-hatano">
              <img data-src="https://fourhoi.com/actress/yui.jpg" alt="波多野結衣" />
              <h4>波多野結衣</h4>
              <span>1200 部影片</span>
            </a>
          </div>
          <a href="/cn/actresses?page=2">2</a>
        `,
      };
    },
  });
  const mMakers = await missav.plugin.filterOptions({ scope: 'search', filter: 'maker', values: {} });
  assert.deepEqual(plain(mMakers), [{ value: '/cn/makers/moodyz', label: 'MOODYZ' }]);
  const mRank = await missav.plugin.ranking('actresses', { page: 1, options: {} });
  assert.equal(mRank.items[0].name, '波多野結衣');
  assert.equal(mRank.items[0].avatar, 'https://d.surrit.com/actress/yui.jpg');
  assert.equal(mRank.items[0].subtitle, '1200');
  assert.equal(mRank.hasNext, true);

  const jable = loadBundle('jable', {
    fetch: async () => ({
      status: 200,
      body: `
        <div class="video-img-box">
          <a href="https://jable.tv/models/yui-hatano/">
            <img data-src="https://assets-cdn.jable.tv/models/yui.jpg" />
            <h6 class="title">波多野結衣</h6>
            <span>500 部影片</span>
          </a>
        </div>
        <div class="pagination"><a href="/models/2/">2</a></div>
      `,
    }),
  });
  const jActors = await jable.plugin.filterOptions({ scope: 'search', filter: 'actor', values: {} });
  assert.deepEqual(plain(jActors), [{ value: '/models/yui-hatano/', label: '波多野結衣' }]);
  const jRank = await jable.plugin.ranking('actresses', { page: 1, options: {} });
  assert.equal(jRank.items[0].name, '波多野結衣');
  assert.equal(jRank.items[0].subtitle, '500');
  assert.equal(jRank.hasNext, true);
});

test('missav: parses localized actress work counts without mistaking debut years', async () => {
  const missav = loadBundle('missav', {
    config: { language: 'cn' },
    fetch: async () => ({
      status: 200,
      body: `
        <div class="grid">
          <div>
            <a href="https://missav.ai/cn/actresses/a1">
              <img data-src="https://fourhoi.com/actress/a1.jpg" alt="波多野结衣" />
              <h4>波多野结衣</h4>
              <span>2008 出道</span>
              <p>5,750 影片</p>
            </a>
          </div>
          <div>
            <a href="https://missav.ai/cn/actresses/a2">
              <img data-src="https://fourhoi.com/actress/a2.jpg" alt="大槻响" />
              <h4>大槻响</h4>
              <p>3634 个视频</p>
            </a>
          </div>
          <div>
            <a href="https://missav.ai/cn/actresses/a3">
              <img data-src="https://fourhoi.com/actress/a3.jpg" alt="筱田优" />
              <h4>筱田优</h4>
              <p>2970 部影片</p>
            </a>
          </div>
          <div>
            <a href="https://missav.ai/cn/actresses/a4">
              <img data-src="https://fourhoi.com/actress/a4.jpg" alt="大槻ひびき" />
              <h4>大槻ひびき</h4>
              <p>1,688 動画</p>
            </a>
          </div>
          <div>
            <a href="https://missav.ai/cn/actresses/a5">
              <img data-src="https://fourhoi.com/actress/a5.jpg" alt="Hasumi Claire" />
              <h4>Hasumi Claire</h4>
              <span>2012 debut</span>
              <p>2,378 videos</p>
            </a>
          </div>
          <div>
            <a href="https://missav.ai/cn/actresses/a6">
              <img data-src="https://fourhoi.com/actress/a6.jpg" alt="Only Debut" />
              <h4>Only Debut</h4>
              <span>2015 出道</span>
            </a>
          </div>
        </div>
      `,
    }),
  });
  const rank = await missav.plugin.ranking('actresses', { page: 1, options: {} });
  assert.deepEqual(
    plain(rank.items.map((it) => [it.name, it.subtitle ?? null])),
    [
      ['波多野结衣', '5750'],
      ['大槻响', '3634'],
      ['筱田优', '2970'],
      ['大槻ひびき', '1688'],
      ['Hasumi Claire', '2378'],
      ['Only Debut', null],
    ],
  );
});

test('missav: categoryOptions does not double-fetch genres index and tolerates partial page failure', async () => {
  const seen = [];
  const missav = loadBundle('missav', {
    config: { language: 'cn' },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      seen.push(url);
      if (url.includes('page=2')) {
        return { status: 500, body: 'boom' };
      }
      if (url.includes('page=3')) {
        return {
          status: 200,
          body: `<a href="/cn/genres/drama">剧情</a>`,
        };
      }
      return {
        status: 200,
        body: `
          <a href="/cn/genres">全部类型</a>
          <a href="/cn/genres/action">动作</a>
          <a href="/cn/genres?page=2">2</a>
          <a href="/cn/genres?page=3">3</a>
        `,
      };
    },
  });
  const options = await missav.plugin.filterOptions({ scope: 'feed', feed: 'categories', filter: 'category', values: {} });
  assert.equal(seen.filter((u) => /\/cn\/genres\/?$/.test(u)).length, 1, 'home genres page must be fetched only once');
  assert.ok(options.some((o) => o.label === '动作'));
  assert.ok(options.some((o) => o.label === '剧情'));
});
