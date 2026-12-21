// SupJav adapter built on the shared JFox multi-source core.
// Features:
//   - Shared identityFromTitle, unpackPackedMedia, and probePlayableHls helpers
//   - Detail page 30s cache eliminates redundant detail() -> videos() double fetch
//   - Extracts `uploaded` ISO date when present in `.post-meta` / `time[datetime]`
//   - Parallel multi-server race (VAS, EVS, FST, LUC, VOE) with 12s deadline & segment probe

import { isHlsUrl, probePlayableHls } from '../packages/shared/hls';
import {
  cleanPersonName,
  createCategoryDirectory,
  extractIsoDate,
  parseMaxPage,
  unpackPackedMedia,
} from '../packages/shared/html';
import { identityFromTitle } from '../packages/shared/identity';
import { createPageClient, publicUrl } from '../packages/shared/http';
import { registerJavAdapter } from '../packages/shared/register';
import {
  makeCategoryFeed,
  makeFeed,
  makeRanking,
  type CardItem,
  type DetailChapter,
  type DetailTag,
  type DetailVariant,
  type ListPage,
  type ListRequest,
} from '../packages/shared/schema';

const BASE = __JFOX_SOURCE_BASE_URL__;
const ORIGIN = new URL(BASE).origin;
const HOST = new URL(BASE).hostname;
const ESCAPED_HOST = HOST.replace(/\./g, '\\.');

const ID_RE = /^[0-9]{1,12}$/;
const CARD_URL_RE = new RegExp(`^https:\\/\\/${ESCAPED_HOST}\\/(?:zh\\/)?([0-9]{1,12})\\.html$`);
const VARIANT_URL_RE = new RegExp(`^https:\\/\\/${ESCAPED_HOST}\\/zh\\/([0-9]{1,12})\\.html$`);
const DETAIL_TAXONOMY_RE = new RegExp(
  `^https:\\/\\/${ESCAPED_HOST}(\\/zh\\/(?:category|tag)\\/[a-zA-Z0-9_%+-]+(?:\\/[a-zA-Z0-9_%+-]+)?\\/?$)`,
);
const SEARCH_CATEGORY_RE = /^\/zh\/(?:category|tag)\/[a-zA-Z0-9_%+-]+(?:\/[a-zA-Z0-9_%+-]+)?\/?$/;
const EMBED_PATH_RE = /^\/(?:e|embed)\/[a-zA-Z0-9]{6,64}\/?$/;
const VOE_NEXT_PATH_RE = /^\/e\/[a-zA-Z0-9]{6,64}\/?$/;
const RESOLVER_ORIGIN = 'https://lk1.supremejav.com';
const LINES = ['VAS', 'EVS', 'FST', 'LUC', 'VOE'] as const;

const pages = createPageClient(BASE, 'SupJav', {
  notFoundSelector: '.e404',
  cacheTtlMs: 30_000,
  maxCacheEntries: 8,
});

const categoryDirectory = createCategoryDirectory(
  BASE,
  {
    home: '/zh',
    leaf: /^\/zh\/category\/[a-zA-Z0-9_%+-]+\/?$/,
    index: /^\/zh\/category\/?$/,
  },
  (ctx, path) => pages.getPage(ctx, path),
);

function validId(id: unknown): string {
  const value = String(id ?? '');
  if (!ID_RE.test(value)) throw Park.error('NOT_FOUND', '影片编号无效');
  return value;
}

function parseCards(doc: ParkDocument): CardItem[] {
  const items: CardItem[] = [];
  for (const card of doc.querySelectorAll('div.post')) {
    const a = card.querySelector('h3 a[href]');
    const img = card.querySelector('img.thumb');
    const match = a ? CARD_URL_RE.exec(a.getAttribute('href') ?? '') : null;
    const title = Park.html.text(a);
    const cover = img ? img.getAttribute('data-original') || img.getAttribute('src') || '' : '';
    if (!match || !title || !/^https:\/\//.test(cover) || items.some((i) => i.id === match[1])) continue;
    items.push({
      id: match[1],
      title,
      cover,
      coverAspect: 320 / 216,
      ...identityFromTitle(title),
    });
  }
  return items;
}

function parseVariants(doc: ParkDocument, id: string, title: string): DetailVariant[] {
  const code = identityFromTitle(title).workCode;
  if (!code) return [];
  const items: DetailVariant[] = [];
  for (const a of doc.querySelectorAll('a[href]')) {
    const match = VARIANT_URL_RE.exec(a.getAttribute('href') ?? '');
    const name = Park.html.text(a);
    const identity = identityFromTitle(name);
    if (!match || match[1] === id || identity.workCode !== code || items.some((item) => item.id === match[1])) continue;
    items.push({ id: match[1], title: name, ...identity });
  }
  return items;
}

async function listing(
  ctx: ParkPluginContext,
  path: string,
  req: ListRequest,
  params: Record<string, string | undefined> = {},
): Promise<ListPage> {
  const page = Math.max(1, Math.floor(Number(req.page) || 1));
  const target = path.replace(/\/$/, '') + (page > 1 ? `/page/${page}/` : '/');
  const { doc } = await pages.getPage(ctx, target, params);
  const totalPages = parseMaxPage(
    doc,
    page,
    '.pagination a[href], .wp-pagenavi a[href]',
    /\/page\/(\d+)(?:\/|[?#]|$)/,
  );
  return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
}

async function linePage(
  ctx: ParkPluginContext,
  url: string,
  options: Record<string, unknown> = {},
): Promise<{ ok: boolean; status: number; url: string; body: string; headers: Readonly<Record<string, string>> }> {
  const response = await ctx.http.request({ url, mode: 'native', timeout: 20_000, ...options });
  if (!response.ok || response.body.length > 4 * 1024 * 1024) {
    throw Park.error('UNSUPPORTED', '播放线路暂不可用');
  }
  return response;
}

async function resolveEmbed(ctx: ParkPluginContext, token: string): Promise<URL> {
  const resolver = `${RESOLVER_ORIGIN}/supjav.php?l=${token}`;
  const { body } = await linePage(ctx, resolver, { headers: { Referer: `${ORIGIN}/` } });
  const olid = /var\s+OLID\s*=\s*'([a-zA-Z0-9]{32,512})'\s*;\s*OLID\s*=\s*OLID\.split\(''\)\.reverse\(\)\.join\(''\)/.exec(
    body,
  );
  if (!olid || !/src="\?c='\s*\+\s*OLID/.test(body)) {
    throw Park.error('UNSUPPORTED', '播放线路暂不可用');
  }
  const reversed = olid[1].split('').reverse().join('');
  const jump = await ctx.http.request({
    url: `${RESOLVER_ORIGIN}/supjav.php?c=${reversed}`,
    mode: 'native',
    followRedirects: false,
    timeout: 20_000,
    headers: { Referer: resolver },
  });
  const target =
    jump.status >= 300 && jump.status < 400 ? publicUrl(jump.headers.location, resolver, EMBED_PATH_RE) : null;
  if (!target) throw Park.error('UNSUPPORTED', '播放线路暂不可用');
  return target;
}

function decodeVoeConfig(html: string): { source?: string } | null {
  const match = /<script type="application\/json">\s*(\["[^"<]{16,1048576}"\])\s*<\/script>/.exec(html);
  if (!match) return null;
  try {
    let value = (JSON.parse(match[1]) as string[])[0].replace(/[a-zA-Z]/g, (c) => {
      const base = c <= 'Z' ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
    });
    for (const mark of ['@$', '^^', '~@', '%?', '*~', '!!', '#&']) {
      value = value.split(mark).join('');
    }
    value = [...atob(value)].map((c) => String.fromCharCode(c.charCodeAt(0) - 3)).reverse().join('');
    return JSON.parse(atob(value)) as { source?: string };
  } catch {
    return null;
  }
}

async function resolveLine(ctx: ParkPluginContext, name: string, token: string): Promise<URL[]> {
  const embed = await resolveEmbed(ctx, token);
  const headers = { Referer: `${RESOLVER_ORIGIN}/` };

  if (name === 'VAS') {
    const response = await linePage(ctx, `${embed.origin}/api/stream`, {
      method: 'POST',
      readOnly: true,
      headers: { Referer: embed.href },
      json: { filecode: embed.pathname.split('/')[2], device: 'android', codecs: [] },
    });
    let data: { streaming_url?: unknown } | null = null;
    try {
      data = JSON.parse(response.body) as { streaming_url?: unknown };
    } catch {
      return [];
    }
    const url = publicUrl(data?.streaming_url, embed.href);
    return isHlsUrl(url) ? [url] : [];
  }

  let page = await linePage(ctx, embed.href, { headers });
  if (name === 'VOE') {
    let config = decodeVoeConfig(page.body);
    if (!config) {
      const next = [...page.body.matchAll(/window\.location\.href\s*=\s*'([^'\s]{1,512})'/g)]
        .map((m) => publicUrl(m[1], page.url, VOE_NEXT_PATH_RE))
        .find((u): u is URL => u !== null);
      if (!next) return [];
      page = await linePage(ctx, next.href, { headers });
      config = decodeVoeConfig(page.body);
    }
    const url = publicUrl(config?.source, page.url);
    return isHlsUrl(url) ? [url] : [];
  }

  // FST, EVS, LUC store packed player configs containing direct HLS manifest URLs.
  const urls: URL[] = [];
  for (const payload of unpackPackedMedia(page.body)) {
    for (const m of payload.matchAll(/https:\/\/[^'"\s\\]+?\.m3u8(?:\?[^'"\s\\]*)?/g)) {
      const parsed = publicUrl(m[0], page.url);
      if (isHlsUrl(parsed)) urls.push(parsed);
    }
  }
  return urls.slice(0, 4);
}

registerJavAdapter({
  key: 'supjav',
  name: 'SupJav',
  version: __JFOX_SOURCE_VERSION__,
  color: '#F59E0B',
  description: 'JAV 视频，支持热门、中文字幕、无码频道与多线路 HLS 播放',
  language: 'zh',
  homepage: ORIGIN,
  domains: __JFOX_SOURCE_DOMAINS__,
  network: { mode: 'browser', origin: ORIGIN, vpnHint: true },
  media: { mode: 'native', scope: 'session', origin: ORIGIN },
  imageHeaders: { Referer: `${ORIGIN}/` },
  linkPatterns: [`${ESCAPED_HOST}/(?:(?:zh|en|ja)/)?([0-9]{1,12})\\.html(?:[?#]|$)`],
  idPattern: '^[0-9]{1,12}$',
  idExample: '455086',
  defaultFeed: 'hot',
  feeds: [
    makeFeed('today-hot'),
    makeFeed('hot'),
    makeFeed('monthly-hot'),
    makeFeed('new'),
    makeFeed('chinese'),
    makeFeed('uncensored'),
    makeCategoryFeed(),
  ],
  rankings: [makeRanking('today-hot'), makeRanking('hot'), makeRanking('monthly-hot')],
  i18n: {
    'zh-Hant': {
      'JAV 视频，支持热门、中文字幕、无码频道与多线路 HLS 播放': 'JAV 影片，支援熱門、中文字幕、無碼頻道與多線路 HLS 播放',
    },
    en: {
      'JAV 视频，支持热门、中文字幕、无码频道与多线路 HLS 播放': 'JAV videos with popular feeds, subtitles and multi-server HLS playback',
    },
  },
  validId,

  async categoryOptions(ctx, req) {
    if (req.filter !== 'category') throw Park.error('CONFIG', '筛选参数无效');
    const rows = await categoryDirectory(ctx);
    return [{ value: '', label: '全部' }, ...rows];
  },

  async feed(ctx, key, req) {
    if (key === 'categories') {
      const category = String(req.options?.category ?? '');
      if (!category) return this.feed(ctx, 'hot', req);
      const rows = await categoryDirectory(ctx);
      if (!rows.some((row) => row.value === category)) {
        throw Park.error('CONFIG', '筛选参数无效');
      }
      return listing(ctx, category, req);
    }
    const routes: Record<string, [string, string?]> = {
      'today-hot': ['/zh/popular', 'day'],
      hot: ['/zh/popular', 'week'],
      'monthly-hot': ['/zh/popular', 'month'],
      new: ['/zh'],
      chinese: ['/zh/category/chinese-subtitles'],
      uncensored: ['/zh/category/uncensored-jav'],
    };
    const route = routes[key];
    if (!route) throw Park.error('CONFIG', '未知视频列表');
    return listing(ctx, route[0], req, route[1] ? { sort: route[1] } : {});
  },

  async search(ctx, req) {
    const category = req.filters?.category;
    if (typeof category === 'string' && SEARCH_CATEGORY_RE.test(category)) {
      return listing(ctx, category, req);
    }
    const keyword = String(req.keyword ?? '').trim();
    if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
    return listing(ctx, '/zh', req, { s: keyword });
  },

  async detail(ctx, rawId) {
    const id = validId(rawId);
    const { doc } = await pages.getPage(ctx, `/zh/${id}.html`, {}, { cache: true });
    const title = Park.html.text(doc.querySelector('.archive-title h1'));
    if (!title) throw Park.error('NOT_FOUND', '影片不存在');

    const img = doc.querySelector('.video-wrap img.img') ?? doc.querySelector('img.img');
    const actors: string[] = [];
    const actorTags: DetailTag[] = [];
    const studioTags: DetailTag[] = [];
    const genreTags: DetailTag[] = [];
    let studio = '';
    const pushUniqueTag = (bucket: DetailTag[], tag: DetailTag): void => {
      if (!bucket.some((item) => item.filters.category === tag.filters.category)) {
        bucket.push(tag);
      }
    };
    for (const a of doc.querySelectorAll('.post-meta .tags a[href], .post-meta .cats a[href]')) {
      const match = DETAIL_TAXONOMY_RE.exec(a.getAttribute('href') ?? '');
      const rawName = Park.html.text(a).trim();
      if (!match || !rawName) continue;
      if (match[1].includes('/category/cast/')) {
        const name = cleanPersonName(rawName);
        if (!actors.includes(name)) actors.push(name);
        pushUniqueTag(actorTags, { name, keyword: '', filters: { category: match[1] } });
      } else if (match[1].includes('/category/maker/')) {
        if (!studio) studio = rawName;
        pushUniqueTag(studioTags, { name: rawName, keyword: '', filters: { category: match[1] } });
      } else {
        pushUniqueTag(genreTags, { name: rawName, keyword: '', filters: { category: match[1] } });
      }
    }
    const tagGroups: Array<{ namespace: string; label: string; tags: DetailTag[] }> = [];
    if (genreTags.length) tagGroups.push({ namespace: 'genre', label: '类型', tags: genreTags });
    if (actorTags.length) tagGroups.push({ namespace: 'actor', label: '演员', tags: actorTags });
    if (studioTags.length) tagGroups.push({ namespace: 'studio', label: '片商', tags: studioTags });

    const editionTags = [...doc.querySelectorAll('.post-meta .cats a[href]')]
      .map((a) => a.getAttribute('href') ?? '')
      .join(' ');
    const uploaded =
      extractIsoDate(doc.querySelector('time[datetime]')?.getAttribute('datetime')) ||
      extractIsoDate(Park.html.text(doc.querySelector('.post-meta')));

    const parts = doc.querySelectorAll('.cd-server').length;
    const chapters: DetailChapter[] | null =
      parts > 1 ? Array.from({ length: Math.min(parts, 99) }, (_, i) => ({ id: String(i + 1), title: `CD ${i + 1}` })) : null;

    return {
      id,
      title,
      cover: img?.getAttribute('src') ?? '',
      coverAspect: 16 / 9,
      url: `${ORIGIN}/zh/${id}.html`,
      actors,
      authors: actors,
      ...(studio ? { studio } : {}),
      ...(uploaded ? { releaseDate: uploaded, uploaded } : {}),
      chapters,
      ...identityFromTitle(title, editionTags),
      variants: parseVariants(doc, id, title),
      tags: tagGroups,
      related: parseCards(doc).filter((item) => item.id !== id),
    };
  },

  async videos(ctx, rawId, episodeId = '_') {
    const id = validId(rawId);
    const { doc } = await pages.getPage(ctx, `/zh/${id}.html`, {}, { cache: true });
    const parts = [...doc.querySelectorAll('.cd-server')];
    const part = episodeId === '_' ? 1 : /^[1-9][0-9]?$/.test(String(episodeId)) ? Number(episodeId) : 0;
    const scope = parts.length ? parts[part - 1] : part === 1 ? doc : null;
    if (!scope) throw Park.error('NOT_FOUND', '影片不存在');

    const tokens = new Map<string, string>();
    for (const a of scope.querySelectorAll('a.btn-server[data-link]')) {
      const name = Park.html.text(a).trim();
      const token = a.getAttribute('data-link') ?? '';
      if ((LINES as readonly string[]).includes(name) && /^[a-zA-Z0-9]{32,512}$/.test(token) && !tokens.has(name)) {
        tokens.set(name, token);
      }
    }
    if (!tokens.size) throw Park.error('UNSUPPORTED', '此影片没有可解析的播放线路');

    const names = LINES.filter((name) => tokens.has(name));
    const found: string[][] = names.map(() => []);
    const tasks = names.map((name, idx) =>
      resolveLine(ctx, name, tokens.get(name)!)
        .then(
          (urls) => Promise.all(urls.map((url) => probePlayableHls(ctx, url.href).catch(() => null))),
          () => [] as Array<string | null>,
        )
        .then((results) => {
          found[idx] = results.filter((url): url is string => url !== null);
        }),
    );

    await Promise.race([Promise.all(tasks), new Promise((resolve) => setTimeout(resolve, 12_000))]);
    if (!found.some((list) => list.length > 0)) {
      await Promise.all(tasks);
    }

    const urls = [...new Set(found.flat())];
    if (!urls.length) throw Park.error('UNSUPPORTED', '播放线路暂不可用');
    const quality = Number(ctx.config.quality) || 1080;
    return urls.map((url, idx) => ({
      url,
      quality,
      format: 'hls' as const,
      preferred: idx === 0,
    }));
  },

  subscriptions: {
    dimensions: [
      { key: 'search', label: '搜索关键词', hint: '输入作品、作者或话题关键词' },
      { key: 'filter', label: '标签或作者筛选', hint: '从详情页标签菜单添加' },
      { key: 'code', label: '完整番号', hint: '请输入完整番号，例如 ABP-123' },
    ],
  },
});
