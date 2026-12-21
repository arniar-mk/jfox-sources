/* jfox-sources:av123 v1.4.0 — built from adapters/av123.ts */
"use strict";
(() => {
  // <define:__JFOX_SOURCE_DOMAINS__>
  var define_JFOX_SOURCE_DOMAINS_default = ["123av.com", "sadie-shop.site"];

  // packages/shared/hls.ts
  function isHlsUrl(url) {
    return url !== null && /\.m3u8$/i.test(url.pathname);
  }

  // packages/shared/html.ts
  var DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
  function unpackLiteral(value) {
    return value.replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|[\\/'"nrt])/gi, (_, esc) => {
      const first = esc[0];
      if (first === "u" || first === "x") {
        return String.fromCharCode(parseInt(esc.slice(1), 16));
      }
      if (esc === "n") return "\n";
      if (esc === "r") return "\r";
      if (esc === "t") return "	";
      return esc;
    });
  }
  function parseMaxPage(doc, currentPage, selector, pattern) {
    let maxPage = currentPage;
    for (const link of doc.querySelectorAll(selector)) {
      const href = link.getAttribute("href") ?? "";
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
  function formatDuration(value) {
    if (value === null || value === void 0 || value === "") return "";
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value <= 0) return "";
      const n = Math.floor(value);
      const h = Math.floor(n / 3600);
      const m = Math.floor(n / 60) % 60;
      const s = n % 60;
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    const trimmed = String(value).trim();
    if (/^\d+$/.test(trimmed)) {
      return formatDuration(Number(trimmed));
    }
    const match = /\b(?:\d{1,3}:)?\d{1,2}:\d{2}\b/.exec(trimmed);
    return match ? match[0] : "";
  }
  function cleanPersonName(raw) {
    const trimmed = raw.normalize("NFKC").trim();
    const cleaned = trimmed.replace(/\s*[（(][^()（）]+[）)]\s*$/, "").trim();
    return cleaned || trimmed;
  }
  function cleanDirectoryName(raw) {
    const normalized = raw.normalize("NFKC").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s*<[^>]*>\s*/g, " ").replace(/\s+[\d,]+\s*(?:个视频|部影片|部|videos?)?$/i, "").replace(/\s+/g, " ").trim();
    return normalized || raw.trim();
  }

  // packages/shared/identity.ts
  var STANDARD_CODE_RE = /^(?:\d{0,4}[a-z]{2,12}-\d{2,8}[a-z]?|fc2-ppv-\d{2,12})$/i;
  var ID_EDITION_SUFFIX_RE = /(?:-(?:uncensored-leaked|uncensored-leak|uncensored|chinese-subtitle|english-subtitle|c))+$/i;
  function normalizeWorkCode(raw) {
    const cleaned = String(raw || "").trim().replace(/^FC2[- _]?PPV[- _]?/i, "FC2-PPV-").toUpperCase();
    return STANDARD_CODE_RE.test(cleaned) ? cleaned : "";
  }
  function extractEditions(rawText, options) {
    const editions = [];
    const text = String(rawText || "");
    const id = String(options?.id || "");
    if (/uncensored-leaked|uncensored-leak|无码流出|無碼流出/i.test(text)) {
      editions.push("\u65E0\u7801\u6D41\u51FA");
    } else if (/uncensored-jav|uncensored|无码破解|無碼破解|reducing-mosaic|无码|無碼|無修正/i.test(text)) {
      editions.push("\u65E0\u7801");
    } else if (options?.strictCensored && /有码|有碼|^censored$|censored-jav/i.test(options.strictCensored.trim())) {
      editions.push("\u6709\u7801");
    }
    const hasChineseIdSuffix = id !== "" && /-c$/i.test(id) && STANDARD_CODE_RE.test(id.replace(/-c$/i, ""));
    if (hasChineseIdSuffix || /chinese-subtitles?|中文字幕|中文\s*字幕/i.test(text)) {
      editions.push("\u4E2D\u6587\u5B57\u5E55");
    }
    if (/english-subtitles?|英文字幕/i.test(text)) {
      editions.push("\u82F1\u6587\u5B57\u5E55");
    }
    return editions;
  }
  function identityFromId(id, labels = "") {
    const normalizedId = String(id || "").toLowerCase();
    const baseCode = normalizedId.replace(ID_EDITION_SUFFIX_RE, "");
    const workCode = normalizeWorkCode(baseCode);
    const editions = extractEditions(normalizedId + " " + labels, {
      id: normalizedId,
      strictCensored: labels
    });
    return { workCode, editions };
  }

  // packages/shared/http.ts
  var MAX_HTML_BYTES = 4 * 1024 * 1024;
  function publicUrl(value, base, pathPattern) {
    if (typeof value !== "string" && !(value instanceof URL)) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    let url;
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
  function createPageClient(baseUrl, siteName, options = {}) {
    const ttlMs = options.cacheTtlMs ?? 3e4;
    const maxEntries = options.maxCacheEntries ?? 8;
    const cache = /* @__PURE__ */ new Map();
    const prune = () => {
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (now - entry.at >= ttlMs) cache.delete(key);
      }
      while (cache.size > maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest === void 0) break;
        cache.delete(oldest);
      }
    };
    return {
      async getPage(ctx, path, params = {}, reqOptions = {}) {
        const hasParams = Object.keys(params).some((k) => params[k] !== void 0);
        const useCache = reqOptions.cache === true && !hasParams;
        if (useCache) {
          const hit = cache.get(path);
          if (hit && Date.now() - hit.at < ttlMs) {
            return hit.page;
          }
        }
        const response = await ctx.http.get(baseUrl + path, { params });
        if (response.status === 404) {
          throw Park.error("NOT_FOUND", "\u5F71\u7247\u4E0D\u5B58\u5728");
        }
        if (!response.ok) {
          throw Park.error("HTTP", `${siteName} HTTP {value0}`, {
            params: { value0: response.status },
            status: response.status
          });
        }
        if (response.body.length > MAX_HTML_BYTES) {
          throw Park.error("PARSE", "\u5F71\u7247\u9875\u9762\u8FC7\u5927");
        }
        const doc = Park.html.parse(response.body);
        if (options.notFoundSelector && doc.querySelector(options.notFoundSelector)) {
          throw Park.error("NOT_FOUND", "\u5F71\u7247\u4E0D\u5B58\u5728");
        }
        const page = { html: response.body, doc };
        if (useCache) {
          prune();
          cache.set(path, { at: Date.now(), page });
        }
        return page;
      },
      clearCache() {
        cache.clear();
      }
    };
  }

  // packages/shared/schema.ts
  var CANONICAL_FEED_LABELS = {
    recommended: "\u63A8\u8350",
    "today-hot": "\u4ECA\u65E5\u70ED\u95E8",
    hot: "\u672C\u5468\u70ED\u95E8",
    "monthly-hot": "\u672C\u6708\u70ED\u95E8",
    new: "\u6700\u8FD1\u66F4\u65B0",
    release: "\u6700\u65B0\u4E0A\u5E02",
    chinese: "\u4E2D\u6587\u5B57\u5E55",
    uncensored: "\u65E0\u7801",
    categories: "\u5206\u7C7B"
  };
  var DEFAULT_QUALITY_SETTING = [
    {
      key: "quality",
      type: "select",
      label: "\u9ED8\u8BA4\u6E05\u6670\u5EA6",
      default: "1080",
      options: [
        { value: "1080", label: "1080P" },
        { value: "720", label: "720P" },
        { value: "480", label: "480P" }
      ]
    }
  ];
  var DEFAULT_LANGUAGE_SETTING = {
    key: "language",
    type: "select",
    label: "\u5185\u5BB9\u8BED\u8A00",
    default: "cn",
    options: [
      { value: "cn", label: "\u7B80\u4F53\u4E2D\u6587" },
      { value: "en", label: "English" },
      { value: "ja", label: "\u65E5\u672C\u8A9E" }
    ]
  };
  function makeFeed(key, options) {
    return options ? { key, label: CANONICAL_FEED_LABELS[key], options } : { key, label: CANONICAL_FEED_LABELS[key] };
  }
  function makeCategoryFeed() {
    return makeFeed("categories", [
      {
        key: "category",
        label: "\u5206\u7C7B",
        type: "select",
        default: "",
        dynamic: true,
        values: []
      }
    ]);
  }
  function makeRanking(key) {
    return {
      key,
      label: CANONICAL_FEED_LABELS[key],
      category: "jav",
      section: "site",
      metric: "\u7AD9\u5185\u70ED\u95E8",
      feed: key
    };
  }

  // packages/shared/register.ts
  function registerJavAdapter(adapter) {
    const definition = {
      ...adapter.i18n ? { i18n: adapter.i18n } : {},
      key: adapter.key,
      name: adapter.name,
      version: adapter.version,
      minAppVersion: adapter.minAppVersion ?? "0.13.6",
      type: "video",
      category: "jav",
      color: adapter.color,
      description: adapter.description,
      homepage: adapter.homepage,
      domains: adapter.domains,
      language: adapter.language,
      network: adapter.network,
      media: adapter.media,
      imageHeaders: adapter.imageHeaders,
      linkPatterns: adapter.linkPatterns,
      idPattern: adapter.idPattern,
      idExample: adapter.idExample,
      defaultFeed: adapter.defaultFeed,
      feeds: adapter.feeds,
      ...adapter.rankings ? { rankings: adapter.rankings } : {},
      searchHint: adapter.searchHint ?? "\u641C\u7D22\u756A\u53F7\u3001\u4F5C\u54C1\u540D\u6216\u6F14\u5458",
      ...adapter.searchFilters ? { searchFilters: adapter.searchFilters } : {},
      settings: adapter.settings ?? DEFAULT_QUALITY_SETTING,
      feed(key, req = {}) {
        return adapter.feed(this, key, req);
      },
      search(req = {}) {
        return adapter.search(this, req);
      },
      detail(id) {
        return adapter.detail(this, id);
      },
      videos(id, episodeId) {
        return adapter.videos(this, id, episodeId);
      }
    };
    if (adapter.categoryOptions) {
      const getOptions = adapter.categoryOptions;
      definition.filterOptions = function(req) {
        return getOptions(this, req);
      };
    }
    if (adapter.ranking) {
      const getRanking = adapter.ranking;
      definition.ranking = function(board, req = {}) {
        return getRanking(this, board, req);
      };
    }
    if (adapter.related) {
      const getRelated = adapter.related;
      definition.related = function(id, req = {}) {
        return getRelated(this, id, req);
      };
    }
    if (adapter.account) {
      const acc = adapter.account;
      definition.account = {
        type: acc.type,
        title: acc.title,
        hint: acc.hint,
        loginUrl: acc.loginUrl,
        cookieUrl: acc.cookieUrl,
        fields: acc.fields,
        login(values) {
          return acc.login(this, values);
        },
        logout() {
          return acc.logout(this);
        },
        status() {
          return acc.status(this);
        }
      };
    }
    if (adapter.interaction) {
      const handleInteraction = adapter.interaction;
      definition.interaction = function(id, req = {}) {
        return handleInteraction(this, id, req);
      };
    }
    Park.register(definition);
    if (adapter.subscriptions) {
      Park.enableUpdateSubscriptions(Park.__pending, { ...adapter.subscriptions });
    }
  }

  // adapters/av123.ts
  function siteLang(ctx) {
    const value = String(ctx.config.language ?? "").toLowerCase();
    return value === "en" || value === "ja" ? value : "cn";
  }
  function localizePath(path, lang) {
    return path.replace(/^\/(?:cn|en|ja)(?=\/)/, `/${lang}`);
  }
  var BASE = "https://123av.com";
  var ORIGIN = new URL(BASE).origin;
  var HOST = new URL(BASE).hostname;
  var ESCAPED_HOST = HOST.replace(/\./g, "\\.");
  var ID_RE = /^[a-z0-9][a-z0-9_-]{1,120}$/;
  var CARD_PATH_RE = /^\/(?:cn|en|ja)\/v\/([a-z0-9][a-z0-9_-]{1,120})(?:[?#]|$)/;
  var SEARCH_CATEGORY_RE = /^\/(?:cn|en|ja)\/(?:genres|actresses|makers|series|directors|labels|tags)\/[a-z0-9_%+-]+$/i;
  var GENRE_PATH_RE = /^\/(?:cn|en|ja)\/genres\/([a-z0-9-]{1,100})$/;
  var MAKER_PATH_RE = /^\/(?:cn|en|ja)\/makers\/[a-z0-9_%+-]+$/i;
  var ACTRESS_PATH_RE = /^\/(?:cn|en|ja)\/actresses\/[a-z0-9_%+-]+$/i;
  var AVATAR_STYLE_RE = /url\(\s*['"]?(https?:\/\/[^'")]+)['"]?\s*\)/i;
  var EPISODE_URL_RE = /^https:\/\/sadie-shop\.site\/e\/([a-z0-9_]+)(?:\?[^\s#]*)?$/i;
  var SEARCH_SORTS = /* @__PURE__ */ new Set(["relevant", "release_date", "recent", "hot", "today", "week", "month"]);
  var pages = createPageClient(BASE, "123AV", { cacheTtlMs: 3e4, maxCacheEntries: 8 });
  var DIR_CACHE_TTL_MS = 5 * 6e4;
  var makerDirCache = /* @__PURE__ */ new Map();
  var actorDirCache = /* @__PURE__ */ new Map();
  function parseMakers(doc, lang) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const a of doc.querySelectorAll("a.mcard[href]")) {
      const rawHref = (a.getAttribute("href") ?? "").split(/[?#]/)[0] ?? "";
      if (!MAKER_PATH_RE.test(rawHref)) continue;
      const path = localizePath(rawHref, lang);
      const label = cleanDirectoryName(Park.html.text(a.querySelector(".mcard__name")) || Park.html.text(a));
      if (!label || seen.has(path)) continue;
      seen.add(path);
      out.push({ value: path, label });
    }
    return out;
  }
  function parseActresses(doc, lang) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const card of doc.querySelectorAll(".actress")) {
      const nameLink = card.querySelector("a.actress__name[href]");
      const rawHref = (nameLink?.getAttribute("href") ?? "").split(/[?#]/)[0] ?? "";
      if (!ACTRESS_PATH_RE.test(rawHref)) continue;
      const path = localizePath(rawHref, lang);
      const name = cleanPersonName(Park.html.text(nameLink));
      if (!name || seen.has(path)) continue;
      seen.add(path);
      const avatarLink = card.querySelector("a.actress__avatar");
      const styleMatch = AVATAR_STYLE_RE.exec(avatarLink?.getAttribute("style") ?? "");
      const img = card.querySelector("img");
      const rawAvatar = styleMatch?.[1] || img?.getAttribute("data-src") || img?.getAttribute("src") || "";
      const avatar = publicUrl(rawAvatar, BASE)?.href;
      const metaText = Park.html.text(card.querySelector("a.actress__meta"));
      const countMatch = /\b(\d[\d,]*)\b/.exec(metaText);
      const subtitle = countMatch ? countMatch[1].replace(/,/g, "") : void 0;
      out.push({
        kind: "actress",
        name,
        ...avatar ? { avatar } : {},
        ...subtitle ? { subtitle } : {},
        url: `${ORIGIN}${path}`,
        path
      });
    }
    return out;
  }
  async function av123Feed(ctx, key, req) {
    const lang = siteLang(ctx);
    if (key === "categories") {
      const category = String(req.options?.category ?? "");
      if (category && !/^[a-z0-9-]{1,100}$/.test(category)) throw Park.error("CONFIG", "\u5206\u7C7B\u65E0\u6548");
      return listing(ctx, category ? `/${lang}/genres/${category}` : `/${lang}/recent`, req);
    }
    if (key === "recommended") return recommendations(ctx, req);
    const routes = {
      "today-hot": `/${lang}/hot`,
      hot: `/${lang}/hot`,
      new: `/${lang}/recent`,
      release: `/${lang}/new`
    };
    const path = routes[key];
    if (!path) throw Park.error("CONFIG", "\u672A\u77E5\u89C6\u9891\u5217\u8868");
    return listing(ctx, path, req);
  }
  var recConfig = null;
  var recUser = null;
  var recPages = /* @__PURE__ */ new Map();
  function validId(id) {
    const value = String(id ?? "").toLowerCase();
    if (!ID_RE.test(value)) throw Park.error("NOT_FOUND", "\u5F71\u7247\u7F16\u53F7\u65E0\u6548");
    return value;
  }
  function parseCards(doc) {
    const items = [];
    for (const card of doc.querySelectorAll(".card")) {
      const a = card.querySelector(".card__title a[href]");
      const img = card.querySelector("img.card__img");
      const match = a ? CARD_PATH_RE.exec(a.getAttribute("href") ?? "") : null;
      const title = Park.html.text(a);
      const cover = publicUrl(img?.getAttribute("src"), BASE)?.href ?? "";
      if (!match || !title || items.some((i) => i.id === match[1])) continue;
      const duration = formatDuration(Park.html.text(card.querySelector(".card__dur")));
      const badge = Park.html.text(card.querySelector(".card__badge"));
      items.push({
        id: match[1],
        title,
        cover,
        coverAspect: 16 / 9,
        ...duration ? { duration } : {},
        ...identityFromId(match[1], badge)
      });
    }
    return items;
  }
  function parseVariants(doc, id) {
    const code = identityFromId(id).workCode;
    if (!code) return [];
    const items = [];
    for (const a of doc.querySelectorAll("a[href]")) {
      let url;
      try {
        url = new URL(a.getAttribute("href") ?? "", BASE);
      } catch {
        continue;
      }
      const match = /^\/(?:cn|en|ja)\/v\/([a-z0-9][a-z0-9_-]{1,120})$/.exec(url.pathname);
      if (url.origin !== ORIGIN || url.search || url.hash || !match || match[1] === id || items.some((item) => item.id === match[1])) {
        continue;
      }
      const label = a.classList.contains("watch__version") ? Park.html.text(a) : "";
      const identity = identityFromId(match[1], label);
      if (identity.workCode === code) {
        items.push({
          id: match[1],
          title: Park.html.text(a) || match[1].toUpperCase(),
          ...identity
        });
      }
    }
    return items;
  }
  async function listing(ctx, path, req, params = {}) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const { doc } = await pages.getPage(ctx, path, {
      ...params,
      ...page > 1 ? { page: String(page) } : {}
    });
    const totalPages = parseMaxPage(doc, page, "a[href]", /[?&]page=(\d+)(?:&|$)/);
    return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
  }
  function parseEpisodes(doc) {
    const node = doc.querySelector(".watch__main[x-data]");
    const match = node ? /^player\(JSON\.parse\('((?:\\.|[^'\\])*)'\)/.exec(node.getAttribute("x-data") ?? "") : null;
    if (!match) return [];
    let data;
    try {
      data = JSON.parse(unpackLiteral(match[1]));
    } catch {
      return [];
    }
    if (!Array.isArray(data) || data.length > 100) return [];
    return data.filter(
      (entry) => Boolean(entry) && typeof entry.url === "string" && EPISODE_URL_RE.test(entry.url)
    );
  }
  async function recPost(ctx, key, path, json) {
    const ua = "Mozilla/5.0";
    const timestamp = String(Math.floor(Date.now() / 1e3));
    let hash = 0;
    for (const ch of key + timestamp + ua) {
      hash = (hash << 5) - hash + ch.charCodeAt(0) | 0;
    }
    try {
      const response = await ctx.http.post("https://rec2.123av.com" + path, {
        mode: "native",
        headers: { "User-Agent": ua },
        params: { timestamp, signature: (hash >>> 0).toString(16) },
        json
      });
      if (!response.ok || response.body.length > 1024 * 1024) return null;
      return JSON.parse(response.body);
    } catch {
      return null;
    }
  }
  async function recItems(data, lang = "cn") {
    const entries = Array.isArray(data.recomms) ? data.recomms.slice(0, 100) : [];
    const valid = entries.filter(
      (item) => Boolean(item) && typeof item.code === "string" && ID_RE.test(item.code.toLowerCase())
    );
    if (!valid.length) return [];
    const hashes = await Park.crypto.md5Hex(valid.map((item) => item.code.toLowerCase()));
    return valid.map((item, idx) => {
      const id = item.code.toLowerCase();
      const duration = formatDuration(item.duration);
      const localized = lang === "en" ? item.title_en : lang === "ja" ? item.title_ja : item.title_cn;
      return {
        id,
        title: localized ? `${item.code} \u2014 ${localized}` : item.code,
        ...identityFromId(id),
        cover: `https://icdn.123av.me/img2/s360/${hashes[idx].slice(0, 2)}/${id}/cover.jpg`,
        coverAspect: 16 / 9,
        ...duration ? { duration } : {}
      };
    });
  }
  async function loadRelatedItems(ctx, doc, id, lang) {
    const node = doc.querySelector('[x-data^="recommendation("]');
    const config = node?.getAttribute("x-data") ?? "";
    const key = /\bkey:\s*'([a-f0-9-]{36})'/.exec(config);
    if (!key || !config.includes("base: 'https://rec2.123av.com'") || !config.includes("scenario: 'watch-similar'")) {
      return [];
    }
    if (!recUser) recUser = await Park.crypto.uuid();
    const data = await recPost(ctx, key[1], `/items/${encodeURIComponent(id)}/items`, {
      count: 12,
      target_user: recUser,
      included_properties: ["code", "title_cn", "title_en", "title_ja", "duration"]
    });
    return data ? (await recItems(data, lang)).filter((item) => item.id !== id) : [];
  }
  async function recommendations(ctx, req) {
    const lang = siteLang(ctx);
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    if (page === 1 || !recConfig) {
      const { doc } = await pages.getPage(ctx, `/${lang}`);
      const node = doc.querySelector('[x-data^="recSections("]');
      const config = node?.getAttribute("x-data") ?? "";
      const key = /\bkey:\s*'([a-f0-9-]{36})'/.exec(config);
      if (!key || !config.includes("base: 'https://rec2.123av.com'")) {
        return listing(ctx, `/${lang}/hot`, req);
      }
      recConfig = { key: key[1], user: await Park.crypto.uuid() };
      recPages = /* @__PURE__ */ new Map();
    }
    const previous = page > 1 ? recPages.get(page - 1) : void 0;
    if (page > 1 && !previous) {
      throw Park.error("CONFIG", "\u8BF7\u5237\u65B0\u63A8\u8350\u5217\u8868\u540E\u91CD\u8BD5");
    }
    const path = previous ? `/next/items/${encodeURIComponent(previous)}` : `/users/${recConfig.user}/items`;
    const data = await recPost(
      ctx,
      recConfig.key,
      path,
      previous ? { count: 12 } : { count: 12, scenario: "home-recommended", included_properties: ["code", "title_cn", "title_en", "title_ja", "duration"] }
    );
    if (!data) {
      if (page === 1) return listing(ctx, `/${lang}/hot`, req);
      throw Park.error("HTTP", "\u63A8\u8350\u5217\u8868\u6682\u4E0D\u53EF\u7528");
    }
    const items = await recItems(data, lang);
    const cursor = typeof data.recomm_id === "string" && /^[a-f0-9]{16,128}$/.test(data.recomm_id) ? data.recomm_id : "";
    if (cursor) recPages.set(page, cursor);
    if (recPages.size > 100) {
      const oldest = recPages.keys().next().value;
      if (oldest !== void 0) recPages.delete(oldest);
    }
    return { items, page, hasNext: items.length > 0 && Boolean(cursor) };
  }
  registerJavAdapter({
    key: "av123",
    name: "123AV",
    version: "1.4.0",
    color: "#EF4444",
    description: "JAV \u89C6\u9891\uFF0C\u652F\u6301\u63A8\u8350\u3001\u70ED\u95E8\u3001\u6392\u5E8F\u641C\u7D22\u4E0E\u591A\u7EBF\u8DEF HLS \u64AD\u653E",
    language: "zh-Hans",
    homepage: ORIGIN,
    domains: define_JFOX_SOURCE_DOMAINS_default,
    network: { mode: "browser", origin: ORIGIN, vpnHint: true },
    media: { mode: "native", scope: "session", origin: "https://sadie-shop.site" },
    imageHeaders: { Referer: `${ORIGIN}/` },
    linkPatterns: [`${ESCAPED_HOST}/(?:en|cn|tw|ja|ko|th|ms|id|fil|hi|vi|de|fr)/v/([a-z0-9][a-z0-9_-]{1,120})(?:[/?#]|$)`],
    idPattern: "^[a-z0-9][a-z0-9_-]{1,120}$",
    idExample: "ipzz-964",
    defaultFeed: "hot",
    feeds: [
      makeFeed("today-hot"),
      makeFeed("hot"),
      makeFeed("new"),
      makeFeed("release"),
      makeFeed("recommended"),
      makeCategoryFeed()
    ],
    rankings: [
      makeRanking("today-hot"),
      makeRanking("hot"),
      {
        key: "actresses",
        kind: "actress",
        label: "\u5973\u6F14\u5458",
        category: "jav",
        section: "site",
        metric: "\u7AD9\u5185\u6392\u884C",
        options: [
          {
            key: "sort",
            label: "\u6392\u5E8F",
            type: "select",
            default: "views",
            values: [
              { value: "views", label: "\u70ED\u95E8" },
              { value: "count", label: "\u4F5C\u54C1\u6570" }
            ]
          },
          { key: "q", label: "\u641C\u7D22", type: "text", default: "" }
        ]
      }
    ],
    settings: [...DEFAULT_QUALITY_SETTING, DEFAULT_LANGUAGE_SETTING],
    searchFilters: [
      {
        key: "sort",
        label: "\u6392\u5E8F",
        default: "relevant",
        values: [
          { value: "relevant", label: "\u76F8\u5173\u5EA6" },
          { value: "release_date", label: "\u53D1\u884C\u65E5\u671F" },
          { value: "recent", label: "\u6700\u8FD1\u6DFB\u52A0" },
          { value: "hot", label: "\u70ED\u95E8" },
          { value: "today", label: "\u4ECA\u5929" },
          { value: "week", label: "\u672C\u5468" },
          { value: "month", label: "\u672C\u6708" }
        ]
      },
      { key: "maker", label: "\u5382\u5546", type: "select", default: "", dynamic: true, values: [] },
      { key: "actor", label: "\u6F14\u5458", type: "select", default: "", dynamic: true, values: [] }
    ],
    i18n: {
      "zh-Hant": {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u63A8\u8350\u3001\u70ED\u95E8\u3001\u6392\u5E8F\u641C\u7D22\u4E0E\u591A\u7EBF\u8DEF HLS \u64AD\u653E": "JAV \u5F71\u7247\uFF0C\u652F\u63F4\u63A8\u85A6\u3001\u71B1\u9580\u3001\u6392\u5E8F\u641C\u5C0B\u8207\u591A\u7DDA\u8DEF HLS \u64AD\u653E"
      },
      en: {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u63A8\u8350\u3001\u70ED\u95E8\u3001\u6392\u5E8F\u641C\u7D22\u4E0E\u591A\u7EBF\u8DEF HLS \u64AD\u653E": "JAV videos with recommendations, popular feeds, sorted search and HLS playback"
      },
      es: {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u63A8\u8350\u3001\u70ED\u95E8\u3001\u6392\u5E8F\u641C\u7D22\u4E0E\u591A\u7EBF\u8DEF HLS \u64AD\u653E": "Videos JAV con recomendaciones, tendencias, b\xFAsqueda ordenada y reproducci\xF3n HLS"
      }
    },
    validId,
    async categoryOptions(ctx, req) {
      const lang = siteLang(ctx);
      if (req.scope === "search" && req.filter === "maker") {
        const keyword = typeof req.keyword === "string" ? req.keyword.trim() : "";
        if (keyword) {
          const { doc: doc2 } = await pages.getPage(ctx, `/${lang}/makers`, { q: keyword });
          return parseMakers(doc2, lang).slice(0, 60);
        }
        const cached = makerDirCache.get(lang);
        if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) return cached.items;
        const items = [];
        const seen2 = /* @__PURE__ */ new Set();
        const first = await pages.getPage(ctx, `/${lang}/makers`, { sort: "count" });
        const collect = (doc2) => {
          for (const item of parseMakers(doc2, lang)) {
            if (seen2.has(item.value) || items.length >= 240) continue;
            seen2.add(item.value);
            items.push(item);
          }
        };
        collect(first.doc);
        const totalPages = Math.min(parseMaxPage(first.doc, 1, "a[href]", /[?&]page=(\d+)(?:&|$)/), 4);
        if (totalPages >= 2 && items.length < 240) {
          const rest = await Promise.all(
            Array.from(
              { length: totalPages - 1 },
              (_, i) => pages.getPage(ctx, `/${lang}/makers`, { sort: "count", page: String(i + 2) }).then((res) => res.doc).catch(() => null)
            )
          );
          for (const doc2 of rest) {
            if (doc2 && items.length < 240) collect(doc2);
          }
        }
        if (items.length) makerDirCache.set(lang, { at: Date.now(), items });
        return items;
      }
      if (req.scope === "search" && req.filter === "actor") {
        const scrapeLang = lang === "en" ? "en" : "ja";
        const keyword = typeof req.keyword === "string" ? req.keyword.trim() : "";
        if (keyword) {
          const { doc: doc2 } = await pages.getPage(ctx, `/${scrapeLang}/actresses`, { q: keyword });
          return parseActresses(doc2, lang).slice(0, 60).map((item) => ({ value: item.path, label: item.name }));
        }
        const cached = actorDirCache.get(lang);
        if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) return cached.items;
        const items = [];
        const seen2 = /* @__PURE__ */ new Set();
        const first = await pages.getPage(ctx, `/${scrapeLang}/actresses`, { sort: "views" });
        const collect = (doc2) => {
          for (const item of parseActresses(doc2, lang)) {
            if (seen2.has(item.path) || items.length >= 120) continue;
            seen2.add(item.path);
            items.push({ value: item.path, label: item.name });
          }
        };
        collect(first.doc);
        const totalPages = Math.min(parseMaxPage(first.doc, 1, "a[href]", /[?&]page=(\d+)(?:&|$)/), 5);
        if (totalPages >= 2 && items.length < 120) {
          const rest = await Promise.all(
            Array.from(
              { length: totalPages - 1 },
              (_, i) => pages.getPage(ctx, `/${scrapeLang}/actresses`, { sort: "views", page: String(i + 2) }).then((res) => res.doc).catch(() => null)
            )
          );
          for (const doc2 of rest) {
            if (doc2 && items.length < 120) collect(doc2);
          }
        }
        if (items.length) actorDirCache.set(lang, { at: Date.now(), items });
        return items;
      }
      if (req.scope !== "feed" || req.feed !== "categories" || req.filter !== "category") return [];
      const { doc } = await pages.getPage(ctx, `/${lang}/genres`);
      const options = [{ value: "", label: "\u5168\u90E8" }];
      const seen = /* @__PURE__ */ new Set();
      for (const a of doc.querySelectorAll("a[href]")) {
        const match = GENRE_PATH_RE.exec(a.getAttribute("href") ?? "");
        const label = Park.html.text(a).replace(/\s+[\d,]+$/, "").trim();
        if (!match || !label || seen.has(match[1])) continue;
        seen.add(match[1]);
        options.push({ value: match[1], label });
        if (options.length >= 500) break;
      }
      if (!seen.size) throw Park.error("PARSE", "\u672A\u627E\u5230\u5206\u7C7B");
      return options;
    },
    async ranking(ctx, board, req) {
      if (board === "actresses") {
        const lang = siteLang(ctx);
        const scrapeLang = lang === "en" ? "en" : "ja";
        const page = Math.max(1, Math.floor(Number(req.page) || 1));
        const opts = req.options && typeof req.options === "object" ? req.options : {};
        const sort = opts.sort === "count" ? "count" : "views";
        const q = typeof opts.q === "string" ? opts.q.trim() : "";
        const { doc } = await pages.getPage(ctx, `/${scrapeLang}/actresses`, {
          sort,
          ...q ? { q } : {},
          ...page > 1 ? { page: String(page) } : {}
        });
        const items = parseActresses(doc, lang).map(({ path: _path, ...rest }) => {
          void _path;
          return rest;
        });
        const totalPages = parseMaxPage(doc, page, "a[href]", /[?&]page=(\d+)(?:&|$)/);
        return { items, page, totalPages, hasNext: page < totalPages };
      }
      return av123Feed(ctx, board, req);
    },
    async feed(ctx, key, req) {
      return av123Feed(ctx, key, req);
    },
    async search(ctx, req) {
      const lang = siteLang(ctx);
      const category = req.filters?.category;
      if (typeof category === "string" && SEARCH_CATEGORY_RE.test(category)) {
        const catSort = typeof req.filters?.sort === "string" ? req.filters.sort : "";
        if (catSort && !SEARCH_SORTS.has(catSort)) throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
        return listing(ctx, localizePath(category, lang), req, catSort && catSort !== "relevant" ? { sort: catSort } : {});
      }
      const keyword = String(req.keyword ?? "").trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      const sort = String(req.filters?.sort ?? "relevant");
      if (!SEARCH_SORTS.has(sort)) throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
      return listing(ctx, `/${lang}/search`, req, { keyword, sort });
    },
    async detail(ctx, rawId) {
      const id = validId(rawId);
      const lang = siteLang(ctx);
      const { doc } = await pages.getPage(ctx, `/${lang}/v/${id}`, {}, { cache: true });
      const title = Park.html.text(doc.querySelector("h1"));
      if (!title) throw Park.error("NOT_FOUND", "\u5F71\u7247\u4E0D\u5B58\u5728");
      const firstEpisode = parseEpisodes(doc)[0];
      const poster = firstEpisode ? /[?&]poster=([^&]+)/.exec(firstEpisode.url) : null;
      let rawCover = "";
      try {
        rawCover = poster ? decodeURIComponent(poster[1]) : "";
      } catch {
        rawCover = "";
      }
      const cover = publicUrl(rawCover, BASE)?.href || publicUrl(doc.querySelector('meta[property="og:image"]')?.getAttribute("content"), BASE)?.href || "";
      const identity = identityFromId(id);
      const codePrefix = identity.workCode ? identity.workCode.split("-")[0]?.toUpperCase() ?? "" : "";
      const actors = [];
      const actorTags = [];
      const seriesTags = [];
      const directorTags = [];
      const studioTags = [];
      const genreTags = [];
      let series = "";
      let director = "";
      let studio = "";
      let publisher = "";
      let duration = "";
      let uploaded = "";
      const pushUniqueTag = (bucket, tag) => {
        if (!bucket.some((item) => item.name === tag.name && item.filters.category === tag.filters.category)) {
          bucket.push(tag);
        }
      };
      for (const row of doc.querySelectorAll(".watch__info-row")) {
        const name = Park.html.text(row.querySelector("dt")).trim();
        const value = Park.html.text(row.querySelector("dd")).trim();
        if (name === "\u65F6\u957F" || name === "Duration" || name === "\u518D\u751F\u6642\u9593") duration = formatDuration(value) || value;
        if (name === "\u53D1\u5E03\u65E5\u671F" || name === "Release date" || name === "\u767A\u58F2\u65E5") uploaded = value;
        const links = [...row.querySelectorAll("a[href]")];
        let matchedLink = false;
        for (const a of links) {
          const path = a.getAttribute("href") ?? "";
          const rawLabel = Park.html.text(a).trim();
          if (!SEARCH_CATEGORY_RE.test(path) || !rawLabel) continue;
          const kindMatch = /^\/(?:cn|en|ja)\/(actresses|makers|labels|series|directors|genres|tags)\//.exec(path);
          if (!kindMatch) continue;
          matchedLink = true;
          const kind = kindMatch[1];
          if (kind === "actresses") {
            const clean = cleanPersonName(rawLabel);
            if (!actors.includes(clean)) actors.push(clean);
            pushUniqueTag(actorTags, { name: clean, keyword: "", filters: { category: path } });
          } else if (kind === "makers") {
            if (!studio) studio = rawLabel;
            pushUniqueTag(studioTags, { name: rawLabel, keyword: "", filters: { category: path } });
          } else if (kind === "labels") {
            if (!publisher) publisher = rawLabel;
          } else if (kind === "series") {
            if (!series) series = rawLabel;
            pushUniqueTag(seriesTags, { name: rawLabel, keyword: "", filters: { category: path } });
          } else if (kind === "directors") {
            const clean = cleanPersonName(rawLabel);
            if (!director) director = clean;
            pushUniqueTag(directorTags, { name: clean, keyword: "", filters: { category: path } });
          } else if (kind === "genres") {
            pushUniqueTag(genreTags, { name: rawLabel, keyword: "", filters: { category: path } });
          } else if (kind === "tags") {
            if (!codePrefix || rawLabel.toUpperCase() !== codePrefix) {
              pushUniqueTag(genreTags, { name: rawLabel, keyword: "", filters: { category: path } });
            }
          }
        }
        if (!matchedLink && value && value !== "-" && !/^n\/?a$/i.test(value)) {
          if ((name === "\u5BFC\u6F14" || name === "Director" || name === "\u76E3\u7763") && !director) director = cleanPersonName(value);
          else if ((name === "\u7CFB\u5217" || name === "Series" || name === "\u30B7\u30EA\u30FC\u30BA") && !series) series = value;
          else if ((name === "\u5236\u4F5C\u5546" || name === "Maker" || name === "\u30E1\u30FC\u30AB\u30FC") && !studio) studio = value;
          else if ((name === "\u53D1\u884C\u5546" || name === "Label" || name === "\u30EC\u30FC\u30D9\u30EB") && !publisher) publisher = value;
        }
      }
      if (!studio && publisher) studio = publisher;
      const tagGroups = [];
      if (genreTags.length) tagGroups.push({ namespace: "genre", label: "\u7C7B\u578B", tags: genreTags });
      if (actorTags.length) tagGroups.push({ namespace: "actor", label: "\u6F14\u5458", tags: actorTags });
      if (seriesTags.length) tagGroups.push({ namespace: "series", label: "\u7CFB\u5217", tags: seriesTags });
      if (directorTags.length) tagGroups.push({ namespace: "director", label: "\u5BFC\u6F14", tags: directorTags });
      if (studioTags.length) tagGroups.push({ namespace: "studio", label: "\u7247\u5546", tags: studioTags });
      return {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url: `${ORIGIN}/${lang}/v/${id}`,
        actors,
        authors: actors,
        ...series ? { series } : {},
        ...director ? { director } : {},
        ...studio ? { studio } : {},
        ...publisher ? { publisher } : {},
        ...duration ? { duration } : {},
        ...uploaded ? { releaseDate: uploaded, uploaded } : {},
        ...identity,
        variants: parseVariants(doc, id),
        description: Park.html.text(doc.querySelector(".watch__desc-text")),
        tags: tagGroups,
        related: await loadRelatedItems(ctx, doc, id, lang)
      };
    },
    async videos(ctx, rawId) {
      const id = validId(rawId);
      const lang = siteLang(ctx);
      const { doc } = await pages.getPage(ctx, `/${lang}/v/${id}`, {}, { cache: true });
      const episodes = parseEpisodes(doc);
      if (!episodes.length) throw Park.error("UNSUPPORTED", "\u64AD\u653E\u7EBF\u8DEF\u6682\u4E0D\u53EF\u7528");
      const streamOrigin = "https://sadie-shop.site";
      const quality = Number(ctx.config.quality) || 1080;
      for (const episode of episodes) {
        const tokenMatch = EPISODE_URL_RE.exec(episode.url);
        if (!tokenMatch) continue;
        const token = tokenMatch[1];
        const referer = `${streamOrigin}/e/${token}`;
        try {
          const response = await ctx.http.get(`${streamOrigin}/stream`, {
            mode: "native",
            params: { id: token },
            headers: { Referer: referer }
          });
          if (!response.ok || response.body.length > 1024 * 1024) continue;
          const data = JSON.parse(response.body);
          const parsedStream = publicUrl(data?.media?.stream, streamOrigin);
          if (!isHlsUrl(parsedStream)) continue;
          return [
            {
              url: parsedStream.href,
              quality,
              label: "\u539F\u753B",
              format: "hls",
              preferred: true,
              headers: { Referer: referer, Origin: streamOrigin }
            }
          ];
        } catch {
        }
      }
      throw Park.error("UNSUPPORTED", "\u6B64\u5F71\u7247\u6CA1\u6709\u53EF\u7528\u7684 HLS \u6E05\u6670\u5EA6");
    },
    subscriptions: {
      dimensions: [
        { key: "search", label: "\u641C\u7D22\u5173\u952E\u8BCD", hint: "\u8F93\u5165\u4F5C\u54C1\u3001\u4F5C\u8005\u6216\u8BDD\u9898\u5173\u952E\u8BCD" },
        { key: "filter", label: "\u6807\u7B7E\u6216\u4F5C\u8005\u7B5B\u9009", hint: "\u4ECE\u8BE6\u60C5\u9875\u6807\u7B7E\u83DC\u5355\u6DFB\u52A0" },
        { key: "code", label: "\u5B8C\u6574\u756A\u53F7", hint: "\u8BF7\u8F93\u5165\u5B8C\u6574\u756A\u53F7\uFF0C\u4F8B\u5982 ABP-123" },
        { key: "series", label: "\u7AD9\u70B9\u7CFB\u5217", hint: "\u8BF7\u4F7F\u7528\u8BE6\u60C5\u9875\u7684\u7CFB\u5217\u94FE\u63A5" }
      ],
      seriesPattern: "^/(?:cn|en|ja)/series/[a-z0-9_%+-]+$"
    }
  });
})();
