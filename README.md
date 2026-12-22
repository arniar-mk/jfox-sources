# jfox-sources

Standalone, extensible multi-source plugin repository for **JFox** with a shared TypeScript core and automated `dist/index.json` generation.

## Included Sources

| Key | Name | Unified Feeds | Notes |
| --- | --- | --- | --- |
| `jable` | JableTV | `today-hot`, `hot`, `monthly-hot`, `new`, `release`, `chinese`, `categories` | Sorted search, detail-to-video page cache, release date extraction |
| `missav` | MissAV | `today-hot`, `hot`, `new`, `release`, `chinese`, `uncensored`, `categories` | Pure-JS packer decoder, hidden-badge stripping, safe Recombee related items, cookie login/favorites |
| `av123` | 123AV | `today-hot`, `hot`, `new`, `release`, `recommended`, `categories` | Fixed `new`/`release` feed mapping, multi-episode HLS fallback, safe `rec2` fallback |
| `supjav` | SupJav *(unpublished)* | `today-hot`, `hot`, `monthly-hot`, `new`, `chinese`, `uncensored`, `categories` | Currently excluded from `dist/index.json` (`published: false`); built and tested locally |

## Structure

```text
config/sources.json    # Versions, domains, base URLs, and publish URL
packages/shared/       # Shared QuickJS-safe core (schema, identity, html, http, hls, register)
adapters/              # Thin per-site adapters compiled into standalone IIFE bundles
scripts/build.mjs      # esbuild bundler + SHA-256 manifest generator
scripts/verify-jfox-runner.mjs  # Validates dist/ against JFox's real QuickJS source-runner
test/                  # Offline HTML/JSON fixture tests & cross-source alignment checks
dist/                  # Published output (index.json + *.js)
```

## Commands

```bash
pnpm install
pnpm typecheck     # Strict TypeScript check with zero Node/DOM globals in sandbox code
pnpm build         # Bundles dist/*.js + computes SHA-256 + writes dist/index.json
pnpm test          # Runs offline unit, adapter, cross-source alignment & build tests
pnpm verify:runner # Inspects dist/*.js inside JFox's real QuickJS source-runner (if sibling ../JFox exists)
pnpm install:local # Installs dist/*.js into local JFox-dev profile for live testing (stop dev:live first)
pnpm verify        # Runs all of the above
```

For quick local live testing before pushing to GitHub, stop `pnpm dev:live`, run `pnpm build && pnpm install:local`, and start `pnpm dev:live --no-build` again.

## Publishing to GitHub & Using in JFox

1. Push this directory to your own GitHub repository (for example `https://github.com/arniar-mk/jfox-sources`).
2. If you use a different GitHub username/repo/branch, update `baseUrl` in `config/sources.json` and run `pnpm build` (or run `pnpm build -- --base-url=https://raw.githubusercontent.com/<user>/<repo>/main/dist`).
3. In JFox, open **Sources**, paste this under **Add sources**, and choose **Check**:
   ```text
   https://raw.githubusercontent.com/arniar-mk/jfox-sources/main/dist/index.json
   ```
4. When a site changes its domain or HTML layout, update `config/sources.json` (bump `version`) and/or `adapters/<key>.ts`, run `pnpm verify`, and push. Users click **Check for updates** in JFox to upgrade cleanly.

## Adding a New Source

1. Create `adapters/<key>.ts` using `registerJavAdapter(...)` and helpers from `packages/shared/`.
2. Add an entry for `<key>` in `config/sources.json`.
3. Add offline fixture tests in `test/adapters.test.mjs`, then run `pnpm verify`.

## Licence

`AGPL-3.0-only`
