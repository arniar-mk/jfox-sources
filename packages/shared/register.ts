// Turns a typed JavAdapter into a Park.register(...) plugin definition.
// Every handler method is a regular function so `this` binds to the Park runtime context.

import { DEFAULT_QUALITY_SETTING, type JavAdapter, type ListRequest, type SearchRequest } from './schema';

export function registerJavAdapter(adapter: JavAdapter): void {
  const definition: Record<string, unknown> = {
    ...(adapter.i18n ? { i18n: adapter.i18n } : {}),
    key: adapter.key,
    name: adapter.name,
    version: adapter.version,
    minAppVersion: adapter.minAppVersion ?? '0.13.6',
    type: 'video',
    category: 'jav',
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
    ...(adapter.rankings ? { rankings: adapter.rankings } : {}),
    searchHint: adapter.searchHint ?? '搜索番号、作品名或演员',
    ...(adapter.searchFilters ? { searchFilters: adapter.searchFilters } : {}),
    settings: adapter.settings ?? DEFAULT_QUALITY_SETTING,

    feed(this: ParkPluginContext, key: string, req: ListRequest = {}) {
      return adapter.feed(this, key, req);
    },

    search(this: ParkPluginContext, req: SearchRequest = {}) {
      return adapter.search(this, req);
    },

    detail(this: ParkPluginContext, id: string) {
      return adapter.detail(this, id);
    },

    videos(this: ParkPluginContext, id: string, episodeId?: string) {
      return adapter.videos(this, id, episodeId);
    },
  };

  if (adapter.categoryOptions) {
    const getOptions = adapter.categoryOptions;
    definition.filterOptions = function (this: ParkPluginContext, req: Record<string, unknown>) {
      return getOptions(this, req);
    };
  }

  if (adapter.ranking) {
    const getRanking = adapter.ranking;
    definition.ranking = function (this: ParkPluginContext, board: string, req: Record<string, unknown> = {}) {
      return getRanking(this, board, req);
    };
  }

  if (adapter.related) {
    const getRelated = adapter.related;
    definition.related = function (this: ParkPluginContext, id: string, req: ListRequest = {}) {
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
      login(this: ParkPluginContext, values: Record<string, string>) {
        return acc.login(this, values);
      },
      logout(this: ParkPluginContext) {
        return acc.logout(this);
      },
      status(this: ParkPluginContext) {
        return acc.status(this);
      },
    };
  }

  if (adapter.interaction) {
    const handleInteraction = adapter.interaction;
    definition.interaction = function (this: ParkPluginContext, id: string, req: Record<string, unknown> = {}) {
      return handleInteraction(this, id, req);
    };
  }

  Park.register(definition);

  if (adapter.subscriptions) {
    Park.enableUpdateSubscriptions(Park.__pending, { ...adapter.subscriptions });
  }
}
