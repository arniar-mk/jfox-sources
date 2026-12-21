// 123AV adapter built on the shared JFox multi-source core.
// Features:
//   - Canonical feed mapping: `new` (最近更新) -> /cn/recent, `release` (最新上市) -> /cn/new
//   - Adds unified `today-hot` and uses reliable `/cn/hot` as `defaultFeed`
//   - `recommended` gracefully falls back to `/cn/hot` when rec2 config is unavailable
//   - Detail page 30s cache eliminates redundant detail() -> videos() double fetch
//   - `videos()` tries ALL valid episodes in order instead of only episodes[0]
//   - `detail()` does not fail if a metadata-only page has zero playable episodes

import { isHlsUrl } from '../packages/shared/hls';
import { cleanDirectoryName, cleanPersonName, formatDuration, parseMaxPage, unpackLiteral } from '../packages/shared/html';
import { identityFromId } from '../packages/shared/identity';
import { createPageClient, publicUrl } from '../packages/shared/http';
import { registerJavAdapter } from '../packages/shared/register';
import {
  DEFAULT_LANGUAGE_SETTING,
  DEFAULT_QUALITY_SETTING,
  makeCategoryFeed,
  makeFeed,
  makeRanking,
  type ActressRankingItem,
  type CardItem,
  type DetailTag,
  type DetailVariant,
  type FeedOptionChoice,
  type ListPage,
  type ListRequest,
} from '../packages/shared/schema';

type SiteLang = 'cn' | 'en' | 'ja';
function siteLang(ctx: ParkPluginContext): SiteLang {
  const value = String(ctx.config.language ?? '').toLowerCase();
  return value === 'en' || value === 'ja' ? value : 'cn';
}
function localizePath(path: string, lang: SiteLang): string {
  return path.replace(/^\/(?:cn|en|ja)(?=\/)/, `/${lang}`);
}

const BASE = __JFOX_SOURCE_BASE_URL__;
const ORIGIN = new URL(BASE).origin;
const HOST = new URL(BASE).hostname;
const ESCAPED_HOST = HOST.replace(/\./g, '\\.');

const ID_RE = /^[a-z0-9][a-z0-9_-]{1,120}$/;
const CARD_PATH_RE = /^\/(?:cn|en|ja)\/v\/([a-z0-9][a-z0-9_-]{1,120})(?:[?#]|$)/;
const SEARCH_CATEGORY_RE = /^\/(?:cn|en|ja)\/(?:genres|actresses|makers|series|directors|labels|tags)\/[a-z0-9_%+-]+$/i;
const GENRE_PATH_RE = /^\/(?:cn|en|ja)\/genres\/([a-z0-9-]{1,100})$/;
const MAKER_PATH_RE = /^\/(?:cn|en|ja)\/makers\/[a-z0-9_%+-]+$/i;
const ACTRESS_PATH_RE = /^\/(?:cn|en|ja)\/actresses\/[a-z0-9_%+-]+$/i;
const AVATAR_STYLE_RE = /url\(\s*['"]?(https?:\/\/[^'")]+)['"]?\s*\)/i;
const EPISODE_URL_RE = /^https:\/\/sadie-shop\.site\/e\/([a-z0-9_]+)(?:\?[^\s#]*)?$/i;
const SEARCH_SORTS = new Set(['relevant', 'release_date', 'recent', 'hot', 'today', 'week', 'month']);

const pages = createPageClient(BASE, '123AV', { cacheTtlMs: 30_000, maxCacheEntries: 8 });
const DIR_CACHE_TTL_MS = 5 * 60_000;
const makerDirCache = new Map<SiteLang, { at: number; items: FeedOptionChoice[] }>();
const actorDirCache = new Map<SiteLang, { at: number; items: FeedOptionChoice[] }>();

function parseMakers(doc: ParkDocument, lang: SiteLang): FeedOptionChoice[] {
  const out: FeedOptionChoice[] = [];
  const seen = new Set<string>();
  for (const a of doc.querySelectorAll('a.mcard[href]')) {
    const rawHref = (a.getAttribute('href') ?? '').split(/[?#]/)[0] ?? '';
    if (!MAKER_PATH_RE.test(rawHref)) continue;
    const path = localizePath(rawHref, lang);
    const label = cleanDirectoryName(Park.html.text(a.querySelector('.mcard__name')) || Park.html.text(a));
    if (!label || seen.has(path)) continue;
    seen.add(path);
    out.push({ value: path, label });
  }
  return out;
}

function parseActresses(doc: ParkDocument, lang: SiteLang): Array<ActressRankingItem & { path: string }> {
  const out: Array<ActressRankingItem & { path: string }> = [];
  const seen = new Set<string>();
  for (const card of doc.querySelectorAll('.actress')) {
    const nameLink = card.querySelector('a.actress__name[href]');
    const rawHref = (nameLink?.getAttribute('href') ?? '').split(/[?#]/)[0] ?? '';
    if (!ACTRESS_PATH_RE.test(rawHref)) continue;
    const path = localizePath(rawHref, lang);
    const name = cleanPersonName(Park.html.text(nameLink));
    if (!name || seen.has(path)) continue;
    seen.add(path);
    const avatarLink = card.querySelector('a.actress__avatar');
    const styleMatch = AVATAR_STYLE_RE.exec(avatarLink?.getAttribute('style') ?? '');
    const img = card.querySelector('img');
    const rawAvatar = styleMatch?.[1] || img?.getAttribute('data-src') || img?.getAttribute('src') || '';
    const avatar = publicUrl(rawAvatar, BASE)?.href;
    const metaText = Park.html.text(card.querySelector('a.actress__meta'));
    const countMatch = /\b(\d[\d,]*)\b/.exec(metaText);
    const subtitle = countMatch ? countMatch[1].replace(/,/g, '') : undefined;
    out.push({
      kind: 'actress',
      name,
      ...(avatar ? { avatar } : {}),
      ...(subtitle ? { subtitle } : {}),
      url: `${ORIGIN}${path}`,
      path,
    });
  }
  return out;
}

async function av123Feed(ctx: ParkPluginContext, key: string, req: ListRequest): Promise<ListPage> {
  const lang = siteLang(ctx);
  if (key === 'categories') {
    const category = String(req.options?.category ?? '');
    if (category && !/^[a-z0-9-]{1,100}$/.test(category)) throw Park.error('CONFIG', '分类无效');
    return listing(ctx, category ? `/${lang}/genres/${category}` : `/${lang}/recent`, req);
  }
  if (key === 'recommended') return recommendations(ctx, req);
  // Align with canonical JFox feed meanings.
  const routes: Record<string, string> = {
    'today-hot': `/${lang}/hot`,
    hot: `/${lang}/hot`,
    new: `/${lang}/recent`,
    release: `/${lang}/new`,
  };
  const path = routes[key];
  if (!path) throw Park.error('CONFIG', '未知视频列表');
  return listing(ctx, path, req);
}

let recConfig: { key: string; user: string } | null = null;
let recUser: string | null = null;
let recPages = new Map<number, string>();

function validId(id: unknown): string {
  const value = String(id ?? '').toLowerCase();
  if (!ID_RE.test(value)) throw Park.error('NOT_FOUND', '影片编号无效');
  return value;
}

function parseCards(doc: ParkDocument): CardItem[] {
  const items: CardItem[] = [];
  for (const card of doc.querySelectorAll('.card')) {
    const a = card.querySelector('.card__title a[href]');
    const img = card.querySelector('img.card__img');
    const match = a ? CARD_PATH_RE.exec(a.getAttribute('href') ?? '') : null;
    const title = Park.html.text(a);
    const cover = publicUrl(img?.getAttribute('src'), BASE)?.href ?? '';
    if (!match || !title || items.some((i) => i.id === match[1])) continue;
    const duration = formatDuration(Park.html.text(card.querySelector('.card__dur')));
    const badge = Park.html.text(card.querySelector('.card__badge'));
    items.push({
      id: match[1],
      title,
      cover,
      coverAspect: 16 / 9,
      ...(duration ? { duration } : {}),
      ...identityFromId(match[1], badge),
    });
  }
  return items;
}

function parseVariants(doc: ParkDocument, id: string): DetailVariant[] {
  const code = identityFromId(id).workCode;
  if (!code) return [];
  const items: DetailVariant[] = [];
  for (const a of doc.querySelectorAll('a[href]')) {
    let url: URL;
    try {
      url = new URL(a.getAttribute('href') ?? '', BASE);
    } catch {
      continue;
    }
    const match = /^\/(?:cn|en|ja)\/v\/([a-z0-9][a-z0-9_-]{1,120})$/.exec(url.pathname);
    if (
      url.origin !== ORIGIN ||
      url.search ||
      url.hash ||
      !match ||
      match[1] === id ||
      items.some((item) => item.id === match[1])
    ) {
      continue;
    }
    const label = a.classList.contains('watch__version') ? Park.html.text(a) : '';
    const identity = identityFromId(match[1], label);
    if (identity.workCode === code) {
      items.push({
        id: match[1],
        title: Park.html.text(a) || match[1].toUpperCase(),
        ...identity,
      });
    }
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
  const { doc } = await pages.getPage(ctx, path, {
    ...params,
    ...(page > 1 ? { page: String(page) } : {}),
  });
  const totalPages = parseMaxPage(doc, page, 'a[href]', /[?&]page=(\d+)(?:&|$)/);
  return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
}

function parseEpisodes(doc: ParkDocument): Array<{ url: string }> {
  const node = doc.querySelector('.watch__main[x-data]');
  const match = node
    ? /^player\(JSON\.parse\('((?:\\.|[^'\\])*)'\)/.exec(node.getAttribute('x-data') ?? '')
    : null;
  if (!match) return [];
  let data: unknown;
  try {
    data = JSON.parse(unpackLiteral(match[1]));
  } catch {
    return [];
  }
  if (!Array.isArray(data) || data.length > 100) return [];
  return data.filter(
    (entry): entry is { url: string } =>
      Boolean(entry) && typeof (entry as { url?: unknown }).url === 'string' && EPISODE_URL_RE.test((entry as { url: string }).url),
  );
}

async function recPost(
  ctx: ParkPluginContext,
  key: string,
  path: string,
  json: Record<string, unknown>,
): Promise<{ recomms?: unknown[]; recomm_id?: string } | null> {
  const ua = 'Mozilla/5.0';
  const timestamp = String(Math.floor(Date.now() / 1000));
  let hash = 0;
  for (const ch of key + timestamp + ua) {
    hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
  }
  try {
    const response = await ctx.http.post('https://rec2.123av.com' + path, {
      mode: 'native',
      headers: { 'User-Agent': ua },
      params: { timestamp, signature: (hash >>> 0).toString(16) },
      json,
    });
    if (!response.ok || response.body.length > 1024 * 1024) return null;
    return JSON.parse(response.body) as { recomms?: unknown[]; recomm_id?: string };
  } catch {
    return null;
  }
}

async function recItems(data: { recomms?: unknown[] }, lang: SiteLang = 'cn'): Promise<CardItem[]> {
  const entries = Array.isArray(data.recomms) ? data.recomms.slice(0, 100) : [];
  const valid = entries.filter(
    (item): item is { code: string; title_cn?: string; title_en?: string; title_ja?: string; duration?: number | string } =>
      Boolean(item) &&
      typeof (item as { code?: unknown }).code === 'string' &&
      ID_RE.test((item as { code: string }).code.toLowerCase()),
  );
  if (!valid.length) return [];
  const hashes = await Park.crypto.md5Hex(valid.map((item) => item.code.toLowerCase()));
  return valid.map((item, idx) => {
    const id = item.code.toLowerCase();
    const duration = formatDuration(item.duration);
    const localized = lang === 'en' ? item.title_en : lang === 'ja' ? item.title_ja : item.title_cn;
    return {
      id,
      title: localized ? `${item.code} — ${localized}` : item.code,
      ...identityFromId(id),
      cover: `https://icdn.123av.me/img2/s360/${hashes[idx].slice(0, 2)}/${id}/cover.jpg`,
      coverAspect: 16 / 9,
      ...(duration ? { duration } : {}),
    };
  });
}

async function loadRelatedItems(ctx: ParkPluginContext, doc: ParkDocument, id: string, lang: SiteLang): Promise<CardItem[]> {
  const node = doc.querySelector('[x-data^="recommendation("]');
  const config = node?.getAttribute('x-data') ?? '';
  const key = /\bkey:\s*'([a-f0-9-]{36})'/.exec(config);
  if (!key || !config.includes("base: 'https://rec2.123av.com'") || !config.includes("scenario: 'watch-similar'")) {
    return [];
  }
  if (!recUser) recUser = await Park.crypto.uuid();
  const data = await recPost(ctx, key[1], `/items/${encodeURIComponent(id)}/items`, {
    count: 12,
    target_user: recUser,
    included_properties: ['code', 'title_cn', 'title_en', 'title_ja', 'duration'],
  });
  return data ? (await recItems(data, lang)).filter((item) => item.id !== id) : [];
}

async function recommendations(ctx: ParkPluginContext, req: ListRequest): Promise<ListPage> {
  const lang = siteLang(ctx);
  const page = Math.max(1, Math.floor(Number(req.page) || 1));
  if (page === 1 || !recConfig) {
    const { doc } = await pages.getPage(ctx, `/${lang}`);
    const node = doc.querySelector('[x-data^="recSections("]');
    const config = node?.getAttribute('x-data') ?? '';
    const key = /\bkey:\s*'([a-f0-9-]{36})'/.exec(config);
    if (!key || !config.includes("base: 'https://rec2.123av.com'")) {
      return listing(ctx, `/${lang}/hot`, req);
    }
    recConfig = { key: key[1], user: await Park.crypto.uuid() };
    recPages = new Map();
  }
  const previous = page > 1 ? recPages.get(page - 1) : undefined;
  if (page > 1 && !previous) {
    throw Park.error('CONFIG', '请刷新推荐列表后重试');
  }
  const path = previous ? `/next/items/${encodeURIComponent(previous)}` : `/users/${recConfig.user}/items`;
  const data = await recPost(
    ctx,
    recConfig.key,
    path,
    previous
      ? { count: 12 }
      : { count: 12, scenario: 'home-recommended', included_properties: ['code', 'title_cn', 'title_en', 'title_ja', 'duration'] },
  );
  if (!data) {
    if (page === 1) return listing(ctx, `/${lang}/hot`, req);
    throw Park.error('HTTP', '推荐列表暂不可用');
  }
  const items = await recItems(data, lang);
  const cursor = typeof data.recomm_id === 'string' && /^[a-f0-9]{16,128}$/.test(data.recomm_id) ? data.recomm_id : '';
  if (cursor) recPages.set(page, cursor);
  if (recPages.size > 100) {
    const oldest = recPages.keys().next().value;
    if (oldest !== undefined) recPages.delete(oldest);
  }
  return { items, page, hasNext: items.length > 0 && Boolean(cursor) };
}

registerJavAdapter({
  key: 'av123',
  name: '123AV',
  version: __JFOX_SOURCE_VERSION__,
  color: '#EF4444',
  description: 'JAV 视频，支持推荐、热门、排序搜索与多线路 HLS 播放',
  language: 'zh-Hans',
  homepage: ORIGIN,
  domains: __JFOX_SOURCE_DOMAINS__,
  network: { mode: 'browser', origin: ORIGIN, vpnHint: true },
  media: { mode: 'native', scope: 'session', origin: 'https://sadie-shop.site' },
  imageHeaders: { Referer: `${ORIGIN}/` },
  linkPatterns: [`${ESCAPED_HOST}/(?:en|cn|tw|ja|ko|th|ms|id|fil|hi|vi|de|fr)/v/([a-z0-9][a-z0-9_-]{1,120})(?:[/?#]|$)`],
  idPattern: '^[a-z0-9][a-z0-9_-]{1,120}$',
  idExample: 'ipzz-964',
  defaultFeed: 'hot',
  feeds: [
    makeFeed('today-hot'),
    makeFeed('hot'),
    makeFeed('new'),
    makeFeed('release'),
    makeFeed('recommended'),
    makeCategoryFeed(),
  ],
  rankings: [
    makeRanking('today-hot'),
    makeRanking('hot'),
    {
      key: 'actresses',
      kind: 'actress',
      label: '女演员',
      category: 'jav',
      section: 'site',
      metric: '站内排行',
      options: [
        {
          key: 'sort',
          label: '排序',
          type: 'select',
          default: 'views',
          values: [
            { value: 'views', label: '热门' },
            { value: 'count', label: '作品数' },
          ],
        },
        { key: 'q', label: '搜索', type: 'text', default: '' },
      ],
    },
  ],
  settings: [...DEFAULT_QUALITY_SETTING, DEFAULT_LANGUAGE_SETTING],
  searchFilters: [
    {
      key: 'sort',
      label: '排序',
      default: 'relevant',
      values: [
        { value: 'relevant', label: '相关度' },
        { value: 'release_date', label: '发行日期' },
        { value: 'recent', label: '最近添加' },
        { value: 'hot', label: '热门' },
        { value: 'today', label: '今天' },
        { value: 'week', label: '本周' },
        { value: 'month', label: '本月' },
      ],
    },
    { key: 'maker', label: '厂商', type: 'select', default: '', dynamic: true, values: [] },
    { key: 'actor', label: '演员', type: 'select', default: '', dynamic: true, values: [] },
  ],
  i18n: {
    'zh-Hant': {
      'JAV 视频，支持推荐、热门、排序搜索与多线路 HLS 播放': 'JAV 影片，支援推薦、熱門、排序搜尋與多線路 HLS 播放',
    },
    en: {
      'JAV 视频，支持推荐、热门、排序搜索与多线路 HLS 播放': 'JAV videos with recommendations, popular feeds, sorted search and HLS playback',
    },
    es: {
      'JAV 视频，支持推荐、热门、排序搜索与多线路 HLS 播放': 'Videos JAV con recomendaciones, tendencias, búsqueda ordenada y reproducción HLS',
    },
  },
  validId,

  async categoryOptions(ctx, req) {
    const lang = siteLang(ctx);
    if (req.scope === 'search' && req.filter === 'maker') {
      const keyword = typeof req.keyword === 'string' ? req.keyword.trim() : '';
      if (keyword) {
        const { doc } = await pages.getPage(ctx, `/${lang}/makers`, { q: keyword });
        return parseMakers(doc, lang).slice(0, 60);
      }
      const cached = makerDirCache.get(lang);
      if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) return cached.items;
      const items: FeedOptionChoice[] = [];
      const seen = new Set<string>();
      const first = await pages.getPage(ctx, `/${lang}/makers`, { sort: 'count' });
      const collect = (doc: ParkDocument) => {
        for (const item of parseMakers(doc, lang)) {
          if (seen.has(item.value) || items.length >= 240) continue;
          seen.add(item.value);
          items.push(item);
        }
      };
      collect(first.doc);
      const totalPages = Math.min(parseMaxPage(first.doc, 1, 'a[href]', /[?&]page=(\d+)(?:&|$)/), 4);
      if (totalPages >= 2 && items.length < 240) {
        const rest = await Promise.all(
          Array.from({ length: totalPages - 1 }, (_, i) =>
            pages
              .getPage(ctx, `/${lang}/makers`, { sort: 'count', page: String(i + 2) })
              .then((res) => res.doc)
              .catch(() => null),
          ),
        );
        for (const doc of rest) {
          if (doc && items.length < 240) collect(doc);
        }
      }
      if (items.length) makerDirCache.set(lang, { at: Date.now(), items });
      return items;
    }
    if (req.scope === 'search' && req.filter === 'actor') {
      // 123AV serves romanized names on /cn/actresses and Kanji/Kana on /ja/actresses.
      const scrapeLang: SiteLang = lang === 'en' ? 'en' : 'ja';
      const keyword = typeof req.keyword === 'string' ? req.keyword.trim() : '';
      if (keyword) {
        const { doc } = await pages.getPage(ctx, `/${scrapeLang}/actresses`, { q: keyword });
        return parseActresses(doc, lang).slice(0, 60).map((item) => ({ value: item.path, label: item.name }));
      }
      const cached = actorDirCache.get(lang);
      if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) return cached.items;
      const items: FeedOptionChoice[] = [];
      const seen = new Set<string>();
      const first = await pages.getPage(ctx, `/${scrapeLang}/actresses`, { sort: 'views' });
      const collect = (doc: ParkDocument) => {
        for (const item of parseActresses(doc, lang)) {
          if (seen.has(item.path) || items.length >= 120) continue;
          seen.add(item.path);
          items.push({ value: item.path, label: item.name });
        }
      };
      collect(first.doc);
      const totalPages = Math.min(parseMaxPage(first.doc, 1, 'a[href]', /[?&]page=(\d+)(?:&|$)/), 5);
      if (totalPages >= 2 && items.length < 120) {
        const rest = await Promise.all(
          Array.from({ length: totalPages - 1 }, (_, i) =>
            pages
              .getPage(ctx, `/${scrapeLang}/actresses`, { sort: 'views', page: String(i + 2) })
              .then((res) => res.doc)
              .catch(() => null),
          ),
        );
        for (const doc of rest) {
          if (doc && items.length < 120) collect(doc);
        }
      }
      if (items.length) actorDirCache.set(lang, { at: Date.now(), items });
      return items;
    }
    if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') return [];
    const { doc } = await pages.getPage(ctx, `/${lang}/genres`);
    const options = [{ value: '', label: '全部' }];
    const seen = new Set<string>();
    for (const a of doc.querySelectorAll('a[href]')) {
      const match = GENRE_PATH_RE.exec(a.getAttribute('href') ?? '');
      const label = Park.html.text(a).replace(/\s+[\d,]+$/, '').trim();
      if (!match || !label || seen.has(match[1])) continue;
      seen.add(match[1]);
      options.push({ value: match[1], label });
      if (options.length >= 500) break;
    }
    if (!seen.size) throw Park.error('PARSE', '未找到分类');
    return options;
  },

  async ranking(ctx, board, req) {
    if (board === 'actresses') {
      const lang = siteLang(ctx);
      const scrapeLang: SiteLang = lang === 'en' ? 'en' : 'ja';
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const opts = (req.options && typeof req.options === 'object' ? req.options : {}) as Record<string, unknown>;
      const sort = opts.sort === 'count' ? 'count' : 'views';
      const q = typeof opts.q === 'string' ? opts.q.trim() : '';
      const { doc } = await pages.getPage(ctx, `/${scrapeLang}/actresses`, {
        sort,
        ...(q ? { q } : {}),
        ...(page > 1 ? { page: String(page) } : {}),
      });
      const items = parseActresses(doc, lang).map(({ path: _path, ...rest }) => {
        void _path;
        return rest;
      });
      const totalPages = parseMaxPage(doc, page, 'a[href]', /[?&]page=(\d+)(?:&|$)/);
      return { items, page, totalPages, hasNext: page < totalPages };
    }
    return av123Feed(ctx, board, req as ListRequest);
  },

  async feed(ctx, key, req) {
    return av123Feed(ctx, key, req);
  },

  async search(ctx, req) {
    const lang = siteLang(ctx);
    const category = req.filters?.category;
    if (typeof category === 'string' && SEARCH_CATEGORY_RE.test(category)) {
      const catSort = typeof req.filters?.sort === 'string' ? req.filters.sort : '';
      if (catSort && !SEARCH_SORTS.has(catSort)) throw Park.error('CONFIG', '筛选参数无效');
      return listing(ctx, localizePath(category, lang), req, catSort && catSort !== 'relevant' ? { sort: catSort } : {});
    }
    const keyword = String(req.keyword ?? '').trim();
    if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
    const sort = String(req.filters?.sort ?? 'relevant');
    if (!SEARCH_SORTS.has(sort)) throw Park.error('CONFIG', '筛选参数无效');
    return listing(ctx, `/${lang}/search`, req, { keyword, sort });
  },

  async detail(ctx, rawId) {
    const id = validId(rawId);
    const lang = siteLang(ctx);
    const { doc } = await pages.getPage(ctx, `/${lang}/v/${id}`, {}, { cache: true });
    const title = Park.html.text(doc.querySelector('h1'));
    if (!title) throw Park.error('NOT_FOUND', '影片不存在');

    const firstEpisode = parseEpisodes(doc)[0];
    const poster = firstEpisode ? /[?&]poster=([^&]+)/.exec(firstEpisode.url) : null;
    let rawCover = '';
    try {
      rawCover = poster ? decodeURIComponent(poster[1]) : '';
    } catch {
      rawCover = '';
    }
    const cover =
      publicUrl(rawCover, BASE)?.href ||
      publicUrl(doc.querySelector('meta[property="og:image"]')?.getAttribute('content'), BASE)?.href ||
      '';

    const identity = identityFromId(id);
    const codePrefix = identity.workCode ? identity.workCode.split('-')[0]?.toUpperCase() ?? '' : '';
    const actors: string[] = [];
    const actorTags: DetailTag[] = [];
    const seriesTags: DetailTag[] = [];
    const directorTags: DetailTag[] = [];
    const studioTags: DetailTag[] = [];
    const genreTags: DetailTag[] = [];
    let series = '';
    let director = '';
    let studio = '';
    let publisher = '';
    let duration = '';
    let uploaded = '';
    const pushUniqueTag = (bucket: DetailTag[], tag: DetailTag): void => {
      if (!bucket.some((item) => item.name === tag.name && item.filters.category === tag.filters.category)) {
        bucket.push(tag);
      }
    };
    for (const row of doc.querySelectorAll('.watch__info-row')) {
      const name = Park.html.text(row.querySelector('dt')).trim();
      const value = Park.html.text(row.querySelector('dd')).trim();
      if (name === '时长' || name === 'Duration' || name === '再生時間') duration = formatDuration(value) || value;
      if (name === '发布日期' || name === 'Release date' || name === '発売日') uploaded = value;
      const links = [...row.querySelectorAll('a[href]')];
      let matchedLink = false;
      for (const a of links) {
        const path = a.getAttribute('href') ?? '';
        const rawLabel = Park.html.text(a).trim();
        if (!SEARCH_CATEGORY_RE.test(path) || !rawLabel) continue;
        const kindMatch = /^\/(?:cn|en|ja)\/(actresses|makers|labels|series|directors|genres|tags)\//.exec(path);
        if (!kindMatch) continue;
        matchedLink = true;
        const kind = kindMatch[1];
        if (kind === 'actresses') {
          const clean = cleanPersonName(rawLabel);
          if (!actors.includes(clean)) actors.push(clean);
          pushUniqueTag(actorTags, { name: clean, keyword: '', filters: { category: path } });
        } else if (kind === 'makers') {
          if (!studio) studio = rawLabel;
          pushUniqueTag(studioTags, { name: rawLabel, keyword: '', filters: { category: path } });
        } else if (kind === 'labels') {
          if (!publisher) publisher = rawLabel;
        } else if (kind === 'series') {
          if (!series) series = rawLabel;
          pushUniqueTag(seriesTags, { name: rawLabel, keyword: '', filters: { category: path } });
        } else if (kind === 'directors') {
          const clean = cleanPersonName(rawLabel);
          if (!director) director = clean;
          pushUniqueTag(directorTags, { name: clean, keyword: '', filters: { category: path } });
        } else if (kind === 'genres') {
          pushUniqueTag(genreTags, { name: rawLabel, keyword: '', filters: { category: path } });
        } else if (kind === 'tags') {
          if (!codePrefix || rawLabel.toUpperCase() !== codePrefix) {
            pushUniqueTag(genreTags, { name: rawLabel, keyword: '', filters: { category: path } });
          }
        }
      }
      if (!matchedLink && value && value !== '-' && !/^n\/?a$/i.test(value)) {
        if ((name === '导演' || name === 'Director' || name === '監督') && !director) director = cleanPersonName(value);
        else if ((name === '系列' || name === 'Series' || name === 'シリーズ') && !series) series = value;
        else if ((name === '制作商' || name === 'Maker' || name === 'メーカー') && !studio) studio = value;
        else if ((name === '发行商' || name === 'Label' || name === 'レーベル') && !publisher) publisher = value;
      }
    }
    if (!studio && publisher) studio = publisher;
    const tagGroups: Array<{ namespace: string; label: string; tags: DetailTag[] }> = [];
    if (genreTags.length) tagGroups.push({ namespace: 'genre', label: '类型', tags: genreTags });
    if (actorTags.length) tagGroups.push({ namespace: 'actor', label: '演员', tags: actorTags });
    if (seriesTags.length) tagGroups.push({ namespace: 'series', label: '系列', tags: seriesTags });
    if (directorTags.length) tagGroups.push({ namespace: 'director', label: '导演', tags: directorTags });
    if (studioTags.length) tagGroups.push({ namespace: 'studio', label: '片商', tags: studioTags });

    return {
      id,
      title,
      cover,
      coverAspect: 16 / 9,
      url: `${ORIGIN}/${lang}/v/${id}`,
      actors,
      authors: actors,
      ...(series ? { series } : {}),
      ...(director ? { director } : {}),
      ...(studio ? { studio } : {}),
      ...(publisher ? { publisher } : {}),
      ...(duration ? { duration } : {}),
      ...(uploaded ? { releaseDate: uploaded, uploaded } : {}),
      ...identity,
      variants: parseVariants(doc, id),
      description: Park.html.text(doc.querySelector('.watch__desc-text')),
      tags: tagGroups,
      related: await loadRelatedItems(ctx, doc, id, lang),
    };
  },

  async videos(ctx, rawId) {
    const id = validId(rawId);
    const lang = siteLang(ctx);
    const { doc } = await pages.getPage(ctx, `/${lang}/v/${id}`, {}, { cache: true });
    const episodes = parseEpisodes(doc);
    if (!episodes.length) throw Park.error('UNSUPPORTED', '播放线路暂不可用');

    const streamOrigin = 'https://sadie-shop.site';
    const quality = Number(ctx.config.quality) || 1080;

    for (const episode of episodes) {
      const tokenMatch = EPISODE_URL_RE.exec(episode.url);
      if (!tokenMatch) continue;
      const token = tokenMatch[1];
      const referer = `${streamOrigin}/e/${token}`;
      try {
        const response = await ctx.http.get(`${streamOrigin}/stream`, {
          mode: 'native',
          params: { id: token },
          headers: { Referer: referer },
        });
        if (!response.ok || response.body.length > 1024 * 1024) continue;
        const data = JSON.parse(response.body) as { media?: { stream?: unknown } };
        const parsedStream = publicUrl(data?.media?.stream, streamOrigin);
        if (!isHlsUrl(parsedStream)) continue;
        return [
          {
            url: parsedStream.href,
            quality,
            label: '原画',
            format: 'hls',
            preferred: true,
            headers: { Referer: referer, Origin: streamOrigin },
          },
        ];
      } catch {
        // Try the next declared episode mirror.
      }
    }

    throw Park.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
  },

  subscriptions: {
    dimensions: [
      { key: 'search', label: '搜索关键词', hint: '输入作品、作者或话题关键词' },
      { key: 'filter', label: '标签或作者筛选', hint: '从详情页标签菜单添加' },
      { key: 'code', label: '完整番号', hint: '请输入完整番号，例如 ABP-123' },
      { key: 'series', label: '站点系列', hint: '请使用详情页的系列链接' },
    ],
    seriesPattern: '^/(?:cn|en|ja)/series/[a-z0-9_%+-]+$',
  },
});
