# Security Policy

## Supported versions

Security fixes apply to the latest released minor series (0.9.x). Earlier releases, including 0.8.x, do not receive fixes.

## Reporting a vulnerability

Report vulnerabilities privately via GitHub Security Advisories on `Mgzhnn/lineageguard`. Never include approval tokens, tenant secrets, or private trace data in public issues.

## Security boundary

LineageGuard runs inside a host application. Hosts must:

- keep side-effect tool implementations outside model-controlled code;
- issue and verify scoped one-time approval tokens via an authenticated service;
- persist snapshots and `toolExecutionStore` records in trusted, transactional storage;
- sanitize `oai-authenticated-user-email` when enabling `LINEAGEGUARD_TRUST_WORKSPACE_IDENTITY=true` behind a dispatcher;
- apply distributed locking, globally coordinated quotas, and GenAI trace redaction in multi-worker deployments.

The library fails closed on invalid approvals, malformed or inconsistent snapshots (structural validation only — storage integrity remains a host responsibility), missing OTLP root provenance, and trace-limit violations. Hosted `POST /api/evaluate` returns `503` when no auth is configured, `401` on missing/invalid credentials, and `429` when rate-limited (`GET /api/health` is public). It is not a substitute for source verification or compliance review.

## Dependency audit policy

CI runs `pnpm run audit:security` (`pnpm audit --audit-level high`) with `pnpm-lock.yaml`. `pnpm-workspace.yaml` retains three `auditConfig.ignoreGhsas` exceptions (`GHSA-w3rx-r6r6-pgpr` and `GHSA-5p2g-fcmc-qvqq` on `image-size`, `GHSA-vfj7-8cjw-p6xm` on dev-only `braces@3.0.3`, reached via eslint/vinext globs); `pnpm audit --audit-level high` currently reports no advisories. Keep exceptions tracked until upstream dependencies drop or patch them.
