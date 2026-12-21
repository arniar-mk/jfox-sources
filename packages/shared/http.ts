// Unified HTTP page fetcher with bounded in-memory caching for detail pages
// (eliminates the redundant detail() -> videos() double fetch in JFox) and
// strict public-HTTPS URL validation.

export const MAX_HTML_BYTES = 4 * 1024 * 1024;

export interface ParsedPage {
  html: string;
  doc: ParkDocument;
}

export interface PageClientOptions {
  /** Selector that indicates a soft-404 template returned with HTTP 200 (e.g. SupJav `.e404`). */
  notFoundSelector?: string;
  /** How long cached parameter-less GET pages (e.g. detail pages) stay warm. */
  cacheTtlMs?: number;
  /** Maximum number of cached pages kept in memory per adapter. */
  maxCacheEntries?: number;
}

export interface PageClient {
  getPage(
    ctx: ParkPluginContext,
    path: string,
    params?: Record<string, string | number | boolean | undefined>,
    options?: { cache?: boolean },
  ): Promise<ParsedPage>;
  clearCache(): void;
}

/** Validates a public HTTPS URL (allowing dynamic CDN hostnames) and optional pathname pattern. */
export function publicUrl(value: unknown, base: string, pathPattern?: RegExp): URL | null {
  if (typeof value !== 'string' && !(value instanceof URL)) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  const checked = Park.url.parse(url.href, base, [url.hostname]);
  if (!checked) return null;
  if (pathPattern && !pathPattern.test(checked.pathname)) return null;
  return checked;
}

export function createPageClient(baseUrl: string, siteName: string, options: PageClientOptions = {}): PageClient {
  const ttlMs = options.cacheTtlMs ?? 30_000;
  const maxEntries = options.maxCacheEntries ?? 8;
  const cache = new Map<string, { at: number; page: ParsedPage }>();

  const prune = (): void => {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (now - entry.at >= ttlMs) cache.delete(key);
    }
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  return {
    async getPage(ctx, path, params = {}, reqOptions = {}) {
      const hasParams = Object.keys(params).some((k) => params[k] !== undefined);
      const useCache = reqOptions.cache === true && !hasParams;
      if (useCache) {
        const hit = cache.get(path);
        if (hit && Date.now() - hit.at < ttlMs) {
          return hit.page;
        }
      }

      const response = await ctx.http.get(baseUrl + path, { params });
      if (response.status === 404) {
        throw Park.error('NOT_FOUND', '影片不存在');
      }
      if (!response.ok) {
        throw Park.error('HTTP', `${siteName} HTTP {value0}`, {
          params: { value0: response.status },
          status: response.status,
        });
      }
      if (response.body.length > MAX_HTML_BYTES) {
        throw Park.error('PARSE', '影片页面过大');
      }

      const doc = Park.html.parse(response.body);
      if (options.notFoundSelector && doc.querySelector(options.notFoundSelector)) {
        throw Park.error('NOT_FOUND', '影片不存在');
      }

      const page: ParsedPage = { html: response.body, doc };
      if (useCache) {
        prune();
        cache.set(path, { at: Date.now(), page });
      }
      return page;
    },
    clearCache() {
      cache.clear();
    },
  };
}
