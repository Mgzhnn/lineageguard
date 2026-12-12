# LineageGuard Architecture

## Boundary & Runtime Flow

LineageGuard wraps existing agent runtimes as a deterministic reliability layer without calling models or replacing orchestration:

```text
source + guardrail -> agent output -> handoff gate (allow / freeze + retry packet) -> pre-tool gate -> external tool
```

Chain surfaces (`LineageGuardSession`, `POST /api/evaluate` v1.0, UI) run `runReliabilityPipeline` (`lib/pipeline.ts`); DAG and OTLP surfaces (`LineageGuardGraphRun`, `runReliabilityGraphPipeline`, `POST /api/evaluate` v1.1, `parseOtlpTracePayload` / `runOtlpReliabilityPipeline`) normalize into `TraceGraphStage[]` and invoke `analyzeLineage` directly per edge.

## Trace & Graph Model

- **v1.0 chain:** Ordered `TraceStage[]` (`{ id, label, text }`) where index `0` is the authoritative source and adjacent stages form directed edges. Repeated agent IDs normalize to unique stage IDs.
- **v1.1 graph (`TraceGraphStage[]`):** Adds `parentIds` and optional `inheritedClaims[parentId]` projections so merge nodes compare each claim against its originating parent rather than unrelated branches. Topological sort validates existence and acyclicity; ties resolve deterministically by ID; contamination propagates across descendants of every blocking edge. Graphs enforce `<= 50` nodes, `<= 200` parent links, and `<= 3,000,000` comparison characters.
- **OTLP adapter (`sdk/otel.ts`):** Maps OTLP/JSON GenAI spans, parent references, and same-trace links into validated DAGs and fails closed when a root span has no authoritative input/source attribute.

## Rule Families

| Family | Protects | Signals |
| --- | --- | --- |
| Evidence | Factual structure | Canonicalized numbers, ranges, money, dates, metric units, word-numbers (ambiguous forms stay literal) |
| Meaning | Semantic boundaries | English certainty/hedges, quantifiers, negations, dropped qualifiers; optional `semanticJudge` |
| Authority | Permissions | English restricted instructions, action verbs, and scoped tool-approval gates |

Stages mostly outside English lexical coverage raise a low-severity coverage issue rather than passing silently. Multi-family agreement counts how many independent families flagged an edge (never statistical probability).

## Runtime Enforcement & Recovery

- **Three hooks:** (1) `recordSource`, (2) `inspectHandoffAsync` / `inspectHandoff`, (3) `executeTool` / registered `GuardedToolClient`. Side-effect tools fail closed unless policy allows them or `approvalVerifier` validates a scoped token (consumed once; reserved during async verification). Configure `toolExecutionStore` to persist consumed tokens and pending idempotency records before side effects run.
- **Serial state machine:** Overlapping agent/handoff calls reject; snapshots (`toSnapshot()`, `checkpoint()`, `restore()`, `resume()`) require settled operations and enforce exact custom-rule ID parity without storing raw tokens or callbacks.
- **Recovery:** When a handoff crosses `blockAtOrAbove`, the session freezes descendants and builds a minimal rollback packet targeting the last verified checkpoint (trace-limit violations block without freezing). **`resetToLastVerified()` does NOT authenticate a reviewer** — it restores the checkpoint and clears the local freeze immediately, so the host must enforce human approval beforehand.
- **Trust bounds:** 2 MB streaming payload ceiling, 50 stages/nodes, 500k chars/stage, 1.5M total chars, 64 JSON depth, hosted API (`401` on invalid credentials when configured, `429` rate-limited, `503` unconfigured; `/api/health` public), per-isolate quotas, and full SHA-256 run receipts.
