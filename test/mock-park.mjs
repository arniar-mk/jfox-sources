// Faithful offline Park runtime harness backed by linkedom + node:crypto.
// Loads compiled dist/<key>.js bundles and binds `this.http`, `this.cookies`, `this.config`.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function loadBundle(key, options = {}) {
  const filePath = join(rootDir, 'dist', `${key}.js`);
  const code = readFileSync(filePath, 'utf8');

  const requests = [];
  const handler = options.fetch ?? (async () => ({ ok: false, status: 404, url: '', body: '', headers: {} }));
  const config = { quality: '1080', ...(options.config ?? {}) };
  const cookieJar = new Map();

  let registered = null;
  let subscriptions = null;

  const park = {
    __pending: null,
    register(def) {
      this.__pending = def;
      registered = def;
    },
    enableUpdateSubscriptions(_def, rules) {
      subscriptions = rules;
    },
    error(errCode, message, extra = {}) {
      const err = new Error(message);
      err.code = errCode;
      if (extra.status !== undefined) err.status = extra.status;
      return err;
    },
    html: {
      parse(html) {
        return parseHTML(html).document;
      },
      text(node) {
        if (!node) return '';
        return String(node.textContent ?? '').replace(/\s+/g, ' ').trim();
      },
    },
    url: {
      parse(value, base, allowedHosts) {
        try {
          const u = new URL(String(value), base);
          if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
          if (Array.isArray(allowedHosts) && !allowedHosts.includes(u.hostname)) return null;
          return u;
        } catch {
          return null;
        }
      },
    },
    crypto: {
      async digestBytes(alg, bytes) {
        const digest = createHash(alg).update(Uint8Array.from(bytes)).digest();
        return Array.from(digest);
      },
      async md5Hex(inputs) {
        return inputs.map((item) => createHash('md5').update(String(item)).digest('hex'));
      },
      async uuid() {
        return randomUUID();
      },
    },
  };

  const context = vm.createContext({
    Park: park,
    URL,
    TextEncoder,
    atob: (input) => Buffer.from(input, 'base64').toString('binary'),
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer?.unref?.();
      return timer;
    },
  });
  vm.runInContext(code, context, { filename: `${key}.js`, timeout: 5000 });

  if (!registered) {
    throw new Error(`dist/${key}.js did not call Park.register`);
  }

  const doRequest = async (req) => {
    let url = req.url;
    if (req.params) {
      const parsed = new URL(url);
      for (const [k, v] of Object.entries(req.params)) {
        if (v !== undefined) parsed.searchParams.set(k, String(v));
      }
      url = parsed.href;
    }
    const entry = { ...req, url, method: req.method ?? 'GET' };
    requests.push(entry);
    const res = await handler(entry);
    return {
      ok: res.ok ?? (res.status >= 200 && res.status < 300),
      status: res.status ?? 200,
      url: res.url ?? url,
      body: res.body ?? '',
      headers: res.headers ?? {},
    };
  };

  registered.http = {
    get: (url, opts = {}) => doRequest({ ...opts, url, method: 'GET' }),
    post: (url, opts = {}) => doRequest({ ...opts, url, method: 'POST' }),
    request: (opts) => doRequest(opts),
    async json(url, opts = {}) {
      const res = await doRequest({ ...opts, url, method: opts.method ?? 'GET' });
      return JSON.parse(res.body);
    },
    ensureOk(res) {
      if (!res.ok) throw park.error('HTTP', `HTTP ${res.status}`, { status: res.status });
    },
  };
  registered.cookies = {
    async get(url) {
      return { ...(cookieJar.get(url) ?? {}) };
    },
    async set(url, values) {
      cookieJar.set(url, { ...(cookieJar.get(url) ?? {}), ...values });
    },
    async clear(url) {
      cookieJar.delete(url);
    },
  };
  registered.config = config;

  return { plugin: registered, subscriptions, requests };
}
