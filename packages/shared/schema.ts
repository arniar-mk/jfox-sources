// Canonical contract shared by all JFox video adapters.
// Aligning feed keys, filter shapes, and item fields across sources lets JFox
// merge works by canonical workCode and present uniform shelves/search UX.

export const CANONICAL_FEED_LABELS = {
  recommended: '推荐',
  'today-hot': '今日热门',
  hot: '本周热门',
  'monthly-hot': '本月热门',
  new: '最近更新',
  release: '最新上市',
  chinese: '中文字幕',
  uncensored: '无码',
  categories: '分类',
} as const;

export type CanonicalFeedKey = keyof typeof CANONICAL_FEED_LABELS;

export interface FeedOptionChoice {
  value: string;
  label: string;
}

export interface FeedOptionSpec {
  key: string;
  label: string;
  type?: 'select';
  default: string;
  dynamic?: boolean;
  values: FeedOptionChoice[];
}

export interface FeedSpec {
  key: CanonicalFeedKey;
  label: string;
  options?: FeedOptionSpec[];
}

export interface RankingOptionSpec {
  key: string;
  label: string;
  type?: 'select' | 'text';
  default?: string;
  values?: FeedOptionChoice[];
}

export interface RankingSpec {
  key: string;
  kind?: 'work' | 'actress' | 'seller';
  label: string;
  category: 'jav';
  section: 'site';
  metric: string;
  feed?: CanonicalFeedKey;
  options?: RankingOptionSpec[];
}

export interface SearchFilterSpec {
  key: string;
  label: string;
  type?: 'select';
  default: string;
  dynamic?: boolean;
  keywordDependent?: boolean;
  values: FeedOptionChoice[];
}

export interface SettingOption {
  value: string;
  label: string;
}

export interface SettingSpec {
  key: string;
  type: 'select';
  label: string;
  default: string;
  options: SettingOption[];
}

export interface WorkIdentity {
  workCode: string;
  editions: string[];
}

export interface CardItem extends WorkIdentity {
  id: string;
  title: string;
  cover: string;
  coverAspect: number;
  duration?: string;
}

export interface ActressRankingItem {
  kind: 'actress';
  name: string;
  avatar?: string;
  subtitle?: string;
  url?: string;
  keyword?: string;
  rank?: number;
}

export interface RankingPage {
  items: Array<CardItem | ActressRankingItem>;
  page: number;
  totalPages?: number;
  hasNext: boolean;
}

export interface ListRequest {
  page?: number;
  options?: Record<string, unknown>;
}

export interface ListPage {
  items: CardItem[];
  page: number;
  totalPages?: number;
  hasNext: boolean;
}

export interface SearchRequest {
  keyword?: string;
  page?: number;
  filters?: Record<string, unknown>;
}

export interface DetailTag {
  name: string;
  keyword: string;
  filters: Record<string, string>;
}

export interface DetailChapter {
  id: string;
  title: string;
}

export interface DetailVariant extends WorkIdentity {
  id: string;
  title: string;
  cover?: string;
  coverAspect?: number;
}

export interface DetailResult extends WorkIdentity {
  id: string;
  title: string;
  cover: string;
  coverAspect: number;
  url: string;
  description?: string;
  authors: string[];
  actors?: string[];
  series?: string;
  director?: string;
  studio?: string;
  publisher?: string;
  releaseDate?: string;
  duration?: string;
  uploaded?: string;
  chapters?: DetailChapter[] | null;
  variants?: DetailVariant[];
  tags: Array<{ namespace: string; label: string; tags: DetailTag[] }>;
  related?: CardItem[];
  qualities?: number[];
}

export interface VideoStream {
  url: string;
  quality: number;
  label?: string;
  format: 'hls';
  preferred: boolean;
  headers?: Record<string, string>;
}

export interface CategoryDirectoryConfig {
  home: string;
  leaf: RegExp;
  index?: RegExp;
  selector?: string;
  cacheTtlMs?: number;
  maxItems?: number;
  maxPages?: number;
  pagePattern?: RegExp;
}

export interface SubscriptionSpec {
  dimensions: Array<{ key: string; label: string; hint: string }>;
  seriesPattern?: string;
  searchFilters?: Record<string, string>;
}

export interface AccountAdapter {
  type: 'cookies';
  title: string;
  hint: string;
  loginUrl: string;
  cookieUrl: string;
  fields: [];
  login(ctx: ParkPluginContext, values: Record<string, string>): Promise<{ name: string }>;
  logout(ctx: ParkPluginContext): Promise<void>;
  status(ctx: ParkPluginContext): Promise<{ loggedIn: boolean; name: string }>;
}

export interface JavAdapter {
  key: string;
  name: string;
  version: string;
  minAppVersion?: string;
  color: string;
  description: string;
  language: string;
  homepage: string;
  domains: string[];
  network: { mode: 'browser' | 'native' | 'auto'; origin: string; vpnHint?: boolean };
  media: { mode: 'native' | 'browser'; scope: 'session' | 'domains'; origin: string };
  imageHeaders: Record<string, string>;
  linkPatterns: string[];
  idPattern: string;
  idExample: string;
  defaultFeed: CanonicalFeedKey;
  feeds: FeedSpec[];
  rankings?: RankingSpec[];
  searchHint?: string;
  searchFilters?: SearchFilterSpec[];
  settings?: SettingSpec[];
  i18n?: Record<string, Record<string, string>>;
  subscriptions?: SubscriptionSpec;
  validId(id: unknown): string;
  feed(ctx: ParkPluginContext, key: string, req: ListRequest): Promise<ListPage>;
  search(ctx: ParkPluginContext, req: SearchRequest): Promise<ListPage>;
  detail(ctx: ParkPluginContext, id: string): Promise<DetailResult>;
  videos(ctx: ParkPluginContext, id: string, episodeId?: string): Promise<VideoStream[]>;
  related?(ctx: ParkPluginContext, id: string, req?: ListRequest): Promise<ListPage>;
  ranking?(ctx: ParkPluginContext, board: string, req: Record<string, unknown>): Promise<RankingPage>;
  categoryOptions?(ctx: ParkPluginContext, req: Record<string, unknown>): Promise<FeedOptionChoice[]>;
  account?: AccountAdapter;
  interaction?(ctx: ParkPluginContext, id: string, req?: Record<string, unknown>): Promise<Array<{ type: string; value: boolean }>>;
}

export const DEFAULT_QUALITY_SETTING: SettingSpec[] = [
  {
    key: 'quality',
    type: 'select',
    label: '默认清晰度',
    default: '1080',
    options: [
      { value: '1080', label: '1080P' },
      { value: '720', label: '720P' },
      { value: '480', label: '480P' },
    ],
  },
];

export const DEFAULT_LANGUAGE_SETTING: SettingSpec = {
  key: 'language',
  type: 'select',
  label: '内容语言',
  default: 'cn',
  options: [
    { value: 'cn', label: '简体中文' },
    { value: 'en', label: 'English' },
    { value: 'ja', label: '日本語' },
  ],
};

export function makeFeed(key: CanonicalFeedKey, options?: FeedOptionSpec[]): FeedSpec {
  return options
    ? { key, label: CANONICAL_FEED_LABELS[key], options }
    : { key, label: CANONICAL_FEED_LABELS[key] };
}

export function makeCategoryFeed(): FeedSpec {
  return makeFeed('categories', [
    {
      key: 'category',
      label: '分类',
      type: 'select',
      default: '',
      dynamic: true,
      values: [],
    },
  ]);
}

export function makeRanking(key: CanonicalFeedKey): RankingSpec {
  return {
    key,
    label: CANONICAL_FEED_LABELS[key],
    category: 'jav',
    section: 'site',
    metric: '站内热门',
    feed: key,
  };
}
