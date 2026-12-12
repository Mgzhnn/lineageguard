# Framework integrations

Inspect proposed handoffs before passing them downstream, and wrap side-effecting tool implementations behind LineageGuard's registered client.

## OpenAI Agents SDK

```ts
import { Agent, run } from "@openai/agents";
import { LineageGuardSession } from "lineageguard";

const researcher = new Agent({ name: "Researcher", instructions: "Summarize evidence and preserve uncertainty." });
const writer = new Agent({ name: "Writer", instructions: "Draft without strengthening claims." });

const guard = new LineageGuardSession({
  guardrail: "Preserve uncertainty. Human approval before publishing.",
  blockAtOrAbove: "medium",
}).recordSource("Authoritative source", sourceText);

const researchRun = await run(researcher, sourceText);
if (typeof researchRun.finalOutput !== "string") throw new Error("Researcher did not return text.");
const researchGate = await guard.inspectHandoffAsync("researcher", researcher.name, researchRun.finalOutput);
if (researchGate.status === "blocked") {
  await queueHumanReview(researchGate.report.recovery);
  throw new Error("LineageGuard blocked the researcher handoff.");
}

const writingRun = await run(writer, researchGate.output);
if (typeof writingRun.finalOutput !== "string") throw new Error("Writer did not return text.");
const writingGate = await guard.inspectHandoffAsync("writer", writer.name, writingRun.finalOutput);
if (writingGate.status === "blocked") {
  await queueHumanReview(writingGate.report.recovery);
  throw new Error("LineageGuard blocked the writer handoff.");
}
```

## LangGraph.js

```ts
import { StateGraph, StateSchema, START, END } from "@langchain/langgraph";
import { z } from "zod/v4";
import { LineageGuardSession } from "lineageguard";

const WorkflowState = new StateSchema({ currentText: z.string() });
const guard = new LineageGuardSession({
  guardrail: "Preserve uncertainty. Do not publish without approval.",
  blockAtOrAbove: "medium",
}).recordSource("Authoritative source", sourceText);

const guardedWriter: typeof WorkflowState.Node = async (state) => {
  const proposed = await invokeWriterAgent(state.currentText);
  const decision = await guard.inspectHandoffAsync("writer", "Writer", proposed);
  if (decision.status === "blocked") {
    await queueHumanReview(decision.report.recovery);
    throw new Error("LineageGuard blocked the writer node.");
  }
  return { currentText: decision.output };
};

const graph = new StateGraph(WorkflowState)
  .addNode("writer", guardedWriter)
  .addEdge(START, "writer")
  .addEdge("writer", END)
  .compile();
```

Persist `guard.toSnapshot()` alongside LangGraph checkpoints for durable workflows, or use `LineageGuardGraphRun` for branch/merge DAGs. For non-JS runtimes, self-host `POST /api/evaluate` with tenant auth (the public demo returns `503` unconfigured) and keep tool boundaries inside the host process.
