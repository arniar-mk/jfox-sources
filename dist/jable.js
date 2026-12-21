/* jfox-sources:jable v1.2.0 — built from adapters/jable.ts */
"use strict";
(() => {
  // <define:__JFOX_SOURCE_DOMAINS__>
  var define_JFOX_SOURCE_DOMAINS_default = ["jable.tv"];

  // packages/shared/hls.ts
  function isHlsUrl(url) {
    return url !== null && /\.m3u8$/i.test(url.pathname);
  }

  // packages/shared/html.ts
  var DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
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
  function extractIsoDate(value) {
    if (!value) return "";
    const match = /(?:^|\D)((?:20|19)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?:\D|$)/.exec(String(value));
    return match ? match[1] : "";
  }
  function cleanPersonName(raw) {
    const trimmed = raw.normalize("NFKC").trim();
    const cleaned = trimmed.replace(/\s*[（(][^()（）]+[）)]\s*$/, "").trim();
    return cleaned || trimmed;
  }
  function createCategoryDirectory(baseUrl, config, fetchPage) {
    let cache = null;
    const ttl = config.cacheTtlMs ?? 12e4;
    const maxItems = config.maxItems ?? 499;
    const origin = new URL(baseUrl).origin;
    return async (ctx) => {
      if (cache && Date.now() - cache.time < ttl) {
        return cache.values;
      }
      const values = /* @__PURE__ */ new Map();
      const visitedIndexes = /* @__PURE__ */ new Set([config.home.replace(/\/$/, "")]);
      const indexes = /* @__PURE__ */ new Set();
      const collect = (doc) => {
        for (const a of doc.querySelectorAll(config.selector ?? "a[href]")) {
          const rawHref = a.getAttribute("href");
          if (!rawHref) continue;
          let url;
          try {
            url = new URL(rawHref, baseUrl);
          } catch {
            continue;
          }
          if (url.origin !== origin || url.username || url.password || url.search || url.hash || /%2f|%5c|%2e|%00/i.test(url.pathname)) {
            continue;
          }
          try {
            if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(url.pathname))) continue;
          } catch {
            continue;
          }
          const label = Park.html.text(a).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").replace(/\s+[\d,]+$/, "").trim();
          const normalizedPath = url.pathname.replace(/\/$/, "");
          if (url.pathname.length <= 512 && config.leaf.test(url.pathname) && label && label.length <= 256 && !values.has(url.pathname)) {
            if (values.size < maxItems) values.set(url.pathname, label);
          } else if (config.index && config.index.test(url.pathname) && !visitedIndexes.has(normalizedPath)) {
            indexes.add(url.pathname);
          }
        }
      };
      const fetchRemainingPages = async (path, firstDoc2) => {
        if (!config.maxPages || config.maxPages <= 1 || !config.pagePattern || values.size >= maxItems) return;
        const totalPages = Math.min(parseMaxPage(firstDoc2, 1, "a[href]", config.pagePattern), config.maxPages);
        const batchSize = 4;
        for (let start = 2; start <= totalPages && values.size < maxItems; start += batchSize) {
          const end = Math.min(start + batchSize - 1, totalPages);
          const pageNumbers = [];
          for (let page = start; page <= end; page++) pageNumbers.push(page);
          const docs = await Promise.all(
            pageNumbers.map(
              (page) => fetchPage(ctx, path, { page: String(page) }).then((res) => res.doc).catch(() => null)
            )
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
        const normalizedIndex = indexPath.replace(/\/$/, "");
        if (visitedIndexes.has(normalizedIndex)) continue;
        visitedIndexes.add(normalizedIndex);
        const indexDoc = (await fetchPage(ctx, indexPath)).doc;
        collect(indexDoc);
        await fetchRemainingPages(indexPath, indexDoc);
      }
      if (values.size === 0) {
        throw Park.error("PARSE", "\u5206\u7C7B\u5217\u8868\u89E3\u6790\u5931\u8D25");
      }
      const rows = [];
      for (const [value, label] of values) {
        rows.push({ value, label });
      }
      cache = { time: Date.now(), values: rows };
      return rows;
    };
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

  // adapters/jable.ts
  var BASE = "https://jable.tv";
  var ORIGIN = new URL(BASE).origin;
  var HOST = new URL(BASE).hostname;
  var ESCAPED_HOST = HOST.replace(/\./g, "\\.");
  var ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
  var VIDEO_URL_RE = new RegExp(`^https:\\/\\/${ESCAPED_HOST}\\/videos\\/([a-z0-9][a-z0-9-]{1,120})\\/$`);
  var DETAIL_TAXONOMY_RE = new RegExp(
    `^https:\\/\\/${ESCAPED_HOST}(\\/(?:categories|tags|models)\\/[a-zA-Z0-9_%+-]+\\/)$`
  );
  var SEARCH_CATEGORY_RE = /^\/(?:categories|tags|models)\/[a-zA-Z0-9_%+-]+\/$/;
  var SEARCH_SORTS = /* @__PURE__ */ new Set(["", "post_date", "video_viewed", "most_favourited"]);
  var MODEL_PATH_RE = /^\/models\/(?!\d+\/$)[a-zA-Z0-9_%+-]+\/$/;
  var MODEL_CACHE_TTL_MS = 5 * 6e4;
  var modelDirCache = null;
  function parseJableModels(doc) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const extract = (scope, link) => {
      let url;
      try {
        url = new URL(link.getAttribute("href") ?? "", BASE);
      } catch {
        return;
      }
      if (url.origin !== ORIGIN || !MODEL_PATH_RE.test(url.pathname) || seen.has(url.pathname)) return;
      const titleEl = scope.querySelector(".title") ?? scope.querySelector("h6") ?? scope.querySelector("h5");
      const rawName = Park.html.text(titleEl) || Park.html.text(link) || scope.querySelector("img")?.getAttribute("alt") || "";
      const name = cleanPersonName(rawName.replace(/\s+\d[\d,]*\s*(?:部影片|部|videos?)$/i, "").trim());
      if (!name || name.length > 100) return;
      const img = scope.querySelector("img");
      const rawAvatar = img?.getAttribute("data-src") || img?.getAttribute("src") || "";
      const avatar = /^https:\/\//.test(rawAvatar) ? rawAvatar : void 0;
      const countMatch = /(\d[\d,]*)\s*(?:部影片|部|videos?)/i.exec(Park.html.text(scope));
      const subtitle = countMatch ? countMatch[1].replace(/,/g, "") : void 0;
      seen.add(url.pathname);
      out.push({
        kind: "actress",
        name,
        ...avatar ? { avatar } : {},
        ...subtitle ? { subtitle } : {},
        url: `${ORIGIN}${url.pathname}`,
        path: url.pathname
      });
    };
    for (const card of doc.querySelectorAll(".video-img-box, article, li")) {
      const matches = [];
      const localSeen = /* @__PURE__ */ new Set();
      for (const a of card.querySelectorAll("a[href]")) {
        let url;
        try {
          url = new URL(a.getAttribute("href") ?? "", BASE);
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
    for (const a of doc.querySelectorAll("a[href]")) {
      extract(a, a);
    }
    return out;
  }
  async function jableFeed(ctx, key, req) {
    if (key === "categories") {
      const category = String(req.options?.category ?? "");
      if (!category) return jableFeed(ctx, "hot", req);
      const rows = await categoryDirectory(ctx);
      if (!rows.some((row) => row.value === category)) {
        throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
      }
      return listing(ctx, category, req);
    }
    const routes = {
      "today-hot": ["/hot/", "video_viewed_today"],
      hot: ["/hot/", "video_viewed_week"],
      "monthly-hot": ["/hot/", "video_viewed_month"],
      new: ["/latest-updates/"],
      release: ["/new-release/"],
      chinese: ["/categories/chinese-subtitle/"]
    };
    const route = routes[key];
    if (!route) throw Park.error("CONFIG", "\u672A\u77E5\u89C6\u9891\u5217\u8868");
    return listing(ctx, route[0], req, route[1] ? { sort_by: route[1] } : {});
  }
  var pages = createPageClient(BASE, "JableTV", { cacheTtlMs: 3e4, maxCacheEntries: 8 });
  var categoryDirectory = createCategoryDirectory(
    BASE,
    {
      home: "/",
      leaf: /^\/categories\/[a-zA-Z0-9_%+-]+\/$/,
      index: /^\/categories\/?$/
    },
    (ctx, path) => pages.getPage(ctx, path)
  );
  function validId(id) {
    const value = String(id ?? "").toLowerCase();
    if (!ID_RE.test(value)) throw Park.error("NOT_FOUND", "\u5F71\u7247\u7F16\u53F7\u65E0\u6548");
    return value;
  }
  function parseCards(doc) {
    const items = [];
    for (const card of doc.querySelectorAll(".video-img-box")) {
      const a = card.querySelector(".detail a[href]");
      const img = card.querySelector(".img-box img");
      const match = a ? VIDEO_URL_RE.exec(a.getAttribute("href") ?? "") : null;
      const cover = img ? img.getAttribute("data-src") || img.getAttribute("src") || "" : "";
      const title = Park.html.text(a);
      if (!match || !title || !/^https:\/\//.test(cover) || items.some((i) => i.id === match[1])) continue;
      const labelNodes = [...card.querySelectorAll(".label, .badge")];
      const labels = labelNodes.map((node) => Park.html.text(node)).join(" ");
      const duration = formatDuration(Park.html.text(card.querySelector(".label")));
      items.push({
        id: match[1],
        title,
        cover,
        coverAspect: 16 / 9,
        ...duration ? { duration } : {},
        ...identityFromId(match[1], labels)
      });
    }
    return items;
  }
  async function listing(ctx, path, req, params = {}) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const { doc } = await pages.getPage(ctx, path + (page > 1 ? `${page}/` : ""), params);
    const totalPages = parseMaxPage(doc, page, ".pagination a[href]", /\/(\d+)\/(?:[?#]|$)/);
    return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
  }
  function extractUploaded(doc) {
    const ogDate = doc.querySelector('meta[property="og:video:release_date"]');
    const fromOg = extractIsoDate(ogDate?.getAttribute("content"));
    if (fromOg) return fromOg;
    const timeEl = doc.querySelector("time[datetime]");
    const fromTime = extractIsoDate(timeEl?.getAttribute("datetime"));
    if (fromTime) return fromTime;
    for (const el of doc.querySelectorAll(".video-info .inactive-color, .video-info .header-left span, .video-info .info-header span")) {
      const found = extractIsoDate(Park.html.text(el));
      if (found) return found;
    }
    return "";
  }
  registerJavAdapter({
    key: "jable",
    name: "JableTV",
    version: "1.2.0",
    color: "#14B8A6",
    description: "JAV \u89C6\u9891\uFF0C\u652F\u6301\u70ED\u95E8\u3001\u4E2D\u6587\u5B57\u5E55\u3001\u6392\u5E8F\u641C\u7D22\u4E0E HLS \u64AD\u653E",
    language: "zh-Hant",
    homepage: ORIGIN,
    domains: define_JFOX_SOURCE_DOMAINS_default,
    network: { mode: "browser", origin: ORIGIN, vpnHint: true },
    media: { mode: "native", scope: "session", origin: ORIGIN },
    imageHeaders: { Referer: `${ORIGIN}/` },
    linkPatterns: [`${ESCAPED_HOST}/videos/([a-z0-9][a-z0-9-]{1,120})(?:/|[?#]|$)`],
    idPattern: "^[a-z0-9][a-z0-9-]{1,120}$",
    idExample: "ipzz-961",
    defaultFeed: "hot",
    feeds: [
      makeFeed("today-hot"),
      makeFeed("hot"),
      makeFeed("monthly-hot"),
      makeFeed("new"),
      makeFeed("release"),
      makeFeed("chinese"),
      makeCategoryFeed()
    ],
    rankings: [
      makeRanking("today-hot"),
      makeRanking("hot"),
      makeRanking("monthly-hot"),
      {
        key: "actresses",
        kind: "actress",
        label: "\u5973\u4F18",
        category: "jav",
        section: "site",
        metric: "\u7AD9\u5185\u6392\u884C",
        options: [
          {
            key: "sort",
            label: "\u6392\u5E8F",
            type: "select",
            default: "popular",
            values: [
              { value: "popular", label: "\u70ED\u95E8" },
              { value: "count", label: "\u4F5C\u54C1\u6570" }
            ]
          },
          { key: "q", label: "\u641C\u7D22", type: "text", default: "" }
        ]
      }
    ],
    searchFilters: [
      {
        key: "sort",
        label: "\u6392\u5E8F",
        default: "",
        values: [
          { value: "", label: "\u9ED8\u8BA4" },
          { value: "post_date", label: "\u6700\u65B0\u53D1\u5E03" },
          { value: "video_viewed", label: "\u6700\u591A\u89C2\u770B" },
          { value: "most_favourited", label: "\u6700\u591A\u6536\u85CF" }
        ]
      },
      { key: "actor", label: "\u6F14\u5458", type: "select", default: "", dynamic: true, values: [] }
    ],
    i18n: {
      "zh-Hant": {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u70ED\u95E8\u3001\u4E2D\u6587\u5B57\u5E55\u3001\u6392\u5E8F\u641C\u7D22\u4E0E HLS \u64AD\u653E": "JAV \u5F71\u7247\uFF0C\u652F\u63F4\u71B1\u9580\u3001\u4E2D\u6587\u5B57\u5E55\u3001\u6392\u5E8F\u641C\u5C0B\u8207 HLS \u64AD\u653E"
      },
      en: {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u70ED\u95E8\u3001\u4E2D\u6587\u5B57\u5E55\u3001\u6392\u5E8F\u641C\u7D22\u4E0E HLS \u64AD\u653E": "JAV videos with popular feeds, sorted search and HLS playback"
      }
    },
    validId,
    async categoryOptions(ctx, req) {
      if (req.scope === "search" && req.filter === "actor") {
        let items;
        if (modelDirCache && Date.now() - modelDirCache.at < MODEL_CACHE_TTL_MS) {
          items = modelDirCache.items;
        } else {
          items = [];
          const seen = /* @__PURE__ */ new Set();
          const first = await pages.getPage(ctx, "/models/");
          const collect = (doc) => {
            for (const item of parseJableModels(doc)) {
              if (seen.has(item.path) || items.length >= 120) continue;
              seen.add(item.path);
              items.push({ value: item.path, label: item.name });
            }
          };
          collect(first.doc);
          const totalPages = Math.min(parseMaxPage(first.doc, 1, ".pagination a[href]", /\/(\d+)\/(?:[?#]|$)/), 3);
          for (let page = 2; page <= totalPages && items.length < 120; page++) {
            try {
              collect((await pages.getPage(ctx, `/models/${page}/`)).doc);
            } catch {
              break;
            }
          }
          if (items.length) modelDirCache = { at: Date.now(), items };
        }
        const keyword = typeof req.keyword === "string" ? req.keyword.trim().toLowerCase() : "";
        return keyword ? items.filter((item) => item.label.toLowerCase().includes(keyword)).slice(0, 60) : items;
      }
      if (req.filter !== "category") throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
      const rows = await categoryDirectory(ctx);
      return [{ value: "", label: "\u5168\u90E8" }, ...rows];
    },
    async ranking(ctx, board, req) {
      if (board === "actresses") {
        const page = Math.max(1, Math.floor(Number(req.page) || 1));
        const opts = req.options && typeof req.options === "object" ? req.options : {};
        const q = typeof opts.q === "string" ? opts.q.trim().toLowerCase() : "";
        const { doc } = await pages.getPage(ctx, page > 1 ? `/models/${page}/` : "/models/");
        let items = parseJableModels(doc).map(({ path: _path, ...rest }) => {
          void _path;
          return rest;
        });
        if (q) items = items.filter((item) => item.name.toLowerCase().includes(q));
        const totalPages = parseMaxPage(doc, page, ".pagination a[href]", /\/(\d+)\/(?:[?#]|$)/);
        return { items, page, totalPages, hasNext: page < totalPages };
      }
      return jableFeed(ctx, board, req);
    },
    async feed(ctx, key, req) {
      return jableFeed(ctx, key, req);
    },
    async search(ctx, req) {
      const sort = String(req.filters?.sort ?? "");
      if (!SEARCH_SORTS.has(sort)) throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
      const category = req.filters?.category;
      if (typeof category === "string" && SEARCH_CATEGORY_RE.test(category)) {
        return listing(ctx, category, req, sort ? { sort_by: sort } : {});
      }
      const keyword = String(req.keyword ?? "").trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      return listing(ctx, `/search/${encodeURIComponent(keyword)}/`, req, sort ? { sort_by: sort } : {});
    },
    async detail(ctx, rawId) {
      const id = validId(rawId);
      const { doc } = await pages.getPage(ctx, `/videos/${id}/`, {}, { cache: true });
      const title = Park.html.text(doc.querySelector(".video-info h4"));
      if (!title) throw Park.error("NOT_FOUND", "\u5F71\u7247\u4E0D\u5B58\u5728");
      const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "";
      const actors = [];
      const actorTags = [];
      const genreTags = [];
      const pushUniqueTag = (bucket, tag) => {
        if (!bucket.some((item) => item.name === tag.name && item.filters.category === tag.filters.category)) {
          bucket.push(tag);
        }
      };
      for (const a of doc.querySelectorAll(".video-info .tags a[href], .video-info .models a[href]")) {
        const match = DETAIL_TAXONOMY_RE.exec(a.getAttribute("href") ?? "");
        const tooltip = a.querySelector("[data-original-title], [title]");
        const rawName = (tooltip && (tooltip.getAttribute("data-original-title") || tooltip.getAttribute("title")) || Park.html.text(a)).trim();
        if (!match || !rawName) continue;
        if (match[1].startsWith("/models/")) {
          const name = cleanPersonName(rawName);
          if (!actors.includes(name)) actors.push(name);
          pushUniqueTag(actorTags, { name, keyword: "", filters: { category: match[1] } });
        } else {
          pushUniqueTag(genreTags, { name: rawName, keyword: "", filters: { category: match[1] } });
        }
      }
      const tagGroups = [];
      if (genreTags.length) tagGroups.push({ namespace: "genre", label: "\u7C7B\u578B", tags: genreTags });
      if (actorTags.length) tagGroups.push({ namespace: "actor", label: "\u6F14\u5458", tags: actorTags });
      const identity = identityFromId(id, genreTags.map((tag) => tag.name).join(" "));
      const related = parseCards(doc).filter((item) => item.id !== id);
      const variants = identity.workCode ? related.filter((item) => item.workCode === identity.workCode) : [];
      const uploaded = extractUploaded(doc);
      const rawDuration = doc.querySelector('meta[property="og:video:duration"]')?.getAttribute("content");
      const duration = formatDuration(rawDuration) || formatDuration(Park.html.text(doc.querySelector(".video-info .duration")));
      return {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url: `${ORIGIN}/videos/${id}/`,
        description: Park.html.text(doc.querySelector(".video-info .desc")),
        actors,
        authors: actors,
        ...uploaded ? { releaseDate: uploaded, uploaded } : {},
        ...duration ? { duration } : {},
        ...identity,
        variants,
        tags: tagGroups,
        related
      };
    },
    async videos(ctx, rawId) {
      const id = validId(rawId);
      const { html } = await pages.getPage(ctx, `/videos/${id}/`, {}, { cache: true });
      const match = /\bhlsUrl\s*=\s*['"](https:\/\/[^'"\s]+)['"]/.exec(html);
      const media = match ? publicUrl(match[1], BASE) : null;
      if (!media || !isHlsUrl(media)) {
        throw Park.error("UNSUPPORTED", "\u6B64\u5F71\u7247\u6CA1\u6709\u53EF\u7528\u7684 HLS \u6E05\u6670\u5EA6");
      }
      return [
        {
          url: media.href,
          quality: Number(ctx.config.quality) || 1080,
          label: "\u539F\u753B",
          format: "hls",
          preferred: true,
          headers: { Referer: `${ORIGIN}/videos/${id}/`, Origin: ORIGIN }
        }
      ];
    },
    subscriptions: {
      dimensions: [
        { key: "search", label: "\u641C\u7D22\u5173\u952E\u8BCD", hint: "\u8F93\u5165\u4F5C\u54C1\u3001\u4F5C\u8005\u6216\u8BDD\u9898\u5173\u952E\u8BCD" },
        { key: "filter", label: "\u6807\u7B7E\u6216\u4F5C\u8005\u7B5B\u9009", hint: "\u4ECE\u8BE6\u60C5\u9875\u6807\u7B7E\u83DC\u5355\u6DFB\u52A0" },
        { key: "code", label: "\u5B8C\u6574\u756A\u53F7", hint: "\u8BF7\u8F93\u5165\u5B8C\u6574\u756A\u53F7\uFF0C\u4F8B\u5982 ABP-123" }
      ]
    }
  });
})();
