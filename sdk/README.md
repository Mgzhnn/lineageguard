# lineageguard

Zero-dependency claim-lineage analysis and runtime enforcement for AI agent handoffs.

[Live demo](https://lineageguard.ugrp44group.chatgpt.site) · [GitHub](https://github.com/Mgzhnn/lineageguard) · [Framework integrations](https://github.com/Mgzhnn/lineageguard/blob/main/docs/framework-integrations.md)

## Install

```bash
pnpm add lineageguard
```

Supports Node.js >= 20 with ESM JS, `.d.ts` declarations, source maps, and 0 runtime dependencies.

## Runnable quickstart

Save as `quickstart.mjs` and run `node quickstart.mjs`:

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

## Runtime session & tool gate

```ts
import { LineageGuardSession } from "lineageguard";

const guard = new LineageGuardSession({
  guardrail: "Preserve uncertainty. Approval before publishing.",
  approvalVerifier: verifyApproval,
  tools: [{ name: "publish", action: "Publish article", sideEffect: true, execute: publishArticle }],
}).recordSource("Research source", sourceText);

const result = await guard.runSequence(agents, applicationContext);
if (result.status === "blocked") queueReview(result.report.recovery);
```

- **Analysis modes:** `"deterministic"` (offline English/numeric rules), `"hybrid"` (rules + `semanticJudge`), or `"semantic"` (judge-only). Hybrid/semantic require `await guard.inspectHandoffAsync(...)` (default `semanticJudgeTimeoutMs = 30_000`, `AbortSignal`, fail-closed by default). Handoffs over `TRACE_LIMITS` (50 stages, 500k chars/stage, 1.5M total) return a blocked decision without recording or freezing.
- **Tool safety:** Side-effect tools require explicit policy or a sync/async `approvalVerifier`. Tokens are reserved while async verification is pending and consumed once (use `authorizeToolAsync()` for async preflight without execution). On `main` (unreleased after `0.9.0`), `toolExecutionStore` persists consumed tokens and pending idempotency records before side effects execute. Failed/blocked tool calls clear pending idempotency records so retries re-invoke. Keep tool implementations, approval issuance, durable storage, and locks outside model-controlled code.
- **Serial consistency & recovery:** Overlapping agent/handoff operations reject; wait for active tools/approvals before `toSnapshot()` / `checkpoint()`. Returned reports/decisions are defensive copies. `resetToLastVerified()` does NOT authenticate a reviewer and restores immediately when frozen; the host must verify human approval beforehand.

## Graphs (`lineageguard/graph`) & OTLP (`lineageguard/otel`)

```ts
import { LineageGuardGraphRun } from "lineageguard/graph";
import { runOtlpReliabilityPipeline } from "lineageguard/otel";

const graphReport = new LineageGuardGraphRun({ guardrail })
  .recordRoot("source", "Source", sourceText)
  .recordHandoff("writer", "Writer", writerOutput, ["source"])
  .finalize();

const otlpReport = runOtlpReliabilityPipeline(otlpJson, { traceId, guardrail });
```

Graphs enforce `<= 50` nodes, `<= 200` parent links, and `<= 3,000,000` comparison characters with `inheritedClaims` projections per parent; OTLP ingests `gen_ai.input.messages`/`gen_ai.output.messages` spans/links and fails closed without a root source. JSON imports cap at 2 MB, 64 nesting levels, and 100k visited values. Fingerprint canonicalization escapes tag-shaped objects, distinguishes sparse arrays, sorts keys with locale-independent code-unit order, and rejects accessors, custom properties on built-in values, built-in subclasses, and depth > 100 (convert `Buffer` to a plain `Uint8Array`).

## Exports

- `lineageguard`: complete SDK & types
- `lineageguard/runtime`: runtime supervisor & tool gate
- `lineageguard/graph`: DAG builder
- `lineageguard/otel`: OTLP/JSON adapter
- `lineageguard/analysis`: deterministic detector
- `lineageguard/pipeline`: pipeline & recovery builder

LineageGuard is an inspectable guard layer, not a truth oracle. Hosts remain responsible for factual verification, authenticated approvals, transactional persistence, and tamper-proof tool boundaries.
