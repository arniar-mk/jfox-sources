// JableTV adapter built on the shared JFox multi-source core.
// Features:
//   - Unified canonical feed keys + dedicated `chinese` (中文字幕) feed
//   - Search sorting (`post_date`, `video_viewed`, `most_favourited`)
//   - Detail page 30s cache eliminates redundant detail() -> videos() double fetch
//   - Extracts `uploaded` date and `duration` in detail() when present on page

import { isHlsUrl } from '../packages/shared/hls';
import {
  cleanPersonName,
  createCategoryDirectory,
  extractIsoDate,
  formatDuration,
  parseMaxPage,
} from '../packages/shared/html';
import { identityFromId } from '../packages/shared/identity';
import { createPageClient, publicUrl } from '../packages/shared/http';
import { registerJavAdapter } from '../packages/shared/register';
import {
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

const BASE = __JFOX_SOURCE_BASE_URL__;
const ORIGIN = new URL(BASE).origin;
const HOST = new URL(BASE).hostname;
const ESCAPED_HOST = HOST.replace(/\./g, '\\.');

const ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
const VIDEO_URL_RE = new RegExp(`^https:\\/\\/${ESCAPED_HOST}\\/videos\\/([a-z0-9][a-z0-9-]{1,120})\\/$`);
const DETAIL_TAXONOMY_RE = new RegExp(
  `^https:\\/\\/${ESCAPED_HOST}(\\/(?:categories|tags|models)\\/[a-zA-Z0-9_%+-]+\\/)$`,
);
const SEARCH_CATEGORY_RE = /^\/(?:categories|tags|models)\/[a-zA-Z0-9_%+-]+\/$/;
const SEARCH_SORTS = new Set(['', 'post_date', 'video_viewed', 'most_favourited']);
const MODEL_PATH_RE = /^\/models\/(?!\d+\/$)[a-zA-Z0-9_%+-]+\/$/;
const MODEL_CACHE_TTL_MS = 5 * 60_000;
let modelDirCache: { at: number; items: FeedOptionChoice[] } | null = null;

function parseJableModels(doc: ParkDocument): Array<ActressRankingItem & { path: string }> {
  const out: Array<ActressRankingItem & { path: string }> = [];
  const seen = new Set<string>();
  const extract = (scope: ParkElement, link: ParkElement): void => {
    let url: URL;
    try {
      url = new URL(link.getAttribute('href') ?? '', BASE);
    } catch {
      return;
    }
    if (url.origin !== ORIGIN || !MODEL_PATH_RE.test(url.pathname) || seen.has(url.pathname)) return;
    const titleEl = scope.querySelector('.title') ?? scope.querySelector('h6') ?? scope.querySelector('h5');
    const rawName = Park.html.text(titleEl) || Park.html.text(link) || scope.querySelector('img')?.getAttribute('alt') || '';
    const name = cleanPersonName(rawName.replace(/\s+\d[\d,]*\s*(?:部影片|部|videos?)$/i, '').trim());
    if (!name || name.length > 100) return;
    const img = scope.querySelector('img');
    const rawAvatar = img?.getAttribute('data-src') || img?.getAttribute('src') || '';
    const avatar = /^https:\/\//.test(rawAvatar) ? rawAvatar : undefined;
    const countMatch = /(\d[\d,]*)\s*(?:部影片|部|videos?)/i.exec(Park.html.text(scope));
    const subtitle = countMatch ? countMatch[1].replace(/,/g, '') : undefined;
    seen.add(url.pathname);
    out.push({
      kind: 'actress',
      name,
      ...(avatar ? { avatar } : {}),
      ...(subtitle ? { subtitle } : {}),
      url: `${ORIGIN}${url.pathname}`,
      path: url.pathname,
    });
  };
  for (const card of doc.querySelectorAll('.video-img-box, article, li')) {
    const matches: Array<{ path: string; link: ParkElement }> = [];
    const localSeen = new Set<string>();
    for (const a of card.querySelectorAll('a[href]')) {
      let url: URL;
      try {
        url = new URL(a.getAttribute('href') ?? '', BASE);
      } catch {
        continue;
      }
      if (url.origin !== ORIGIN || !MODEL_PATH_RE.test(url.pathname)) continue;
      if (!localSeen.has(url.pathname)) {
        localSeen.add(url.pathname);
        matches.push({ path: url.pathname, link: a });
      }
    }
    if (matches.length === 1) extract(card, matches[0].link);
  }
  for (const a of doc.querySelectorAll('a[href]')) {
    extract(a, a);
  }
  return out;
}

async function jableFeed(ctx: ParkPluginContext, key: string, req: ListRequest): Promise<ListPage> {
  if (key === 'categories') {
    const category = String(req.options?.category ?? '');
    if (!category) return jableFeed(ctx, 'hot', req);
    const rows = await categoryDirectory(ctx);
    if (!rows.some((row) => row.value === category)) {
      throw Park.error('CONFIG', '筛选参数无效');
    }
    return listing(ctx, category, req);
  }
  const routes: Record<string, [string, string?]> = {
    'today-hot': ['/hot/', 'video_viewed_today'],
    hot: ['/hot/', 'video_viewed_week'],
    'monthly-hot': ['/hot/', 'video_viewed_month'],
    new: ['/latest-updates/'],
    release: ['/new-release/'],
    chinese: ['/categories/chinese-subtitle/'],
  };
  const route = routes[key];
  if (!route) throw Park.error('CONFIG', '未知视频列表');
  return listing(ctx, route[0], req, route[1] ? { sort_by: route[1] } : {});
}

const pages = createPageClient(BASE, 'JableTV', { cacheTtlMs: 30_000, maxCacheEntries: 8 });
const categoryDirectory = createCategoryDirectory(
  BASE,
  {
    home: '/',
    leaf: /^\/categories\/[a-zA-Z0-9_%+-]+\/$/,
    index: /^\/categories\/?$/,
  },
  (ctx, path) => pages.getPage(ctx, path),
);

function validId(id: unknown): string {
  const value = String(id ?? '').toLowerCase();
  if (!ID_RE.test(value)) throw Park.error('NOT_FOUND', '影片编号无效');
  return value;
}

function parseCards(doc: ParkDocument): CardItem[] {
  const items: CardItem[] = [];
  for (const card of doc.querySelectorAll('.video-img-box')) {
    const a = card.querySelector('.detail a[href]');
    const img = card.querySelector('.img-box img');
    const match = a ? VIDEO_URL_RE.exec(a.getAttribute('href') ?? '') : null;
    const cover = img ? img.getAttribute('data-src') || img.getAttribute('src') || '' : '';
    const title = Park.html.text(a);
    if (!match || !title || !/^https:\/\//.test(cover) || items.some((i) => i.id === match[1])) continue;
    const labelNodes = [...card.querySelectorAll('.label, .badge')];
    const labels = labelNodes.map((node) => Park.html.text(node)).join(' ');
    const duration = formatDuration(Park.html.text(card.querySelector('.label')));
    items.push({
      id: match[1],
      title,
      cover,
      coverAspect: 16 / 9,
      ...(duration ? { duration } : {}),
      ...identityFromId(match[1], labels),
    });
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
  const { doc } = await pages.getPage(ctx, path + (page > 1 ? `${page}/` : ''), params);
  const totalPages = parseMaxPage(doc, page, '.pagination a[href]', /\/(\d+)\/(?:[?#]|$)/);
  return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
}

function extractUploaded(doc: ParkDocument): string {
  const ogDate = doc.querySelector('meta[property="og:video:release_date"]');
  const fromOg = extractIsoDate(ogDate?.getAttribute('content'));
  if (fromOg) return fromOg;

  const timeEl = doc.querySelector('time[datetime]');
  const fromTime = extractIsoDate(timeEl?.getAttribute('datetime'));
  if (fromTime) return fromTime;

  for (const el of doc.querySelectorAll('.video-info .inactive-color, .video-info .header-left span, .video-info .info-header span')) {
    const found = extractIsoDate(Park.html.text(el));
    if (found) return found;
  }
  return '';
}

registerJavAdapter({
  key: 'jable',
  name: 'JableTV',
  version: __JFOX_SOURCE_VERSION__,
  color: '#14B8A6',
  description: 'JAV 视频，支持热门、中文字幕、排序搜索与 HLS 播放',
  language: 'zh-Hant',
  homepage: ORIGIN,
  domains: __JFOX_SOURCE_DOMAINS__,
  network: { mode: 'browser', origin: ORIGIN, vpnHint: true },
  media: { mode: 'native', scope: 'session', origin: ORIGIN },
  imageHeaders: { Referer: `${ORIGIN}/` },
  linkPatterns: [`${ESCAPED_HOST}/videos/([a-z0-9][a-z0-9-]{1,120})(?:/|[?#]|$)`],
  idPattern: '^[a-z0-9][a-z0-9-]{1,120}$',
  idExample: 'ipzz-961',
  defaultFeed: 'hot',
  feeds: [
    makeFeed('today-hot'),
    makeFeed('hot'),
    makeFeed('monthly-hot'),
    makeFeed('new'),
    makeFeed('release'),
    makeFeed('chinese'),
    makeCategoryFeed(),
  ],
  rankings: [
    makeRanking('today-hot'),
    makeRanking('hot'),
    makeRanking('monthly-hot'),
    {
      key: 'actresses',
      kind: 'actress',
      label: '女优',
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
  searchFilters: [
    {
      key: 'sort',
      label: '排序',
      default: '',
      values: [
        { value: '', label: '默认' },
        { value: 'post_date', label: '最新发布' },
        { value: 'video_viewed', label: '最多观看' },
        { value: 'most_favourited', label: '最多收藏' },
      ],
    },
    { key: 'actor', label: '演员', type: 'select', default: '', dynamic: true, values: [] },
  ],
  i18n: {
    'zh-Hant': {
      'JAV 视频，支持热门、中文字幕、排序搜索与 HLS 播放': 'JAV 影片，支援熱門、中文字幕、排序搜尋與 HLS 播放',
    },
    en: {
      'JAV 视频，支持热门、中文字幕、排序搜索与 HLS 播放': 'JAV videos with popular feeds, sorted search and HLS playback',
    },
  },
  validId,

  async categoryOptions(ctx, req) {
    if (req.scope === 'search' && req.filter === 'actor') {
      let items: FeedOptionChoice[];
      if (modelDirCache && Date.now() - modelDirCache.at < MODEL_CACHE_TTL_MS) {
        items = modelDirCache.items;
      } else {
        items = [];
        const seen = new Set<string>();
        const first = await pages.getPage(ctx, '/models/');
        const collect = (doc: ParkDocument) => {
          for (const item of parseJableModels(doc)) {
            if (seen.has(item.path) || items.length >= 120) continue;
            seen.add(item.path);
            items.push({ value: item.path, label: item.name });
          }
        };
        collect(first.doc);
        const totalPages = Math.min(parseMaxPage(first.doc, 1, '.pagination a[href]', /\/(\d+)\/(?:[?#]|$)/), 3);
        for (let page = 2; page <= totalPages && items.length < 120; page++) {
          try {
            collect((await pages.getPage(ctx, `/models/${page}/`)).doc);
          } catch {
            break;
          }
        }
        if (items.length) modelDirCache = { at: Date.now(), items };
      }
      const keyword = typeof req.keyword === 'string' ? req.keyword.trim().toLowerCase() : '';
      return keyword ? items.filter((item) => item.label.toLowerCase().includes(keyword)).slice(0, 60) : items;
    }
    if (req.filter !== 'category') throw Park.error('CONFIG', '筛选参数无效');
    const rows = await categoryDirectory(ctx);
    return [{ value: '', label: '全部' }, ...rows];
  },

  async ranking(ctx, board, req) {
    if (board === 'actresses') {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const opts = (req.options && typeof req.options === 'object' ? req.options : {}) as Record<string, unknown>;
      const q = typeof opts.q === 'string' ? opts.q.trim().toLowerCase() : '';
      const { doc } = await pages.getPage(ctx, page > 1 ? `/models/${page}/` : '/models/');
      let items = parseJableModels(doc).map(({ path: _path, ...rest }) => {
        void _path;
        return rest;
      });
      if (q) items = items.filter((item) => item.name.toLowerCase().includes(q));
      const totalPages = parseMaxPage(doc, page, '.pagination a[href]', /\/(\d+)\/(?:[?#]|$)/);
      return { items, page, totalPages, hasNext: page < totalPages };
    }
    return jableFeed(ctx, board, req as ListRequest);
  },

  async feed(ctx, key, req) {
    return jableFeed(ctx, key, req);
  },

  async search(ctx, req) {
    const sort = String(req.filters?.sort ?? '');
    if (!SEARCH_SORTS.has(sort)) throw Park.error('CONFIG', '筛选参数无效');
    const category = req.filters?.category;
    if (typeof category === 'string' && SEARCH_CATEGORY_RE.test(category)) {
      return listing(ctx, category, req, sort ? { sort_by: sort } : {});
    }
    const keyword = String(req.keyword ?? '').trim();
    if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
    return listing(ctx, `/search/${encodeURIComponent(keyword)}/`, req, sort ? { sort_by: sort } : {});
  },

  async detail(ctx, rawId) {
    const id = validId(rawId);
    const { doc } = await pages.getPage(ctx, `/videos/${id}/`, {}, { cache: true });
    const title = Park.html.text(doc.querySelector('.video-info h4'));
    if (!title) throw Park.error('NOT_FOUND', '影片不存在');

    const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ?? '';
    const actors: string[] = [];
    const actorTags: DetailTag[] = [];
    const genreTags: DetailTag[] = [];
    const pushUniqueTag = (bucket: DetailTag[], tag: DetailTag): void => {
      if (!bucket.some((item) => item.name === tag.name && item.filters.category === tag.filters.category)) {
        bucket.push(tag);
      }
    };
    for (const a of doc.querySelectorAll('.video-info .tags a[href], .video-info .models a[href]')) {
      const match = DETAIL_TAXONOMY_RE.exec(a.getAttribute('href') ?? '');
      const tooltip = a.querySelector('[data-original-title], [title]');
      const rawName = (
        (tooltip && (tooltip.getAttribute('data-original-title') || tooltip.getAttribute('title'))) ||
        Park.html.text(a)
      ).trim();
      if (!match || !rawName) continue;
      if (match[1].startsWith('/models/')) {
        const name = cleanPersonName(rawName);
        if (!actors.includes(name)) actors.push(name);
        pushUniqueTag(actorTags, { name, keyword: '', filters: { category: match[1] } });
      } else {
        pushUniqueTag(genreTags, { name: rawName, keyword: '', filters: { category: match[1] } });
      }
    }
    const tagGroups: Array<{ namespace: string; label: string; tags: DetailTag[] }> = [];
    if (genreTags.length) tagGroups.push({ namespace: 'genre', label: '类型', tags: genreTags });
    if (actorTags.length) tagGroups.push({ namespace: 'actor', label: '演员', tags: actorTags });

    const identity = identityFromId(id, genreTags.map((tag) => tag.name).join(' '));
    const related = parseCards(doc).filter((item) => item.id !== id);
    const variants: DetailVariant[] = identity.workCode
      ? related.filter((item) => item.workCode === identity.workCode)
      : [];
    const uploaded = extractUploaded(doc);
    const rawDuration = doc.querySelector('meta[property="og:video:duration"]')?.getAttribute('content');
    const duration = formatDuration(rawDuration) || formatDuration(Park.html.text(doc.querySelector('.video-info .duration')));

    return {
      id,
      title,
      cover,
      coverAspect: 16 / 9,
      url: `${ORIGIN}/videos/${id}/`,
      description: Park.html.text(doc.querySelector('.video-info .desc')),
      actors,
      authors: actors,
      ...(uploaded ? { releaseDate: uploaded, uploaded } : {}),
      ...(duration ? { duration } : {}),
      ...identity,
      variants,
      tags: tagGroups,
      related,
    };
  },

  async videos(ctx, rawId) {
    const id = validId(rawId);
    const { html } = await pages.getPage(ctx, `/videos/${id}/`, {}, { cache: true });
    const match = /\bhlsUrl\s*=\s*['"](https:\/\/[^'"\s]+)['"]/.exec(html);
    const media = match ? publicUrl(match[1], BASE) : null;
    if (!media || !isHlsUrl(media)) {
      throw Park.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
    }
    return [
      {
        url: media.href,
        quality: Number(ctx.config.quality) || 1080,
        label: '原画',
        format: 'hls',
        preferred: true,
        headers: { Referer: `${ORIGIN}/videos/${id}/`, Origin: ORIGIN },
      },
    ];
  },

  subscriptions: {
    dimensions: [
      { key: 'search', label: '搜索关键词', hint: '输入作品、作者或话题关键词' },
      { key: 'filter', label: '标签或作者筛选', hint: '从详情页标签菜单添加' },
      { key: 'code', label: '完整番号', hint: '请输入完整番号，例如 ABP-123' },
    ],
  },
});
