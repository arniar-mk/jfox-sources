// MissAV adapter built on the shared JFox multi-source core.
// Features:
//   - Unified canonical feed keys + dedicated `chinese` (中文字幕) & `uncensored` (无码) feeds
//   - Shared pure-JS packer decoder (zero eval) and hidden-node badge stripping
//   - Detail page 30s cache eliminates redundant detail() -> videos() double fetch
//   - Resolves `related` directly inside detail() safely (never breaks detail() if Recombee fails)

import { hmacSha1Hex, selectPreferredQuality } from '../packages/shared/hls';
import {
  cleanDirectoryName,
  cleanPersonName,
  createCategoryDirectory,
  extractIsoDate,
  formatDuration,
  parseMaxPage,
  stripHiddenNodes,
  unpackPackedMedia,
} from '../packages/shared/html';
import { identityFromId } from '../packages/shared/identity';
import { createPageClient } from '../packages/shared/http';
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
  return path.replace(/^(\/(?:dm\d*\/)?)(?:cn|en|ja)(?=\/)/, `$1${lang}`);
}

const BASE = __JFOX_SOURCE_BASE_URL__;
const ORIGIN = new URL(BASE).origin;
const HOST = new URL(BASE).hostname;
const ESCAPED_HOST = HOST.replace(/\./g, '\\.');

const ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
const CARD_HREF_RE = /\/(?:dm\d*\/)?(?:(?:cn|en|ja)\/)?([a-z0-9][a-z0-9-]{1,120})(?:[?#]|$)/;
const VARIANT_PATH_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/([a-z0-9][a-z0-9-]{1,120})$/;
const SEARCH_CATEGORY_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/(?:genres|actresses|makers|series|directors|labels)\/[^?#]+$/;
const DETAIL_TAXONOMY_RE = new RegExp(
  `^https:\\/\\/${ESCAPED_HOST}(\\/(?:dm\\d*\\/)?(?:cn|en|ja)\\/(genres|actresses|makers|series|directors|labels)\\/[^?#]+)$`,
);
const APP_SCRIPT_RE = new RegExp(`^https:\\/\\/${ESCAPED_HOST}\\/build\\/assets\\/app\\.[a-z0-9]+\\.js$`);
const SEARCH_SORTS = new Set(['released_at', 'published_at', 'saved']);

const pages = createPageClient(BASE, 'MissAV', { cacheTtlMs: 30_000, maxCacheEntries: 8 });
const makeCategoryDir = (lang: SiteLang) =>
  createCategoryDirectory(
    BASE,
    {
      home: `/${lang}/genres`,
      leaf: /^\/(?:dm\d*\/)?(?:cn|en|ja)\/genres\/[^/?#]+\/?$/,
      maxPages: 6,
      pagePattern: /[?&]page=(\d+)/,
      cacheTtlMs: 5 * 60_000,
    },
    (ctx, path, params) => pages.getPage(ctx, path, params),
  );
const categoryDirectories: Record<SiteLang, ReturnType<typeof createCategoryDirectory>> = {
  cn: makeCategoryDir('cn'),
  en: makeCategoryDir('en'),
  ja: makeCategoryDir('ja'),
};
const MAKER_LEAF_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/makers\/[^/?#]+\/?$/;
const ACTRESS_LEAF_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/actresses\/[^/?#]+\/?$/;
const DIR_CACHE_TTL_MS = 5 * 60_000;
const makerDirCache = new Map<SiteLang, { at: number; items: FeedOptionChoice[] }>();
const actorDirCache = new Map<SiteLang, { at: number; items: FeedOptionChoice[] }>();

function parseMissavMakers(doc: ParkDocument, lang: SiteLang): FeedOptionChoice[] {
  const out: FeedOptionChoice[] = [];
  const seen = new Set<string>();
  for (const a of doc.querySelectorAll('a[href]')) {
    let url: URL;
    try {
      url = new URL(a.getAttribute('href') ?? '', BASE);
    } catch {
      continue;
    }
    if (url.origin !== ORIGIN || url.search || url.hash || !MAKER_LEAF_RE.test(url.pathname)) continue;
    const path = localizePath(url.pathname.replace(/\/$/, ''), lang);
    const label = cleanDirectoryName(Park.html.text(a));
    if (!label || label.length > 120 || seen.has(path)) continue;
    seen.add(path);
    out.push({ value: path, label });
  }
  return out;
}

const ACTRESS_COUNT_RE =
  /(\d[\d,]*)\s*(?:部影片|支影片|條影片|条影片|个影片|個影片|个视频|個視頻|影片|视频|視頻|作品|動画|ビデオ|部|本|件|videos?)/i;
const ACTRESS_DEBUT_RE = /(?:出道|debut|デビュー|年)/i;

function parseMissavActresses(doc: ParkDocument, lang: SiteLang): Array<ActressRankingItem & { path: string }> {
  const out: Array<ActressRankingItem & { path: string }> = [];
  const seen = new Set<string>();
  const extract = (scope: ParkElement, link: ParkElement): void => {
    let url: URL;
    try {
      url = new URL(link.getAttribute('href') ?? '', BASE);
    } catch {
      return;
    }
    if (url.origin !== ORIGIN || !ACTRESS_LEAF_RE.test(url.pathname)) return;
    const path = localizePath(url.pathname.replace(/\/$/, ''), lang);
    if (seen.has(path)) return;
    const heading = scope.querySelector('h4') ?? scope.querySelector('h3');
    const rawName = Park.html.text(heading) || Park.html.text(link) || scope.querySelector('img')?.getAttribute('alt') || '';
    const cleanedRaw = rawName
      .replace(
        /\s+\d[\d,]*\s*(?:部影片|支影片|條影片|条影片|个影片|個影片|个视频|個視頻|影片|视频|視頻|作品|動画|ビデオ|部|本|件|videos?)$/i,
        '',
      )
      .trim();
    const name = cleanPersonName(cleanedRaw);
    if (!name || /^\d+$/.test(name) || name.length > 100) return;
    const img = scope.querySelector('img');
    const rawCover = normalizeCoverUrl(img?.getAttribute('data-src') || img?.getAttribute('src') || '');
    const avatar = /^https:\/\//.test(rawCover) ? rawCover : undefined;
    const cardText = Park.html.text(scope);
    const countMatch = ACTRESS_COUNT_RE.exec(cardText);
    let subtitle = countMatch ? countMatch[1].replace(/,/g, '') : undefined;
    if (!subtitle) {
      for (const el of scope.querySelectorAll('p, span')) {
        const txt = Park.html.text(el).trim();
        if (!txt || txt === name || ACTRESS_DEBUT_RE.test(txt)) continue;
        const m = /^(\d[\d,]*)\s+[^\d]{1,12}$/.exec(txt);
        if (m) {
          subtitle = m[1].replace(/,/g, '');
          break;
        }
      }
    }
    seen.add(path);
    out.push({
      kind: 'actress',
      name,
      ...(avatar ? { avatar } : {}),
      ...(subtitle ? { subtitle } : {}),
      url: `${ORIGIN}${path}`,
      path,
    });
  };
  for (const card of doc.querySelectorAll('.grid > div, li, article, .thumbnail')) {
    const matches: Array<{ path: string; link: ParkElement }> = [];
    const localSeen = new Set<string>();
    for (const a of card.querySelectorAll('a[href]')) {
      let url: URL;
      try {
        url = new URL(a.getAttribute('href') ?? '', BASE);
      } catch {
        continue;
      }
      if (url.origin !== ORIGIN || !ACTRESS_LEAF_RE.test(url.pathname)) continue;
      const p = localizePath(url.pathname.replace(/\/$/, ''), lang);
      if (!localSeen.has(p)) {
        localSeen.add(p);
        matches.push({ path: p, link: a });
      }
    }
    if (matches.length === 1) extract(card, matches[0].link);
  }
  for (const a of doc.querySelectorAll('a[href]')) {
    extract(a, a);
  }
  return out;
}

async function missavFeed(ctx: ParkPluginContext, key: string, req: ListRequest): Promise<ListPage> {
  const lang = siteLang(ctx);
  if (key === 'categories') {
    const category = String(req.options?.category ?? '');
    if (!category) return missavFeed(ctx, 'today-hot', req);
    const localizedCategory = localizePath(category, lang);
    const rows = await categoryDirectories[lang](ctx);
    if (!rows.some((row) => row.value === localizedCategory)) {
      throw Park.error('CONFIG', '筛选参数无效');
    }
    return listing(ctx, localizedCategory, req);
  }
  const routes: Record<string, string> = {
    'today-hot': `/${lang}/today-hot`,
    hot: `/${lang}/weekly-hot`,
    new: `/${lang}/new`,
    release: `/${lang}/release`,
    chinese: `/${lang}/chinese-subtitle`,
    uncensored: `/${lang}/uncensored-leak`,
  };
  const path = routes[key];
  if (!path) throw Park.error('CONFIG', '未知视频列表');
  return listing(ctx, path, req);
}

interface RecombeeClient {
  script: string;
  database: string;
  token: string;
  base: string;
}

let recombeeClient: RecombeeClient | null = null;
let recombeeUser: string | null = null;

function validId(id: unknown): string {
  const value = String(id ?? '').toLowerCase();
  if (!ID_RE.test(value)) throw Park.error('NOT_FOUND', '影片编号无效');
  return value;
}

function normalizeCoverUrl(raw: string): string {
  return raw.replace(/^https?:\/\/fourhoi\.com\//i, 'https://d.surrit.com/');
}

function parseCards(doc: ParkDocument): CardItem[] {
  const out: CardItem[] = [];
  for (const card of doc.querySelectorAll('.thumbnail')) {
    const a = card.querySelector('a.text-secondary[href]') ?? card.querySelector('a[href]');
    const img = card.querySelector('img');
    const match = a ? CARD_HREF_RE.exec(a.getAttribute('href') ?? '') : null;
    if (!match || !img || out.some((item) => item.id === match[1])) continue;
    const title = Park.html.text(a) || img.getAttribute('alt') || '';
    const cover = normalizeCoverUrl(img.getAttribute('data-src') || img.getAttribute('src') || '');
    if (!title || !/^https:\/\//.test(cover)) continue;
    const duration = formatDuration(Park.html.text(card));
    // Strip hidden template spans so unused subtitle badges do not pollute edition detection.
    const visible = stripHiddenNodes(card);
    const editionLabels = [...visible.querySelectorAll('span')].map((el) => Park.html.text(el)).join(' ');
    out.push({
      id: match[1],
      title,
      cover,
      coverAspect: 16 / 9,
      ...(duration ? { duration } : {}),
      ...identityFromId(match[1], editionLabels),
    });
  }
  return out;
}

function parseVariants(doc: ParkDocument, id: string, title: string, cover: string): DetailVariant[] {
  const current = identityFromId(id).workCode;
  if (!current) return [];
  const out: DetailVariant[] = [];
  for (const a of doc.querySelectorAll('a[href]')) {
    let url: URL;
    try {
      url = new URL(a.getAttribute('href') ?? '', BASE);
    } catch {
      continue;
    }
    if (url.origin !== ORIGIN || url.search || url.hash) continue;
    const match = VARIANT_PATH_RE.exec(url.pathname);
    if (!match || match[1] === id || out.some((item) => item.id === match[1])) continue;
    const label = Park.html.text(a);
    const identity = identityFromId(match[1], label);
    if (identity.workCode !== current) continue;
    if (!identity.editions.length && /原版|原作|original/i.test(label)) {
      identity.editions.push('原版');
    }
    out.push({ id: match[1], title, cover, coverAspect: 16 / 9, ...identity });
  }
  return out;
}

function extractMediaSources(html: string): Array<{ quality: number; url: string }> {
  const found = new Map<number, string>();
  for (const payload of unpackPackedMedia(html)) {
    for (const match of payload.matchAll(/https:\/\/[^'"\s;]+\/(\d{3,4})p\/[^'"\s;]+\.m3u8(?:\?[^'"\s;]*)?/g)) {
      const quality = Number(match[1]);
      if (quality >= 240 && quality <= 2160) {
        found.set(quality, match[0]);
      }
    }
  }
  return [...found].sort((a, b) => b[0] - a[0]).map(([quality, url]) => ({ quality, url }));
}

function extractMasterPlaylist(html: string): string | undefined {
  for (const payload of unpackPackedMedia(html)) {
    const match = /https:\/\/[^'"\s;]+\/playlist\.m3u8(?:\?[^'"\s;]*)?/.exec(payload);
    if (match) return match[0];
  }
  return undefined;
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
  const items = parseCards(doc);
  const totalPages = parseMaxPage(doc, page, 'a[href]', /[?&]page=(\d+)/);
  return { items, page, totalPages, hasNext: page < totalPages };
}

async function loadRecombeeClient(ctx: ParkPluginContext, doc: ParkDocument): Promise<RecombeeClient | null> {
  const script = [...doc.querySelectorAll('script[src]')]
    .map((el) => el.getAttribute('src') ?? '')
    .find((src) => APP_SCRIPT_RE.test(src));
  if (!script) return null;
  if (recombeeClient && recombeeClient.script === script) return recombeeClient;

  const response = await ctx.http.get(script);
  if (!response.ok || response.body.length > 4 * 1024 * 1024) return null;
  const match = /\.ApiClient\("([a-z0-9-]{1,64})","([A-Za-z0-9]{16,128})",\{baseUri:"([a-z0-9-]+\.recombee\.com)"\}/.exec(
    response.body,
  );
  if (!match) return null;
  recombeeClient = { script, database: match[1], token: match[2], base: `https://${match[3]}` };
  return recombeeClient;
}

async function loadRelatedItems(ctx: ParkPluginContext, doc: ParkDocument, id: string, lang: SiteLang): Promise<CardItem[]> {
  try {
    const client = await loadRecombeeClient(ctx, doc);
    if (!client) return [];
    const titleProp = lang === 'en' ? 'title_en' : lang === 'ja' ? 'title_ja' : 'title_cn';
    let path = `/${client.database}/recomms/items/${encodeURIComponent(id)}/items/?frontend_timestamp=${Math.floor(Date.now() / 1000)}`;
    path += '&frontend_sign=' + (await hmacSha1Hex(client.token, path));
    const response = await ctx.http.post(client.base + path, {
      mode: 'native',
      json: {
        targetUserId: recombeeUser ?? (recombeeUser = await Park.crypto.uuid()),
        count: 16,
        scenario: 'mobile-watch-next',
        returnProperties: true,
        includedProperties: [titleProp, 'duration'],
        cascadeCreate: true,
      },
    });
    if (!response.ok || response.body.length > 1024 * 1024) return [];
    const data = JSON.parse(response.body) as { recomms?: Array<{ id?: string; values?: Record<string, unknown> }> };
    if (!Array.isArray(data?.recomms)) return [];

    const out: CardItem[] = [];
    for (const recomm of data.recomms.slice(0, 50)) {
      const itemId = String(recomm?.id ?? '').toLowerCase();
      const values = recomm?.values ?? {};
      if (!ID_RE.test(itemId) || itemId === id || out.some((item) => item.id === itemId)) continue;
      const code = itemId.toUpperCase().replace(/-(?:UNCENSORED-LEAK|CHINESE-SUBTITLE|ENGLISH-SUBTITLE)$/, '');
      const duration = formatDuration(Number(values.duration) || 0);
      const rawTitle = values[titleProp];
      const localizedTitle = typeof rawTitle === 'string' ? rawTitle : '';
      out.push({
        id: itemId,
        title: localizedTitle ? `${code} ${localizedTitle}` : code,
        ...identityFromId(itemId),
        cover: `https://d.surrit.com/${itemId}/cover-t.jpg`,
        coverAspect: 16 / 9,
        ...(duration ? { duration } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function interactionState(
  ctx: ParkPluginContext,
  id: string,
): Promise<{ item: string; user: Record<string, unknown> | null; saved: boolean }> {
  const { html } = await pages.getPage(ctx, `/${siteLang(ctx)}/${validId(id)}`);
  const match = /\/api\/items\/([a-zA-Z0-9_-]+)\/view/.exec(html);
  if (!match) throw Park.error('PARSE', '原站互动数据无效');
  const state = await ctx.http.json(`${BASE}/api/items/${match[1]}/view`);
  if (typeof state.saved !== 'boolean') throw Park.error('PARSE', '原站互动数据无效');
  return {
    item: match[1],
    user: (state.user as Record<string, unknown>) ?? null,
    saved: state.saved,
  };
}

registerJavAdapter({
  key: 'missav',
  name: 'MissAV',
  version: __JFOX_SOURCE_VERSION__,
  color: '#EF4444',
  description: 'JAV 视频，支持多清晰度 HLS 播放、中文字幕与无码频道',
  language: 'zh',
  homepage: ORIGIN,
  domains: __JFOX_SOURCE_DOMAINS__,
  network: { mode: 'browser', origin: ORIGIN, vpnHint: true },
  media: { mode: 'browser', scope: 'session', origin: ORIGIN },
  imageHeaders: { Referer: `${ORIGIN}/` },
  linkPatterns: [`${ESCAPED_HOST}/(?:dm\\d*/)?(?:(?:cn|ja|en|ko|zh)/)?([a-z0-9][a-z0-9-]*)(?:[?#]|$)`],
  idPattern: '^[a-z0-9][a-z0-9-]{1,120}$',
  idExample: 'bank-250',
  defaultFeed: 'today-hot',
  feeds: [
    makeFeed('today-hot'),
    makeFeed('hot'),
    makeFeed('new'),
    makeFeed('release'),
    makeFeed('chinese'),
    makeFeed('uncensored'),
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
          default: 'popular',
          values: [
            { value: 'popular', label: '热门' },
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
      default: 'released_at',
      values: [
        { value: 'released_at', label: '发行日期' },
        { value: 'published_at', label: '最近更新' },
        { value: 'saved', label: '收藏最多' },
      ],
    },
    { key: 'maker', label: '厂商', type: 'select', default: '', dynamic: true, values: [] },
    { key: 'actor', label: '演员', type: 'select', default: '', dynamic: true, values: [] },
  ],
  i18n: {
    'zh-Hant': {
      'JAV 视频，支持多清晰度 HLS 播放、中文字幕与无码频道': 'JAV 影片，支援多畫質 HLS 播放、中文字幕與無碼頻道',
    },
    en: {
      'JAV 视频，支持多清晰度 HLS 播放、中文字幕与无码频道': 'JAV videos with multi-quality HLS playback, Chinese subtitles and uncensored feeds',
    },
    es: {
      'JAV 视频，支持多清晰度 HLS 播放、中文字幕与无码频道': 'Videos JAV con reproducción HLS en varias calidades, subtítulos chinos y canales sin censura',
    },
  },
  validId,

  async categoryOptions(ctx, req) {
    const lang = siteLang(ctx);
    if (req.scope === 'search' && req.filter === 'maker') {
      const cached = makerDirCache.get(lang);
      let items: FeedOptionChoice[];
      if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) {
        items = cached.items;
      } else {
        items = [];
        const seen = new Set<string>();
        const first = await pages.getPage(ctx, `/${lang}/makers`);
        const collect = (doc: ParkDocument) => {
          for (const item of parseMissavMakers(doc, lang)) {
            if (seen.has(item.value) || items.length >= 240) continue;
            seen.add(item.value);
            items.push(item);
          }
        };
        collect(first.doc);
        const totalPages = Math.min(parseMaxPage(first.doc, 1, 'a[href]', /[?&]page=(\d+)/), 4);
        if (totalPages >= 2 && items.length < 240) {
          const rest = await Promise.all(
            Array.from({ length: totalPages - 1 }, (_, i) =>
              pages
                .getPage(ctx, `/${lang}/makers`, { page: String(i + 2) })
                .then((res) => res.doc)
                .catch(() => null),
            ),
          );
          for (const doc of rest) {
            if (doc && items.length < 240) collect(doc);
          }
        }
        if (items.length) makerDirCache.set(lang, { at: Date.now(), items });
      }
      const keyword = typeof req.keyword === 'string' ? req.keyword.trim().toLowerCase() : '';
      return keyword ? items.filter((item) => item.label.toLowerCase().includes(keyword)).slice(0, 60) : items;
    }
    if (req.scope === 'search' && req.filter === 'actor') {
      const cached = actorDirCache.get(lang);
      let items: FeedOptionChoice[];
      if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) {
        items = cached.items;
      } else {
        items = [];
        const seen = new Set<string>();
        const first = await pages.getPage(ctx, `/${lang}/actresses`);
        const collect = (doc: ParkDocument) => {
          for (const item of parseMissavActresses(doc, lang)) {
            if (seen.has(item.path) || items.length >= 120) continue;
            seen.add(item.path);
            items.push({ value: item.path, label: item.name });
          }
        };
        collect(first.doc);
        const totalPages = Math.min(parseMaxPage(first.doc, 1, 'a[href]', /[?&]page=(\d+)/), 4);
        if (totalPages >= 2 && items.length < 120) {
          const rest = await Promise.all(
            Array.from({ length: totalPages - 1 }, (_, i) =>
              pages
                .getPage(ctx, `/${lang}/actresses`, { page: String(i + 2) })
                .then((res) => res.doc)
                .catch(() => null),
            ),
          );
          for (const doc of rest) {
            if (doc && items.length < 120) collect(doc);
          }
        }
        if (items.length) actorDirCache.set(lang, { at: Date.now(), items });
      }
      const keyword = typeof req.keyword === 'string' ? req.keyword.trim().toLowerCase() : '';
      return keyword ? items.filter((item) => item.label.toLowerCase().includes(keyword)).slice(0, 60) : items;
    }
    if (req.filter !== 'category') throw Park.error('CONFIG', '筛选参数无效');
    const rows = await categoryDirectories[lang](ctx);
    return [{ value: '', label: '全部' }, ...rows];
  },

  async ranking(ctx, board, req) {
    if (board === 'actresses') {
      const lang = siteLang(ctx);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const opts = (req.options && typeof req.options === 'object' ? req.options : {}) as Record<string, unknown>;
      const sortParam = opts.sort === 'count' ? 'videos' : undefined;
      const q = typeof opts.q === 'string' ? opts.q.trim().toLowerCase() : '';
      const { doc } = await pages.getPage(ctx, `/${lang}/actresses`, {
        ...(sortParam ? { sort: sortParam } : {}),
        ...(page > 1 ? { page: String(page) } : {}),
      });
      let items = parseMissavActresses(doc, lang).map(({ path: _path, ...rest }) => {
        void _path;
        return rest;
      });
      if (q) items = items.filter((item) => item.name.toLowerCase().includes(q));
      const totalPages = parseMaxPage(doc, page, 'a[href]', /[?&]page=(\d+)/);
      return { items, page, totalPages, hasNext: page < totalPages };
    }
    return missavFeed(ctx, board, req as ListRequest);
  },

  async feed(ctx, key, req) {
    return missavFeed(ctx, key, req);
  },

  async search(ctx, req) {
    const lang = siteLang(ctx);
    const sort = String(req.filters?.sort ?? 'released_at');
    const safeSort = SEARCH_SORTS.has(sort) ? sort : 'released_at';
    const category = req.filters?.category;
    if (typeof category === 'string' && SEARCH_CATEGORY_RE.test(category)) {
      return listing(ctx, localizePath(category, lang), req, safeSort === 'released_at' ? {} : { sort: safeSort });
    }
    const keyword = String(req.keyword ?? '').trim();
    if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
    return listing(
      ctx,
      `/${lang}/search/${encodeURIComponent(keyword)}`,
      req,
      safeSort === 'released_at' ? {} : { sort: safeSort },
    );
  },

  async related(ctx, rawId, req = {}) {
    const id = validId(rawId);
    const lang = siteLang(ctx);
    const page = Number(req.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1) throw Park.error('CONFIG', '站点返回了无效结果');
    if (page > 1) return { items: [], page, hasNext: false };
    const { doc } = await pages.getPage(ctx, `/${lang}/${id}`, {}, { cache: true });
    return { items: await loadRelatedItems(ctx, doc, id, lang), page, hasNext: false };
  },

  async detail(ctx, rawId) {
    const id = validId(rawId);
    const lang = siteLang(ctx);
    const { html, doc } = await pages.getPage(ctx, `/${lang}/${id}`, {}, { cache: true });
    const meta = (key: string): string =>
      doc.querySelector(`meta[property="${key}"]`)?.getAttribute('content') ?? '';

    const title = Park.html.text(doc.querySelector('h1')) || meta('og:title');
    if (!title) throw Park.error('NOT_FOUND', '影片不存在');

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
    const pushUniqueTag = (bucket: DetailTag[], tag: DetailTag): void => {
      if (!bucket.some((item) => item.name === tag.name && item.filters.category === tag.filters.category)) {
        bucket.push(tag);
      }
    };
    for (const a of doc.querySelectorAll('.space-y-2 a[href]')) {
      const match = DETAIL_TAXONOMY_RE.exec(a.getAttribute('href') ?? '');
      const rawName = Park.html.text(a).trim();
      if (!match || !rawName) continue;
      const category = match[1];
      const kind = match[2];
      if (kind === 'actresses') {
        const name = cleanPersonName(rawName);
        if (!actors.includes(name)) actors.push(name);
        pushUniqueTag(actorTags, { name, keyword: '', filters: { category } });
      } else if (kind === 'series') {
        if (!series) series = rawName;
        pushUniqueTag(seriesTags, { name: rawName, keyword: '', filters: { category } });
      } else if (kind === 'directors') {
        const name = cleanPersonName(rawName);
        if (!director) director = name;
        pushUniqueTag(directorTags, { name, keyword: '', filters: { category } });
      } else if (kind === 'makers') {
        if (!studio) studio = rawName;
        pushUniqueTag(studioTags, { name: rawName, keyword: '', filters: { category } });
      } else if (kind === 'labels') {
        if (!publisher) publisher = rawName;
      } else if (kind === 'genres') {
        pushUniqueTag(genreTags, { name: rawName, keyword: '', filters: { category } });
      }
    }
    if (!studio && publisher) studio = publisher;
    const tagGroups: Array<{ namespace: string; label: string; tags: DetailTag[] }> = [];
    if (genreTags.length) tagGroups.push({ namespace: 'genre', label: '类型', tags: genreTags });
    if (actorTags.length) tagGroups.push({ namespace: 'actor', label: '演员', tags: actorTags });
    if (seriesTags.length) tagGroups.push({ namespace: 'series', label: '系列', tags: seriesTags });
    if (directorTags.length) tagGroups.push({ namespace: 'director', label: '导演', tags: directorTags });
    if (studioTags.length) tagGroups.push({ namespace: 'studio', label: '片商', tags: studioTags });

    const cover = normalizeCoverUrl(meta('og:image'));
    const uploaded = extractIsoDate(doc.querySelector('time[datetime]')?.getAttribute('datetime'));
    const duration = formatDuration(Number(meta('og:video:duration')) || 0);
    const editionTags = [...doc.querySelectorAll('.space-y-2 a[href]')]
      .map((a) => a.getAttribute('href') ?? '')
      .filter((href) => /\/(?:cn|en|ja)\/(?:chinese-subtitle|english-subtitle|uncensored-leak|uncensored)(?:[?#]|$)/.test(href))
      .join(' ');
    const related = await loadRelatedItems(ctx, doc, id, lang);

    return {
      id,
      title,
      cover,
      coverAspect: 16 / 9,
      url: `${ORIGIN}/${lang}/${id}`,
      ...identityFromId(id, editionTags),
      variants: parseVariants(doc, id, title, cover),
      actors,
      authors: actors,
      ...(series ? { series } : {}),
      ...(director ? { director } : {}),
      ...(studio ? { studio } : {}),
      ...(publisher ? { publisher } : {}),
      description: meta('og:description'),
      ...(uploaded ? { releaseDate: uploaded, uploaded } : {}),
      ...(duration ? { duration } : {}),
      tags: tagGroups,
      related,
      qualities: extractMediaSources(html).map((source) => source.quality),
    };
  },

  async videos(ctx, rawId) {
    const id = validId(rawId);
    const { html } = await pages.getPage(ctx, `/${siteLang(ctx)}/${id}`, {}, { cache: true });
    const wanted = Number(ctx.config.quality) || 1080;
    const headers = { Referer: `${ORIGIN}/`, Origin: ORIGIN };
    const master = extractMasterPlaylist(html);
    if (master) {
      return [{ url: master, quality: wanted, label: `${wanted}P`, format: 'hls', preferred: true, headers }];
    }
    const sources = extractMediaSources(html);
    if (!sources.length) throw Park.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
    const preferred = selectPreferredQuality(sources, wanted);
    return sources.map((source) => ({
      url: source.url,
      quality: source.quality,
      label: `${source.quality}P`,
      format: 'hls',
      preferred: source.quality === preferred,
      headers,
    }));
  },

  account: {
    type: 'cookies',
    title: '登录',
    hint: '登录后可使用原站收藏',
    loginUrl: ORIGIN,
    cookieUrl: ORIGIN,
    fields: [],
    async login(ctx, values) {
      await ctx.cookies.set(BASE, values);
      const status = await this.status(ctx);
      if (!status.loggedIn) throw Park.error('LOGIN_REQUIRED', '请先登录');
      return { name: status.name };
    },
    async logout(ctx) {
      await ctx.cookies.clear(BASE);
    },
    async status(ctx) {
      const { doc } = await pages.getPage(ctx, `/${siteLang(ctx)}/new`);
      const first = parseCards(doc)[0];
      if (!first) throw Park.error('PARSE', '原站互动数据无效');
      const state = await interactionState(ctx, first.id);
      return {
        loggedIn: Boolean(state.user),
        name: String(state.user?.username ?? state.user?.name ?? ''),
      };
    },
  },

  async interaction(ctx, rawId, req = {}) {
    const id = validId(rawId);
    if (req.value !== undefined && req.type !== 'favorite') {
      throw Park.error('CONFIG', '原站互动数据无效');
    }
    let state = await interactionState(ctx, id);
    if (!state.user) throw Park.error('LOGIN_REQUIRED', '请先登录');
    if (req.value !== undefined) {
      if (typeof req.value !== 'boolean') throw Park.error('CONFIG', '原站互动数据无效');
      if (state.saved !== req.value) {
        const cookies = await ctx.cookies.get(BASE);
        const headers: Record<string, string> = {
          Accept: 'application/json',
          Referer: `${ORIGIN}/${siteLang(ctx)}/${id}`,
        };
        if (cookies['XSRF-TOKEN']) {
          try {
            headers['X-XSRF-TOKEN'] = decodeURIComponent(cookies['XSRF-TOKEN']);
          } catch {
            throw Park.error('AUTH', '原站操作未成功，请重试');
          }
        }
        const response = await ctx.http.request({
          url: `${BASE}/api/items/${state.item}/save`,
          method: req.value ? 'POST' : 'DELETE',
          headers,
        });
        if (response.status === 401) throw Park.error('LOGIN_REQUIRED', '请先登录');
        if (!response.ok) {
          throw Park.error('HTTP', 'HTTP {status}', { status: response.status, params: { status: response.status } });
        }
        state = await interactionState(ctx, id);
        if (!state.user || state.saved !== req.value) throw Park.error('AUTH', '原站操作未成功，请重试');
      }
    }
    return [{ type: 'favorite', value: state.saved }];
  },

  subscriptions: {
    dimensions: [
      { key: 'search', label: '搜索关键词', hint: '输入作品、作者或话题关键词' },
      { key: 'filter', label: '标签或作者筛选', hint: '从详情页标签菜单添加' },
      { key: 'code', label: '完整番号', hint: '请输入完整番号，例如 ABP-123' },
      { key: 'series', label: '站点系列', hint: '请使用详情页的系列链接' },
    ],
    seriesPattern: '^/(?:dm\\d*/)?(?:cn|en|ja)/series/[^?#]+$',
    searchFilters: { sort: 'published_at' },
  },
});
