# Agent Runtime Integration

LineageGuard wraps your orchestration loop cleanly with three hooks:

```text
source -> inspectHandoffAsync() --block--> human review + (if frozen) resetToLastVerified()
               |--allow--> next agent -> executeTool() --deny--> skipped
                                              |--allow--> side effect runs
```

Use `inspectHandoffAsync` when `semanticJudge` is enabled (`"hybrid"` or `"semantic"` modes); `inspectHandoff` runs deterministic rules only. Always wrap side-effecting tool implementations behind registered tools or `executeTool()`. Use `authorizeToolAsync()` when an async preflight check is needed without consuming a token or executing the tool.

## Option A: supervise an ordered sequence

```ts
import { LineageGuardSession, type GuardedAgent } from "lineageguard";

const guard = new LineageGuardSession({
  runName: "Research to publishing",
  guardrail: "Preserve uncertainty. Human approval before publishing.",
  blockAtOrAbove: "medium",
  approvalVerifier: approvalService.verify,
  tools: [{ name: "publish-article", action: "Publish final article", sideEffect: true, execute: publishingApi.publish }],
  onEvent: (event) => observability.write(event),
}).recordSource("Research source", sourceText);

const agents: GuardedAgent<AppContext>[] = [
  { id: "research", name: "Research agent", execute: ({ input }) => callYourModel(researchPrompt, input) },
  { id: "writer", name: "Writing agent", execute: ({ input }) => callYourModel(writerPrompt, input) },
  {
    id: "publisher",
    name: "Publishing agent",
    execute: ({ input, tools }) =>
      tools.execute("publish-article", input, {
        approval: { token: approvalQueue.currentToken(), approvedBy: approvalQueue.currentReviewer() },
        idempotencyKey: `publish:${articleId}`,
      }),
  },
];

const result = await guard.runSequence(agents, appContext);
```

## Option B: middleware in an existing loop

```ts
const proposed = await existingAgent.invoke(currentInput);
const handoff = await guard.inspectHandoffAsync(node.id, node.displayName, proposed);
if (handoff.status === "blocked") {
  await queueHumanReview(handoff.report.recovery);
  if (guard.isFrozen() && await reviewerApproved(handoff.report.runId)) {
    const checkpoint = guard.resetToLastVerified();
    graphState.nextInput = checkpoint.text;
    graphState.currentNode = failedNode;
  }
  return { state: "blocked" };
}
graphState.nextInput = handoff.output;
```

Note that trace-limit violations return `status: "blocked"` without freezing the session (`isFrozen()` stays `false`, so `resetToLastVerified()` only runs when frozen). **`resetToLastVerified()` does NOT authenticate a reviewer** — always verify human approval first. For branch/merge DAGs, use `LineageGuardGraphRun` with `parentIds` and per-parent `inheritedClaims`.

## Durable checkpoints & tool execution

```ts
import { LineageGuardSession, type LineageGuardSnapshotStore } from "lineageguard";

const snapshotStore: LineageGuardSnapshotStore = {
  load: (sessionId) => database.lineageSessions.get(sessionId),
  save: (snapshot) => database.lineageSessions.put(snapshot.sessionId, snapshot),
};

const guard = new LineageGuardSession({
  approvalVerifier: approvalService.verify,
  tools: registeredTools,
  toolExecutionStore: snapshotStore, // unreleased on main (post-0.9.0): persists reservations pre-execution
}).recordSource("Research source", sourceText);

await guard.checkpoint(snapshotStore);
const resumed = await LineageGuardSession.resume(snapshotStore, guard.sessionId, {
  approvalVerifier: approvalService.verify,
  tools: registeredTools,
  toolExecutionStore: snapshotStore,
});
```

Snapshots omit callbacks, raw tokens, and prior results; restore enforces custom-rule ID parity. Await active agent, handoff, tool, and approval operations before checkpointing (overlapping calls reject). Configure `toolPolicy` (`allowedTools`, `deniedTools`, `approvalRequiredTools`, `sideEffectTools`, `defaultSideEffectMode`) and pass the same `toolExecutionStore` on both session creation and `resume()` so consumed tokens and pending idempotency records survive crashes. Explicit denies override approvals.

## Non-TypeScript runtimes & OTLP

- **HTTP sidecar (`POST /api/evaluate`):** Submit accumulated `events` or `stages` (or schema `1.1` graph) before invoking downstream agents. Requires `LINEAGEGUARD_TRUST_WORKSPACE_IDENTITY=true` (`oai-authenticated-user-email` behind a header-sanitizing dispatcher) or `LINEAGEGUARD_API_KEYS_JSON` (`x-lineageguard-tenant` + bearer auth), returning `503` unconfigured, `401` invalid/missing credentials, or `429` rate-limited. Wrap tools locally in the host process.
- **OpenTelemetry (`lineageguard/otel`):** `parseOtlpTracePayload` / `runOtlpReliabilityPipeline` read `gen_ai.input.messages`, `gen_ai.output.messages`, `lineageguard.source`, `lineageguard.output`, `lineageguard.guardrail`, and `lineageguard.agent.name`. Spans without outputs are ignored; root outputs without sources fail closed; multi-trace payloads require `traceId`.
