// Type declarations for the JFox / Park QuickJS plugin runtime.
// Zero Node.js or browser DOM globals are declared here so TypeScript
// catches accidental non-sandbox APIs at compile time.

declare const __JFOX_SOURCE_VERSION__: string;
declare const __JFOX_SOURCE_BASE_URL__: string;
declare const __JFOX_SOURCE_DOMAINS__: string[];

declare function atob(data: string): string;
declare function setTimeout(callback: () => void, ms: number): unknown;

declare class URL {
  href: string;
  origin: string;
  protocol: string;
  username: string;
  password: string;
  hostname: string;
  host: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  constructor(input: string, base?: string);
}

declare class TextEncoder {
  encode(input?: string): Uint8Array;
}

interface ParkElement {
  readonly nodeName: string;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): ParkElement | null;
  querySelectorAll(selector: string): Iterable<ParkElement> & ArrayLike<ParkElement>;
  cloneNode(deep?: boolean): ParkElement;
  remove(): void;
  readonly classList: {
    contains(token: string): boolean;
  };
}

interface ParkDocument {
  querySelector(selector: string): ParkElement | null;
  querySelectorAll(selector: string): Iterable<ParkElement> & ArrayLike<ParkElement>;
}

interface ParkHttpResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly url: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface ParkHttpRequestOptions {
  url?: string;
  method?: string;
  mode?: 'auto' | 'browser' | 'native';
  params?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  json?: unknown;
  timeout?: number;
  followRedirects?: boolean;
  readOnly?: boolean;
  responseType?: 'text' | 'base64';
}

interface ParkHttp {
  get(url: string, options?: ParkHttpRequestOptions): Promise<ParkHttpResponse>;
  post(url: string, options?: ParkHttpRequestOptions): Promise<ParkHttpResponse>;
  json(url: string, options?: ParkHttpRequestOptions): Promise<Record<string, unknown>>;
  request(options: ParkHttpRequestOptions & { url: string }): Promise<ParkHttpResponse>;
  ensureOk(response: ParkHttpResponse): void;
}

interface ParkCookies {
  get(url: string): Promise<Record<string, string>>;
  set(url: string, values: Record<string, string>): Promise<void>;
  clear(url: string): Promise<void>;
}

interface ParkPluginContext {
  readonly http: ParkHttp;
  readonly cookies: ParkCookies;
  readonly config: Record<string, unknown>;
  readonly domains: readonly string[];
  feed(key: string, req?: Record<string, unknown>): Promise<unknown>;
  filterOptions(req: Record<string, unknown>): Promise<unknown>;
  account?: {
    status(this: ParkPluginContext): Promise<{ loggedIn: boolean; name: string }>;
  };
  [key: string]: unknown;
}

type ParkErrorCode =
  | 'CONFIG'
  | 'HTTP'
  | 'PARSE'
  | 'NOT_FOUND'
  | 'UNSUPPORTED'
  | 'LOGIN_REQUIRED'
  | 'AUTH'
  | 'BLOCKED'
  | 'CHALLENGE'
  | 'NETWORK';

interface ParkRuntime {
  __pending: unknown;
  register(definition: Record<string, unknown>): void;
  enableUpdateSubscriptions(definition: unknown, rules: Record<string, unknown>): void;
  error(
    code: ParkErrorCode,
    message: string,
    extra?: { status?: number; params?: Record<string, unknown> },
  ): Error;
  html: {
    parse(html: string): ParkDocument;
    text(node: ParkElement | null | undefined): string;
  };
  url: {
    parse(value: string, base?: string, allowedHosts?: string[]): URL | null;
  };
  crypto: {
    digestBytes(algorithm: 'sha1' | 'sha256', bytes: number[]): Promise<number[]>;
    md5Hex(inputs: string[]): Promise<string[]>;
    uuid(): Promise<string>;
  };
}

declare const Park: ParkRuntime;
