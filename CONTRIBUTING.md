# Contributing

Prerequisite: Node.js >= 22.13 and the `pnpm` version pinned in `package.json` (implicit peers off, native build scripts allowlisted).

```bash
pnpm install --frozen-lockfile
pnpm run verify
```

Keep detectors deterministic/explainable, preserve fail-closed boundaries across tools/approvals/snapshots/API/OTLP, add anonymized `evals/cases.ts` entries and tests for behavioral fixes, and keep `sdk/` free of runtime dependencies. CI also tests the packed tarball across all export subpaths.
