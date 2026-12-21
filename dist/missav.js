/* jfox-sources:missav v1.4.0 — built from adapters/missav.ts */
"use strict";
(() => {
  // <define:__JFOX_SOURCE_DOMAINS__>
  var define_JFOX_SOURCE_DOMAINS_default = ["missav.ai"];

  // packages/shared/hls.ts
  function selectPreferredQuality(sources, wanted) {
    const sorted = [...sources].sort((a, b) => b.quality - a.quality);
    const match = sorted.find((source) => source.quality <= wanted);
    return (match ?? sorted[0]).quality;
  }
  async function hmacSha1Hex(key, text) {
    const encoder = new TextEncoder();
    const toArray = (value) => Array.from(encoder.encode(value));
    let keyBytes = toArray(key);
    if (keyBytes.length > 64) {
      keyBytes = await Park.crypto.digestBytes("sha1", keyBytes);
    }
    const block = keyBytes.concat(new Array(64 - keyBytes.length).fill(0));
    const inner = await Park.crypto.digestBytes(
      "sha1",
      block.map((b) => b ^ 54).concat(toArray(text))
    );
    const outer = await Park.crypto.digestBytes(
      "sha1",
      block.map((b) => b ^ 92).concat(inner)
    );
    return outer.map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // packages/shared/html.ts
  var DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
  var PACKED_RE = /\}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g;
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
  function encodeBase(n, radix) {
    const digit = (value) => value > 35 ? String.fromCharCode(value + 29) : value.toString(36);
    return n < radix ? digit(n) : encodeBase(Math.floor(n / radix), radix) + digit(n % radix);
  }
  function unpackPackedMedia(html, maxLength = DEFAULT_MAX_HTML_BYTES) {
    if (html.length > maxLength) {
      throw Park.error("PARSE", "\u5F71\u7247\u9875\u9762\u8FC7\u5927");
    }
    const out = [];
    for (const match of html.matchAll(PACKED_RE)) {
      const radix = Number(match[2]);
      const count = Number(match[3]);
      if (!Number.isInteger(radix) || radix < 2 || radix > 62) continue;
      if (!Number.isInteger(count) || count < 0 || count > 1e4) continue;
      const words = unpackLiteral(match[4]).split("|");
      const dictionary = /* @__PURE__ */ new Map();
      for (let i = 0; i < count; i++) {
        const word = words[i];
        if (word) dictionary.set(encodeBase(i, radix), word);
      }
      const payload = unpackLiteral(match[1]).replace(/\b[0-9a-zA-Z]+\b/g, (token) => dictionary.get(token) ?? token);
      out.push(payload);
    }
    return out;
  }
  function stripHiddenNodes(node) {
    const clone = node.cloneNode(true);
    for (const child of clone.querySelectorAll("[hidden], [style], script, template")) {
      const style = child.getAttribute("style") ?? "";
      if (child.hasAttribute("hidden") || /display\s*:\s*none/i.test(style) || child.nodeName === "SCRIPT" || child.nodeName === "TEMPLATE") {
        child.remove();
      }
    }
    return clone;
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
  function cleanDirectoryName(raw) {
    const normalized = raw.normalize("NFKC").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s*<[^>]*>\s*/g, " ").replace(/\s+[\d,]+\s*(?:个视频|部影片|部|videos?)?$/i, "").replace(/\s+/g, " ").trim();
    return normalized || raw.trim();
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

  // adapters/missav.ts
  function siteLang(ctx) {
    const value = String(ctx.config.language ?? "").toLowerCase();
    return value === "en" || value === "ja" ? value : "cn";
  }
  function localizePath(path, lang) {
    return path.replace(/^(\/(?:dm\d*\/)?)(?:cn|en|ja)(?=\/)/, `$1${lang}`);
  }
  var BASE = "https://missav.ai";
  var ORIGIN = new URL(BASE).origin;
  var HOST = new URL(BASE).hostname;
  var ESCAPED_HOST = HOST.replace(/\./g, "\\.");
  var ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
  var CARD_HREF_RE = /\/(?:dm\d*\/)?(?:(?:cn|en|ja)\/)?([a-z0-9][a-z0-9-]{1,120})(?:[?#]|$)/;
  var VARIANT_PATH_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/([a-z0-9][a-z0-9-]{1,120})$/;
  var SEARCH_CATEGORY_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/(?:genres|actresses|makers|series|directors|labels)\/[^?#]+$/;
  var DETAIL_TAXONOMY_RE = new RegExp(
    `^https:\\/\\/${ESCAPED_HOST}(\\/(?:dm\\d*\\/)?(?:cn|en|ja)\\/(genres|actresses|makers|series|directors|labels)\\/[^?#]+)$`
  );
  var APP_SCRIPT_RE = new RegExp(`^https:\\/\\/${ESCAPED_HOST}\\/build\\/assets\\/app\\.[a-z0-9]+\\.js$`);
  var SEARCH_SORTS = /* @__PURE__ */ new Set(["released_at", "published_at", "saved"]);
  var pages = createPageClient(BASE, "MissAV", { cacheTtlMs: 3e4, maxCacheEntries: 8 });
  var makeCategoryDir = (lang) => createCategoryDirectory(
    BASE,
    {
      home: `/${lang}/genres`,
      leaf: /^\/(?:dm\d*\/)?(?:cn|en|ja)\/genres\/[^/?#]+\/?$/,
      maxPages: 6,
      pagePattern: /[?&]page=(\d+)/,
      cacheTtlMs: 5 * 6e4
    },
    (ctx, path, params) => pages.getPage(ctx, path, params)
  );
  var categoryDirectories = {
    cn: makeCategoryDir("cn"),
    en: makeCategoryDir("en"),
    ja: makeCategoryDir("ja")
  };
  var MAKER_LEAF_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/makers\/[^/?#]+\/?$/;
  var ACTRESS_LEAF_RE = /^\/(?:dm\d*\/)?(?:cn|en|ja)\/actresses\/[^/?#]+\/?$/;
  var DIR_CACHE_TTL_MS = 5 * 6e4;
  var makerDirCache = /* @__PURE__ */ new Map();
  var actorDirCache = /* @__PURE__ */ new Map();
  function parseMissavMakers(doc, lang) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const a of doc.querySelectorAll("a[href]")) {
      let url;
      try {
        url = new URL(a.getAttribute("href") ?? "", BASE);
      } catch {
        continue;
      }
      if (url.origin !== ORIGIN || url.search || url.hash || !MAKER_LEAF_RE.test(url.pathname)) continue;
      const path = localizePath(url.pathname.replace(/\/$/, ""), lang);
      const label = cleanDirectoryName(Park.html.text(a));
      if (!label || label.length > 120 || seen.has(path)) continue;
      seen.add(path);
      out.push({ value: path, label });
    }
    return out;
  }
  var ACTRESS_COUNT_RE = /(\d[\d,]*)\s*(?:部影片|支影片|條影片|条影片|个影片|個影片|个视频|個視頻|影片|视频|視頻|作品|動画|ビデオ|部|本|件|videos?)/i;
  var ACTRESS_DEBUT_RE = /(?:出道|debut|デビュー|年)/i;
  function parseMissavActresses(doc, lang) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const extract = (scope, link) => {
      let url;
      try {
        url = new URL(link.getAttribute("href") ?? "", BASE);
      } catch {
        return;
      }
      if (url.origin !== ORIGIN || !ACTRESS_LEAF_RE.test(url.pathname)) return;
      const path = localizePath(url.pathname.replace(/\/$/, ""), lang);
      if (seen.has(path)) return;
      const heading = scope.querySelector("h4") ?? scope.querySelector("h3");
      const rawName = Park.html.text(heading) || Park.html.text(link) || scope.querySelector("img")?.getAttribute("alt") || "";
      const cleanedRaw = rawName.replace(
        /\s+\d[\d,]*\s*(?:部影片|支影片|條影片|条影片|个影片|個影片|个视频|個視頻|影片|视频|視頻|作品|動画|ビデオ|部|本|件|videos?)$/i,
        ""
      ).trim();
      const name = cleanPersonName(cleanedRaw);
      if (!name || /^\d+$/.test(name) || name.length > 100) return;
      const img = scope.querySelector("img");
      const rawCover = normalizeCoverUrl(img?.getAttribute("data-src") || img?.getAttribute("src") || "");
      const avatar = /^https:\/\//.test(rawCover) ? rawCover : void 0;
      const cardText = Park.html.text(scope);
      const countMatch = ACTRESS_COUNT_RE.exec(cardText);
      let subtitle = countMatch ? countMatch[1].replace(/,/g, "") : void 0;
      if (!subtitle) {
        for (const el of scope.querySelectorAll("p, span")) {
          const txt = Park.html.text(el).trim();
          if (!txt || txt === name || ACTRESS_DEBUT_RE.test(txt)) continue;
          const m = /^(\d[\d,]*)\s+[^\d]{1,12}$/.exec(txt);
          if (m) {
            subtitle = m[1].replace(/,/g, "");
            break;
          }
        }
      }
      seen.add(path);
      out.push({
        kind: "actress",
        name,
        ...avatar ? { avatar } : {},
        ...subtitle ? { subtitle } : {},
        url: `${ORIGIN}${path}`,
        path
      });
    };
    for (const card of doc.querySelectorAll(".grid > div, li, article, .thumbnail")) {
      const matches = [];
      const localSeen = /* @__PURE__ */ new Set();
      for (const a of card.querySelectorAll("a[href]")) {
        let url;
        try {
          url = new URL(a.getAttribute("href") ?? "", BASE);
        } catch {
          continue;
        }
        if (url.origin !== ORIGIN || !ACTRESS_LEAF_RE.test(url.pathname)) continue;
        const p = localizePath(url.pathname.replace(/\/$/, ""), lang);
        if (!localSeen.has(p)) {
          localSeen.add(p);
          matches.push({ path: p, link: a });
        }
      }
      if (matches.length === 1) extract(card, matches[0].link);
    }
    for (const a of doc.querySelectorAll("a[href]")) {
      extract(a, a);
    }
    return out;
  }
  async function missavFeed(ctx, key, req) {
    const lang = siteLang(ctx);
    if (key === "categories") {
      const category = String(req.options?.category ?? "");
      if (!category) return missavFeed(ctx, "today-hot", req);
      const localizedCategory = localizePath(category, lang);
      const rows = await categoryDirectories[lang](ctx);
      if (!rows.some((row) => row.value === localizedCategory)) {
        throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
      }
      return listing(ctx, localizedCategory, req);
    }
    const routes = {
      "today-hot": `/${lang}/today-hot`,
      hot: `/${lang}/weekly-hot`,
      new: `/${lang}/new`,
      release: `/${lang}/release`,
      chinese: `/${lang}/chinese-subtitle`,
      uncensored: `/${lang}/uncensored-leak`
    };
    const path = routes[key];
    if (!path) throw Park.error("CONFIG", "\u672A\u77E5\u89C6\u9891\u5217\u8868");
    return listing(ctx, path, req);
  }
  var recombeeClient = null;
  var recombeeUser = null;
  function validId(id) {
    const value = String(id ?? "").toLowerCase();
    if (!ID_RE.test(value)) throw Park.error("NOT_FOUND", "\u5F71\u7247\u7F16\u53F7\u65E0\u6548");
    return value;
  }
  function normalizeCoverUrl(raw) {
    return raw.replace(/^https?:\/\/fourhoi\.com\//i, "https://d.surrit.com/");
  }
  function parseCards(doc) {
    const out = [];
    for (const card of doc.querySelectorAll(".thumbnail")) {
      const a = card.querySelector("a.text-secondary[href]") ?? card.querySelector("a[href]");
      const img = card.querySelector("img");
      const match = a ? CARD_HREF_RE.exec(a.getAttribute("href") ?? "") : null;
      if (!match || !img || out.some((item) => item.id === match[1])) continue;
      const title = Park.html.text(a) || img.getAttribute("alt") || "";
      const cover = normalizeCoverUrl(img.getAttribute("data-src") || img.getAttribute("src") || "");
      if (!title || !/^https:\/\//.test(cover)) continue;
      const duration = formatDuration(Park.html.text(card));
      const visible = stripHiddenNodes(card);
      const editionLabels = [...visible.querySelectorAll("span")].map((el) => Park.html.text(el)).join(" ");
      out.push({
        id: match[1],
        title,
        cover,
        coverAspect: 16 / 9,
        ...duration ? { duration } : {},
        ...identityFromId(match[1], editionLabels)
      });
    }
    return out;
  }
  function parseVariants(doc, id, title, cover) {
    const current = identityFromId(id).workCode;
    if (!current) return [];
    const out = [];
    for (const a of doc.querySelectorAll("a[href]")) {
      let url;
      try {
        url = new URL(a.getAttribute("href") ?? "", BASE);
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
        identity.editions.push("\u539F\u7248");
      }
      out.push({ id: match[1], title, cover, coverAspect: 16 / 9, ...identity });
    }
    return out;
  }
  function extractMediaSources(html) {
    const found = /* @__PURE__ */ new Map();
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
  function extractMasterPlaylist(html) {
    for (const payload of unpackPackedMedia(html)) {
      const match = /https:\/\/[^'"\s;]+\/playlist\.m3u8(?:\?[^'"\s;]*)?/.exec(payload);
      if (match) return match[0];
    }
    return void 0;
  }
  async function listing(ctx, path, req, params = {}) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const { doc } = await pages.getPage(ctx, path, {
      ...params,
      ...page > 1 ? { page: String(page) } : {}
    });
    const items = parseCards(doc);
    const totalPages = parseMaxPage(doc, page, "a[href]", /[?&]page=(\d+)/);
    return { items, page, totalPages, hasNext: page < totalPages };
  }
  async function loadRecombeeClient(ctx, doc) {
    const script = [...doc.querySelectorAll("script[src]")].map((el) => el.getAttribute("src") ?? "").find((src) => APP_SCRIPT_RE.test(src));
    if (!script) return null;
    if (recombeeClient && recombeeClient.script === script) return recombeeClient;
    const response = await ctx.http.get(script);
    if (!response.ok || response.body.length > 4 * 1024 * 1024) return null;
    const match = /\.ApiClient\("([a-z0-9-]{1,64})","([A-Za-z0-9]{16,128})",\{baseUri:"([a-z0-9-]+\.recombee\.com)"\}/.exec(
      response.body
    );
    if (!match) return null;
    recombeeClient = { script, database: match[1], token: match[2], base: `https://${match[3]}` };
    return recombeeClient;
  }
  async function loadRelatedItems(ctx, doc, id, lang) {
    try {
      const client = await loadRecombeeClient(ctx, doc);
      if (!client) return [];
      const titleProp = lang === "en" ? "title_en" : lang === "ja" ? "title_ja" : "title_cn";
      let path = `/${client.database}/recomms/items/${encodeURIComponent(id)}/items/?frontend_timestamp=${Math.floor(Date.now() / 1e3)}`;
      path += "&frontend_sign=" + await hmacSha1Hex(client.token, path);
      const response = await ctx.http.post(client.base + path, {
        mode: "native",
        json: {
          targetUserId: recombeeUser ?? (recombeeUser = await Park.crypto.uuid()),
          count: 16,
          scenario: "mobile-watch-next",
          returnProperties: true,
          includedProperties: [titleProp, "duration"],
          cascadeCreate: true
        }
      });
      if (!response.ok || response.body.length > 1024 * 1024) return [];
      const data = JSON.parse(response.body);
      if (!Array.isArray(data?.recomms)) return [];
      const out = [];
      for (const recomm of data.recomms.slice(0, 50)) {
        const itemId = String(recomm?.id ?? "").toLowerCase();
        const values = recomm?.values ?? {};
        if (!ID_RE.test(itemId) || itemId === id || out.some((item) => item.id === itemId)) continue;
        const code = itemId.toUpperCase().replace(/-(?:UNCENSORED-LEAK|CHINESE-SUBTITLE|ENGLISH-SUBTITLE)$/, "");
        const duration = formatDuration(Number(values.duration) || 0);
        const rawTitle = values[titleProp];
        const localizedTitle = typeof rawTitle === "string" ? rawTitle : "";
        out.push({
          id: itemId,
          title: localizedTitle ? `${code} ${localizedTitle}` : code,
          ...identityFromId(itemId),
          cover: `https://d.surrit.com/${itemId}/cover-t.jpg`,
          coverAspect: 16 / 9,
          ...duration ? { duration } : {}
        });
      }
      return out;
    } catch {
      return [];
    }
  }
  async function interactionState(ctx, id) {
    const { html } = await pages.getPage(ctx, `/${siteLang(ctx)}/${validId(id)}`);
    const match = /\/api\/items\/([a-zA-Z0-9_-]+)\/view/.exec(html);
    if (!match) throw Park.error("PARSE", "\u539F\u7AD9\u4E92\u52A8\u6570\u636E\u65E0\u6548");
    const state = await ctx.http.json(`${BASE}/api/items/${match[1]}/view`);
    if (typeof state.saved !== "boolean") throw Park.error("PARSE", "\u539F\u7AD9\u4E92\u52A8\u6570\u636E\u65E0\u6548");
    return {
      item: match[1],
      user: state.user ?? null,
      saved: state.saved
    };
  }
  registerJavAdapter({
    key: "missav",
    name: "MissAV",
    version: "1.4.0",
    color: "#EF4444",
    description: "JAV \u89C6\u9891\uFF0C\u652F\u6301\u591A\u6E05\u6670\u5EA6 HLS \u64AD\u653E\u3001\u4E2D\u6587\u5B57\u5E55\u4E0E\u65E0\u7801\u9891\u9053",
    language: "zh",
    homepage: ORIGIN,
    domains: define_JFOX_SOURCE_DOMAINS_default,
    network: { mode: "browser", origin: ORIGIN, vpnHint: true },
    media: { mode: "browser", scope: "session", origin: ORIGIN },
    imageHeaders: { Referer: `${ORIGIN}/` },
    linkPatterns: [`${ESCAPED_HOST}/(?:dm\\d*/)?(?:(?:cn|ja|en|ko|zh)/)?([a-z0-9][a-z0-9-]*)(?:[?#]|$)`],
    idPattern: "^[a-z0-9][a-z0-9-]{1,120}$",
    idExample: "bank-250",
    defaultFeed: "today-hot",
    feeds: [
      makeFeed("today-hot"),
      makeFeed("hot"),
      makeFeed("new"),
      makeFeed("release"),
      makeFeed("chinese"),
      makeFeed("uncensored"),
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
    settings: [...DEFAULT_QUALITY_SETTING, DEFAULT_LANGUAGE_SETTING],
    searchFilters: [
      {
        key: "sort",
        label: "\u6392\u5E8F",
        default: "released_at",
        values: [
          { value: "released_at", label: "\u53D1\u884C\u65E5\u671F" },
          { value: "published_at", label: "\u6700\u8FD1\u66F4\u65B0" },
          { value: "saved", label: "\u6536\u85CF\u6700\u591A" }
        ]
      },
      { key: "maker", label: "\u5382\u5546", type: "select", default: "", dynamic: true, values: [] },
      { key: "actor", label: "\u6F14\u5458", type: "select", default: "", dynamic: true, values: [] }
    ],
    i18n: {
      "zh-Hant": {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u591A\u6E05\u6670\u5EA6 HLS \u64AD\u653E\u3001\u4E2D\u6587\u5B57\u5E55\u4E0E\u65E0\u7801\u9891\u9053": "JAV \u5F71\u7247\uFF0C\u652F\u63F4\u591A\u756B\u8CEA HLS \u64AD\u653E\u3001\u4E2D\u6587\u5B57\u5E55\u8207\u7121\u78BC\u983B\u9053"
      },
      en: {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u591A\u6E05\u6670\u5EA6 HLS \u64AD\u653E\u3001\u4E2D\u6587\u5B57\u5E55\u4E0E\u65E0\u7801\u9891\u9053": "JAV videos with multi-quality HLS playback, Chinese subtitles and uncensored feeds"
      },
      es: {
        "JAV \u89C6\u9891\uFF0C\u652F\u6301\u591A\u6E05\u6670\u5EA6 HLS \u64AD\u653E\u3001\u4E2D\u6587\u5B57\u5E55\u4E0E\u65E0\u7801\u9891\u9053": "Videos JAV con reproducci\xF3n HLS en varias calidades, subt\xEDtulos chinos y canales sin censura"
      }
    },
    validId,
    async categoryOptions(ctx, req) {
      const lang = siteLang(ctx);
      if (req.scope === "search" && req.filter === "maker") {
        const cached = makerDirCache.get(lang);
        let items;
        if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) {
          items = cached.items;
        } else {
          items = [];
          const seen = /* @__PURE__ */ new Set();
          const first = await pages.getPage(ctx, `/${lang}/makers`);
          const collect = (doc) => {
            for (const item of parseMissavMakers(doc, lang)) {
              if (seen.has(item.value) || items.length >= 240) continue;
              seen.add(item.value);
              items.push(item);
            }
          };
          collect(first.doc);
          const totalPages = Math.min(parseMaxPage(first.doc, 1, "a[href]", /[?&]page=(\d+)/), 4);
          if (totalPages >= 2 && items.length < 240) {
            const rest = await Promise.all(
              Array.from(
                { length: totalPages - 1 },
                (_, i) => pages.getPage(ctx, `/${lang}/makers`, { page: String(i + 2) }).then((res) => res.doc).catch(() => null)
              )
            );
            for (const doc of rest) {
              if (doc && items.length < 240) collect(doc);
            }
          }
          if (items.length) makerDirCache.set(lang, { at: Date.now(), items });
        }
        const keyword = typeof req.keyword === "string" ? req.keyword.trim().toLowerCase() : "";
        return keyword ? items.filter((item) => item.label.toLowerCase().includes(keyword)).slice(0, 60) : items;
      }
      if (req.scope === "search" && req.filter === "actor") {
        const cached = actorDirCache.get(lang);
        let items;
        if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) {
          items = cached.items;
        } else {
          items = [];
          const seen = /* @__PURE__ */ new Set();
          const first = await pages.getPage(ctx, `/${lang}/actresses`);
          const collect = (doc) => {
            for (const item of parseMissavActresses(doc, lang)) {
              if (seen.has(item.path) || items.length >= 120) continue;
              seen.add(item.path);
              items.push({ value: item.path, label: item.name });
            }
          };
          collect(first.doc);
          const totalPages = Math.min(parseMaxPage(first.doc, 1, "a[href]", /[?&]page=(\d+)/), 4);
          if (totalPages >= 2 && items.length < 120) {
            const rest = await Promise.all(
              Array.from(
                { length: totalPages - 1 },
                (_, i) => pages.getPage(ctx, `/${lang}/actresses`, { page: String(i + 2) }).then((res) => res.doc).catch(() => null)
              )
            );
            for (const doc of rest) {
              if (doc && items.length < 120) collect(doc);
            }
          }
          if (items.length) actorDirCache.set(lang, { at: Date.now(), items });
        }
        const keyword = typeof req.keyword === "string" ? req.keyword.trim().toLowerCase() : "";
        return keyword ? items.filter((item) => item.label.toLowerCase().includes(keyword)).slice(0, 60) : items;
      }
      if (req.filter !== "category") throw Park.error("CONFIG", "\u7B5B\u9009\u53C2\u6570\u65E0\u6548");
      const rows = await categoryDirectories[lang](ctx);
      return [{ value: "", label: "\u5168\u90E8" }, ...rows];
    },
    async ranking(ctx, board, req) {
      if (board === "actresses") {
        const lang = siteLang(ctx);
        const page = Math.max(1, Math.floor(Number(req.page) || 1));
        const opts = req.options && typeof req.options === "object" ? req.options : {};
        const sortParam = opts.sort === "count" ? "videos" : void 0;
        const q = typeof opts.q === "string" ? opts.q.trim().toLowerCase() : "";
        const { doc } = await pages.getPage(ctx, `/${lang}/actresses`, {
          ...sortParam ? { sort: sortParam } : {},
          ...page > 1 ? { page: String(page) } : {}
        });
        let items = parseMissavActresses(doc, lang).map(({ path: _path, ...rest }) => {
          void _path;
          return rest;
        });
        if (q) items = items.filter((item) => item.name.toLowerCase().includes(q));
        const totalPages = parseMaxPage(doc, page, "a[href]", /[?&]page=(\d+)/);
        return { items, page, totalPages, hasNext: page < totalPages };
      }
      return missavFeed(ctx, board, req);
    },
    async feed(ctx, key, req) {
      return missavFeed(ctx, key, req);
    },
    async search(ctx, req) {
      const lang = siteLang(ctx);
      const sort = String(req.filters?.sort ?? "released_at");
      const safeSort = SEARCH_SORTS.has(sort) ? sort : "released_at";
      const category = req.filters?.category;
      if (typeof category === "string" && SEARCH_CATEGORY_RE.test(category)) {
        return listing(ctx, localizePath(category, lang), req, safeSort === "released_at" ? {} : { sort: safeSort });
      }
      const keyword = String(req.keyword ?? "").trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      return listing(
        ctx,
        `/${lang}/search/${encodeURIComponent(keyword)}`,
        req,
        safeSort === "released_at" ? {} : { sort: safeSort }
      );
    },
    async related(ctx, rawId, req = {}) {
      const id = validId(rawId);
      const lang = siteLang(ctx);
      const page = Number(req.page ?? 1);
      if (!Number.isSafeInteger(page) || page < 1) throw Park.error("CONFIG", "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6548\u7ED3\u679C");
      if (page > 1) return { items: [], page, hasNext: false };
      const { doc } = await pages.getPage(ctx, `/${lang}/${id}`, {}, { cache: true });
      return { items: await loadRelatedItems(ctx, doc, id, lang), page, hasNext: false };
    },
    async detail(ctx, rawId) {
      const id = validId(rawId);
      const lang = siteLang(ctx);
      const { html, doc } = await pages.getPage(ctx, `/${lang}/${id}`, {}, { cache: true });
      const meta = (key) => doc.querySelector(`meta[property="${key}"]`)?.getAttribute("content") ?? "";
      const title = Park.html.text(doc.querySelector("h1")) || meta("og:title");
      if (!title) throw Park.error("NOT_FOUND", "\u5F71\u7247\u4E0D\u5B58\u5728");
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
      const pushUniqueTag = (bucket, tag) => {
        if (!bucket.some((item) => item.name === tag.name && item.filters.category === tag.filters.category)) {
          bucket.push(tag);
        }
      };
      for (const a of doc.querySelectorAll(".space-y-2 a[href]")) {
        const match = DETAIL_TAXONOMY_RE.exec(a.getAttribute("href") ?? "");
        const rawName = Park.html.text(a).trim();
        if (!match || !rawName) continue;
        const category = match[1];
        const kind = match[2];
        if (kind === "actresses") {
          const name = cleanPersonName(rawName);
          if (!actors.includes(name)) actors.push(name);
          pushUniqueTag(actorTags, { name, keyword: "", filters: { category } });
        } else if (kind === "series") {
          if (!series) series = rawName;
          pushUniqueTag(seriesTags, { name: rawName, keyword: "", filters: { category } });
        } else if (kind === "directors") {
          const name = cleanPersonName(rawName);
          if (!director) director = name;
          pushUniqueTag(directorTags, { name, keyword: "", filters: { category } });
        } else if (kind === "makers") {
          if (!studio) studio = rawName;
          pushUniqueTag(studioTags, { name: rawName, keyword: "", filters: { category } });
        } else if (kind === "labels") {
          if (!publisher) publisher = rawName;
        } else if (kind === "genres") {
          pushUniqueTag(genreTags, { name: rawName, keyword: "", filters: { category } });
        }
      }
      if (!studio && publisher) studio = publisher;
      const tagGroups = [];
      if (genreTags.length) tagGroups.push({ namespace: "genre", label: "\u7C7B\u578B", tags: genreTags });
      if (actorTags.length) tagGroups.push({ namespace: "actor", label: "\u6F14\u5458", tags: actorTags });
      if (seriesTags.length) tagGroups.push({ namespace: "series", label: "\u7CFB\u5217", tags: seriesTags });
      if (directorTags.length) tagGroups.push({ namespace: "director", label: "\u5BFC\u6F14", tags: directorTags });
      if (studioTags.length) tagGroups.push({ namespace: "studio", label: "\u7247\u5546", tags: studioTags });
      const cover = normalizeCoverUrl(meta("og:image"));
      const uploaded = extractIsoDate(doc.querySelector("time[datetime]")?.getAttribute("datetime"));
      const duration = formatDuration(Number(meta("og:video:duration")) || 0);
      const editionTags = [...doc.querySelectorAll(".space-y-2 a[href]")].map((a) => a.getAttribute("href") ?? "").filter((href) => /\/(?:cn|en|ja)\/(?:chinese-subtitle|english-subtitle|uncensored-leak|uncensored)(?:[?#]|$)/.test(href)).join(" ");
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
        ...series ? { series } : {},
        ...director ? { director } : {},
        ...studio ? { studio } : {},
        ...publisher ? { publisher } : {},
        description: meta("og:description"),
        ...uploaded ? { releaseDate: uploaded, uploaded } : {},
        ...duration ? { duration } : {},
        tags: tagGroups,
        related,
        qualities: extractMediaSources(html).map((source) => source.quality)
      };
    },
    async videos(ctx, rawId) {
      const id = validId(rawId);
      const { html } = await pages.getPage(ctx, `/${siteLang(ctx)}/${id}`, {}, { cache: true });
      const wanted = Number(ctx.config.quality) || 1080;
      const headers = { Referer: `${ORIGIN}/`, Origin: ORIGIN };
      const master = extractMasterPlaylist(html);
      if (master) {
        return [{ url: master, quality: wanted, label: `${wanted}P`, format: "hls", preferred: true, headers }];
      }
      const sources = extractMediaSources(html);
      if (!sources.length) throw Park.error("UNSUPPORTED", "\u6B64\u5F71\u7247\u6CA1\u6709\u53EF\u7528\u7684 HLS \u6E05\u6670\u5EA6");
      const preferred = selectPreferredQuality(sources, wanted);
      return sources.map((source) => ({
        url: source.url,
        quality: source.quality,
        label: `${source.quality}P`,
        format: "hls",
        preferred: source.quality === preferred,
        headers
      }));
    },
    account: {
      type: "cookies",
      title: "\u767B\u5F55",
      hint: "\u767B\u5F55\u540E\u53EF\u4F7F\u7528\u539F\u7AD9\u6536\u85CF",
      loginUrl: ORIGIN,
      cookieUrl: ORIGIN,
      fields: [],
      async login(ctx, values) {
        await ctx.cookies.set(BASE, values);
        const status = await this.status(ctx);
        if (!status.loggedIn) throw Park.error("LOGIN_REQUIRED", "\u8BF7\u5148\u767B\u5F55");
        return { name: status.name };
      },
      async logout(ctx) {
        await ctx.cookies.clear(BASE);
      },
      async status(ctx) {
        const { doc } = await pages.getPage(ctx, `/${siteLang(ctx)}/new`);
        const first = parseCards(doc)[0];
        if (!first) throw Park.error("PARSE", "\u539F\u7AD9\u4E92\u52A8\u6570\u636E\u65E0\u6548");
        const state = await interactionState(ctx, first.id);
        return {
          loggedIn: Boolean(state.user),
          name: String(state.user?.username ?? state.user?.name ?? "")
        };
      }
    },
    async interaction(ctx, rawId, req = {}) {
      const id = validId(rawId);
      if (req.value !== void 0 && req.type !== "favorite") {
        throw Park.error("CONFIG", "\u539F\u7AD9\u4E92\u52A8\u6570\u636E\u65E0\u6548");
      }
      let state = await interactionState(ctx, id);
      if (!state.user) throw Park.error("LOGIN_REQUIRED", "\u8BF7\u5148\u767B\u5F55");
      if (req.value !== void 0) {
        if (typeof req.value !== "boolean") throw Park.error("CONFIG", "\u539F\u7AD9\u4E92\u52A8\u6570\u636E\u65E0\u6548");
        if (state.saved !== req.value) {
          const cookies = await ctx.cookies.get(BASE);
          const headers = {
            Accept: "application/json",
            Referer: `${ORIGIN}/${siteLang(ctx)}/${id}`
          };
          if (cookies["XSRF-TOKEN"]) {
            try {
              headers["X-XSRF-TOKEN"] = decodeURIComponent(cookies["XSRF-TOKEN"]);
            } catch {
              throw Park.error("AUTH", "\u539F\u7AD9\u64CD\u4F5C\u672A\u6210\u529F\uFF0C\u8BF7\u91CD\u8BD5");
            }
          }
          const response = await ctx.http.request({
            url: `${BASE}/api/items/${state.item}/save`,
            method: req.value ? "POST" : "DELETE",
            headers
          });
          if (response.status === 401) throw Park.error("LOGIN_REQUIRED", "\u8BF7\u5148\u767B\u5F55");
          if (!response.ok) {
            throw Park.error("HTTP", "HTTP {status}", { status: response.status, params: { status: response.status } });
          }
          state = await interactionState(ctx, id);
          if (!state.user || state.saved !== req.value) throw Park.error("AUTH", "\u539F\u7AD9\u64CD\u4F5C\u672A\u6210\u529F\uFF0C\u8BF7\u91CD\u8BD5");
        }
      }
      return [{ type: "favorite", value: state.saved }];
    },
    subscriptions: {
      dimensions: [
        { key: "search", label: "\u641C\u7D22\u5173\u952E\u8BCD", hint: "\u8F93\u5165\u4F5C\u54C1\u3001\u4F5C\u8005\u6216\u8BDD\u9898\u5173\u952E\u8BCD" },
        { key: "filter", label: "\u6807\u7B7E\u6216\u4F5C\u8005\u7B5B\u9009", hint: "\u4ECE\u8BE6\u60C5\u9875\u6807\u7B7E\u83DC\u5355\u6DFB\u52A0" },
        { key: "code", label: "\u5B8C\u6574\u756A\u53F7", hint: "\u8BF7\u8F93\u5165\u5B8C\u6574\u756A\u53F7\uFF0C\u4F8B\u5982 ABP-123" },
        { key: "series", label: "\u7AD9\u70B9\u7CFB\u5217", hint: "\u8BF7\u4F7F\u7528\u8BE6\u60C5\u9875\u7684\u7CFB\u5217\u94FE\u63A5" }
      ],
      seriesPattern: "^/(?:dm\\d*/)?(?:cn|en|ja)/series/[^?#]+$",
      searchFilters: { sort: "published_at" }
    }
  });
})();
