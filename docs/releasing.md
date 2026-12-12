# Releasing LineageGuard

## 1. Prepare & sync versions

Keep `package.json`, `sdk/package.json`, and `PRODUCT_VERSION` in `lib/version.ts` identical, add the matching `## <version>` heading in `CHANGELOG.md`, and refresh lockfiles cleanly:

```bash
pnpm install --lockfile-only
pnpm install --frozen-lockfile
```

## 2. Verify & inspect tarball

```bash
pnpm run audit:security
pnpm run verify
pnpm --dir sdk pack --pack-destination ../artifacts
```

Confirm the tarball contains `dist/sdk`, `dist/lib`, `.d.ts` declarations, `.js.map` source maps, `README.md`, `LICENSE`, and `package.json` — never website files or tests.

## 3. Publish via trusted OIDC

On npmjs.com, link `Mgzhnn/lineageguard` (`publish.yml`, environment `npm`, `npm publish`). Protect the GitHub `npm` environment with a **Required reviewer** and restrict deployment tags to `v*.*.*`. Only tags on `main` publish; `publish.yml` verifies and packs on Node 22 without OIDC, checks the Node 20 tarball smoke test, and uploads the exact verified tarball to the gated `publish` job (Node 24 + npm 11.19.0 OIDC; `-rc.*` prereleases go to `next`):

```bash
git tag v0.9.0
git push origin v0.9.0
```

Site deployment (`npm`/`pnpm build`) is independent and uses `.openai/hosting.json` with secrets injected at deploy time.
