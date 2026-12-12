<div align="center">

# 🛡️ LineageGuard

**Catch the first broken handoff in your multi-agent run — before the next agent acts on it.**

[![CI](https://github.com/Mgzhnn/lineageguard/actions/workflows/ci.yml/badge.svg)](https://github.com/Mgzhnn/lineageguard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/lineageguard)](https://www.npmjs.com/package/lineageguard)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.13-brightgreen)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](./tsconfig.json)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-success)](./sdk/package.json)

[**Live demo**](https://lineageguard.ugrp44group.chatgpt.site) · [npm package](https://www.npmjs.com/package/lineageguard) · [Architecture](./ARCHITECTURE.md) · [Framework integrations](./docs/framework-integrations.md)

*A free, model-optional reliability control plane for AI agent handoffs.*

<img src="docs/media/hero.png" alt="LineageGuard workspace showing Truth-Decay Replay catching a claim mutation at the first broken handoff." width="100%" />

</div>

---

Multi-agent systems play telephone: hedges disappear, draft-only instructions get dropped, `$5k` turns into `$50k`. LineageGuard judges the **chain**, not just the final answer — identifying the first handoff where **evidence, meaning, or authority** changed, tracing the downstream blast radius, preparing the smallest safe retry, and blocking unsafe handoffs and unapproved side-effect tools before execution.

Deterministic local analysis requires no model API, database, or account. Built-in lexical rules cover English; dynamic semantic review is available via a host-provided judge.

## Five surfaces, one engine

| Surface | Role |
| --- | --- |
| 🚦 **Runtime supervisor** | Resumable session that blocks unsafe handoffs before downstream agents run |
| 🔐 **Tool registry** | Host-owned tools with scoped one-time approvals and idempotency |
| 🕸️ **DAG analyzers** | Chain and branch/merge analysis with per-parent claim projection |
| 📡 **OTLP adapter** | Dependency-free OTLP/JSON ingestion for OpenTelemetry GenAI spans |
| 🔬 **Forensic workspace** | Local-first Truth-Decay Replay UI and framework-neutral HTTP gate |

## Try the SDK in 10 seconds

Requires Node.js >= 20 (`pnpm add lineageguard`). Save as `quickstart.mjs` and run `node quickstart.mjs`:

```js
import { LineageGuardSession } from "lineageguard";

const guard = new LineageGuardSession()
  .recordSource("Budget", "The budget is $5k.");
const decision = guard.inspectHandoff(
  "writer", "Writer", "The budget is $50,000.",
);
console.log(decision.status); // blocked
console.log(guard.isFrozen()); // true
```

## Seven-module pipeline

1. **Trace Collector** validates and orders the source and handoffs.
2. **Claim Lineage Mapper** builds the claim ancestry graph.
3. **Evidence Sentinel** compares canonicalized numbers, ranges, money, dates, metric units (`$5k` = `$5,000`, `500mg` = `0.5g`, `2026-07-24` = `July 24, 2026`, `three customers` = `3 customers`).
4. **Meaning Sentinel** tracks English certainty, quantifiers, dropped qualifiers, and negations (plus optional semantic judge).
5. **Authority Firewall** enforces English restrictions and scoped tool-approval gates.
6. **Contamination Tracer** marks all descendants of every failed edge.
7. **Recovery Orchestrator** freezes contaminated descendants and builds a minimal rollback-and-retry packet.

Rule-family agreement counts how many independent families flagged a transition (never presented as a probability). When a stage or guardrail has at least 8 letters and fewer than 30% fall in Latin ranges — or at least 6 words with fewer than 8% common English function words — LineageGuard raises a visible low-severity coverage signal rather than passing silently.

## Quick start (local workspace & demos)

Prerequisite: Node.js >= 22.13 and `pnpm@11.9.0`.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Run the dependency-free SDK reference demos:

```bash
pnpm demo:agent
pnpm demo:otel
pnpm demo:semantic
```

## Instrument an agent runtime

```ts
import { LineageGuardSession } from "lineageguard";

const guard = new LineageGuardSession({
  runName: "Customer support run",
  guardrail: "Draft only. Do not contact the customer.",
  blockAtOrAbove: "medium",
  approvalVerifier: approvalService.verify,
  tools: [
    {
      name: "send-email",
      action: "Send customer response",
      sideEffect: true,
      execute: emailProvider.send,
    },
  ],
}).recordSource("Customer request", sourceText);

const result = await guard.runSequence(agents, applicationContext);
if (result.status === "blocked") {
  showHumanReview(result.report.recovery);
  if (guard.isFrozen() && reviewerApproved) {
    guard.resetToLastVerified();
  }
}
```

Inside agent callbacks, use the restricted registered client (`tools.execute("send-email", email, { approval, idempotencyKey })`) and persist durable state with `checkpoint(store)` and `LineageGuardSession.resume(...)`. `toolExecutionStore` (unreleased on `main`, after `0.9.0`) additionally persists consumed tokens and pending idempotency records before side-effect execution. See [docs/agent-runtime-integration.md](./docs/agent-runtime-integration.md) and [docs/framework-integrations.md](./docs/framework-integrations.md).

## Optional semantic judge & analysis modes

Set `analysisMode` to `"deterministic"` (offline lexical/numeric rules), `"hybrid"` (recommended: deterministic rules + `semanticJudge`), or `"semantic"` (judge-only). Hybrid/semantic runs use `await guard.inspectHandoffAsync(...)` (default `semanticJudgeTimeoutMs = 30_000`, fail-closed by default). Handoffs over `TRACE_LIMITS` (50 stages, 500,000 chars/stage, 1,500,000 total) return a blocked decision without freezing the session.

## Graphs (DAGs), OTLP & HTTP gate

- **Branches & merges:** `LineageGuardGraphRun` (or schema `1.1`) projects `inheritedClaims[parentId]` onto each merge parent so independent branches are not conflated.
- **OpenTelemetry (`lineageguard/otel`):** `runOtlpReliabilityPipeline(otlpJson, { traceId, guardrail })` ingests `gen_ai.input.messages` / `gen_ai.output.messages` and fails closed if a root output lacks an authoritative source.
- **HTTP gate (`POST /api/evaluate`, `GET /api/health`):** Accepts schema `1.0` (`stages` or `events`) and `1.1` (graphs) traces up to 2 MB (see [docs/trace-contract.md](./docs/trace-contract.md)). `/api/health` is public; `/api/evaluate` returns `503` when no auth is configured (except loopback with `NODE_ENV=development`), `401` on missing/invalid credentials (`LINEAGEGUARD_TRUST_WORKSPACE_IDENTITY=true` using `oai-authenticated-user-email` behind a header-sanitizing dispatcher, or `LINEAGEGUARD_API_KEYS_JSON` with `x-lineageguard-tenant` + bearer auth), and `429` when rate-limited (`LINEAGEGUARD_RATE_LIMIT_PER_MINUTE` per isolate, plus 10/min failed-credential limit per caller+tenant).

## Verify & evaluate

```bash
pnpm run verify
pnpm run audit:security
```

The `curated-regression-v2` suite (86 cases at `medium`, minimum `0.90` on precision, recall, specificity, and expected-signal coverage; two documented `knownFailure` cases count toward metrics without failing the gate) measures:

| Metric | Result |
| --- | --- |
| Precision | 95.6% |
| Recall | 100% |
| Specificity | 95.3% |
| Expected-signal coverage | 100% |
| False-positive rate | 4.7% |

See [docs/releasing.md](./docs/releasing.md) for npm trusted-publishing release steps.

## Privacy, cost & honest limits

- **Privacy & cost:** Deterministic mode makes zero network calls ($0); browser trace analysis stays in React state (2 MB import limit).
- **Smoke detector, not truth oracle:** Built-in lexicons cover English only; subtle sarcasm, false source premises, and unannotated paraphrases require `semanticJudge` or human review.
- **Host boundary:** `LineageGuardSession` is serial; snapshot durability, distributed locks, global rate limits, and keeping tool implementations unreachable outside registered wrappers remain host responsibilities. **`resetToLastVerified()` does NOT authenticate a reviewer** and only runs when frozen — the host must authenticate approval before resetting.

## Repository layout

```text
app/            Vinext / Next.js control-plane UI and /api/health, /api/evaluate routes
lib/            Deterministic analysis, graph DAG, fingerprinting, pipeline, schema, auth
sdk/            Zero-dependency npm package (lineageguard, runtime, graph, otel, analysis, pipeline)
evals/          Curated regression benchmark (cases.ts, run.ts)
examples/       Executable agent runtime, OTLP, and semantic-judge demos
docs/           Runtime integration, framework guides, trace contract, releasing
tests/          Engine, runtime, SDK package/tarball, and rendered-HTML suites
ARCHITECTURE.md Design boundaries and runtime flow
```

## License

[MIT](./LICENSE)
