// Pure-JS HTML, pagination, duration, date, and packer-decoding helpers.
// Never uses eval or new Function.

import type { CategoryDirectoryConfig, FeedOptionChoice } from './schema';

const DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
const PACKED_RE = /\}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g;

/** Decodes basic JS string literal escape sequences without executing code. */
export function unpackLiteral(value: string): string {
  return value.replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|[\\/'"nrt])/gi, (_, esc: string) => {
    const first = esc[0];
    if (first === 'u' || first === 'x') {
      return String.fromCharCode(parseInt(esc.slice(1), 16));
    }
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    return esc;
  });
}

function encodeBase(n: number, radix: number): string {
  const digit = (value: number): string => (value > 35 ? String.fromCharCode(value + 29) : value.toString(36));
  return n < radix ? digit(n) : encodeBase(Math.floor(n / radix), radix) + digit(n % radix);
}

/**
 * Decodes Dean Edwards `eval(function(p,a,c,k,e,d){...})` data payloads using
 * a single-pass dictionary substitution. Never executes remote JavaScript.
 */
export function unpackPackedMedia(html: string, maxLength = DEFAULT_MAX_HTML_BYTES): string[] {
  if (html.length > maxLength) {
    throw Park.error('PARSE', '影片页面过大');
  }
  const out: string[] = [];
  for (const match of html.matchAll(PACKED_RE)) {
    const radix = Number(match[2]);
    const count = Number(match[3]);
    if (!Number.isInteger(radix) || radix < 2 || radix > 62) continue;
    if (!Number.isInteger(count) || count < 0 || count > 10000) continue;
    const words = unpackLiteral(match[4]).split('|');
    const dictionary = new Map<string, string>();
    for (let i = 0; i < count; i++) {
      const word = words[i];
      if (word) dictionary.set(encodeBase(i, radix), word);
    }
    const payload = unpackLiteral(match[1]).replace(/\b[0-9a-zA-Z]+\b/g, (token) => dictionary.get(token) ?? token);
    out.push(payload);
  }
  return out;
}

/**
 * Clones a card element and removes hidden/script/template nodes so hidden
 * badge templates (e.g. MissAV subtitle pills) never pollute edition detection.
 */
export function stripHiddenNodes(node: ParkElement): ParkElement {
  const clone = node.cloneNode(true);
  for (const child of clone.querySelectorAll('[hidden], [style], script, template')) {
    const style = child.getAttribute('style') ?? '';
    if (
      child.hasAttribute('hidden') ||
      /display\s*:\s*none/i.test(style) ||
      child.nodeName === 'SCRIPT' ||
      child.nodeName === 'TEMPLATE'
    ) {
      child.remove();
    }
  }
  return clone;
}

/** Computes the highest page number referenced by pagination links. */
export function parseMaxPage(doc: ParkDocument, currentPage: number, selector: string, pattern: RegExp): number {
  let maxPage = currentPage;
  for (const link of doc.querySelectorAll(selector)) {
    const href = link.getAttribute('href') ?? '';
    const match = pattern.exec(href);
    if (match) {
      const pageNum = Number(match[1]);
      if (Number.isFinite(pageNum) && pageNum > maxPage) {
        maxPage = pageNum;
      }
    }
  }
  return maxPage;
}

/** Formats integer seconds or HH:MM:SS / MM:SS strings cleanly. */
export function formatDuration(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return '';
    const n = Math.floor(value);
    const h = Math.floor(n / 3600);
    const m = Math.floor(n / 60) % 60;
    const s = n % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  const trimmed = String(value).trim();
  if (/^\d+$/.test(trimmed)) {
    return formatDuration(Number(trimmed));
  }
  const match = /\b(?:\d{1,3}:)?\d{1,2}:\d{2}\b/.exec(trimmed);
  return match ? match[0] : '';
}

/** Extracts the first ISO calendar date (`YYYY-MM-DD`) from a text or datetime attribute. */
export function extractIsoDate(value: string | null | undefined): string {
  if (!value) return '';
  const match = /(?:^|\D)((?:20|19)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?:\D|$)/.exec(String(value));
  return match ? match[1] : '';
}

/** Strips trailing parenthesized alternate names, e.g. `金松季步 (金松季歩)` -> `金松季步`. */
export function cleanPersonName(raw: string): string {
  const trimmed = raw.normalize('NFKC').trim();
  const cleaned = trimmed.replace(/\s*[（(][^()（）]+[）)]\s*$/, '').trim();
  return cleaned || trimmed;
}

/** Normalizes directory names (makers/genres) by applying NFKC and stripping `<kana>` / count suffixes. */
export function cleanDirectoryName(raw: string): string {
  const normalized = raw
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s*<[^>]*>\s*/g, ' ')
    .replace(/\s+[\d,]+\s*(?:个视频|部影片|部|videos?)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || raw.trim();
}

/** Safe bounded HTML category directory scraper with 2-minute in-memory cache and optional pagination. */
export function createCategoryDirectory(
  baseUrl: string,
  config: CategoryDirectoryConfig,
  fetchPage: (ctx: ParkPluginContext, path: string, params?: Record<string, string | undefined>) => Promise<{ doc: ParkDocument }>,
): (ctx: ParkPluginContext) => Promise<FeedOptionChoice[]> {
  let cache: { time: number; values: FeedOptionChoice[] } | null = null;
  const ttl = config.cacheTtlMs ?? 120_000;
  const maxItems = config.maxItems ?? 499;
  const origin = new URL(baseUrl).origin;

  return async (ctx: ParkPluginContext): Promise<FeedOptionChoice[]> => {
    if (cache && Date.now() - cache.time < ttl) {
      return cache.values;
    }
    const values = new Map<string, string>();
    const visitedIndexes = new Set<string>([config.home.replace(/\/$/, '')]);
    const indexes = new Set<string>();

    const collect = (doc: ParkDocument): void => {
      for (const a of doc.querySelectorAll(config.selector ?? 'a[href]')) {
        const rawHref = a.getAttribute('href');
        if (!rawHref) continue;
        let url: URL;
        try {
          url = new URL(rawHref, baseUrl);
        } catch {
          continue;
        }
        if (
          url.origin !== origin ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          /%2f|%5c|%2e|%00/i.test(url.pathname)
        ) {
          continue;
        }
        try {
          if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(url.pathname))) continue;
        } catch {
          continue;
        }
        const label = Park.html.text(a)
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .replace(/\s+/g, ' ')
          .replace(/\s+[\d,]+$/, '')
          .trim();
        const normalizedPath = url.pathname.replace(/\/$/, '');
        if (
          url.pathname.length <= 512 &&
          config.leaf.test(url.pathname) &&
          label &&
          label.length <= 256 &&
          !values.has(url.pathname)
        ) {
          if (values.size < maxItems) values.set(url.pathname, label);
        } else if (config.index && config.index.test(url.pathname) && !visitedIndexes.has(normalizedPath)) {
          indexes.add(url.pathname);
        }
      }
    };

    const fetchRemainingPages = async (path: string, firstDoc: ParkDocument): Promise<void> => {
      if (!config.maxPages || config.maxPages <= 1 || !config.pagePattern || values.size >= maxItems) return;
      const totalPages = Math.min(parseMaxPage(firstDoc, 1, 'a[href]', config.pagePattern), config.maxPages);
      const batchSize = 4;
      for (let start = 2; start <= totalPages && values.size < maxItems; start += batchSize) {
        const end = Math.min(start + batchSize - 1, totalPages);
        const pageNumbers: number[] = [];
        for (let page = start; page <= end; page++) pageNumbers.push(page);
        const docs = await Promise.all(
          pageNumbers.map((page) =>
            fetchPage(ctx, path, { page: String(page) })
              .then((res) => res.doc)
              .catch(() => null),
          ),
        );
        for (const doc of docs) {
          if (doc && values.size < maxItems) collect(doc);
        }
      }
    };

    const firstDoc = (await fetchPage(ctx, config.home)).doc;
    collect(firstDoc);
    await fetchRemainingPages(config.home, firstDoc);
    for (const indexPath of [...indexes].slice(0, 1)) {
      const normalizedIndex = indexPath.replace(/\/$/, '');
      if (visitedIndexes.has(normalizedIndex)) continue;
      visitedIndexes.add(normalizedIndex);
      const indexDoc = (await fetchPage(ctx, indexPath)).doc;
      collect(indexDoc);
      await fetchRemainingPages(indexPath, indexDoc);
    }

    if (values.size === 0) {
      throw Park.error('PARSE', '分类列表解析失败');
    }

    const rows: FeedOptionChoice[] = [];
    for (const [value, label] of values) {
      rows.push({ value, label });
    }
    cache = { time: Date.now(), values: rows };
    return rows;
  };
}
