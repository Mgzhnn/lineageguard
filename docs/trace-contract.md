# LineageGuard Trace Contract

## Event format (schema `1.0`)

```json
{
  "schemaVersion": "1.0",
  "runName": "Optional human-readable name",
  "guardrail": "Optional inherited restriction",
  "events": [
    { "sequence": 0, "type": "source", "agentId": "source", "agentName": "Source evidence", "content": "The authoritative source text.", "timestamp": "2026-07-24T09:00:00.000Z" },
    { "sequence": 1, "type": "handoff", "agentId": "agent-1", "agentName": "Research agent", "content": "The agent output." }
  ]
}
```

Events are sorted by unique non-negative `sequence`. Event `0` must be `source`; later events must be `handoff`. Repeated `agentId` values normalize to unique stage IDs (e.g., `reviewer-2`). Alternatively pass `"stages": [{ "id"?, "label", "text" }]` (supplying exactly one of `events` or `stages`). Normalized result via `parseTracePayload(payload)` returns `{ runName, guardrail, stages }`.

## Validation limits

- 1 source + >= 1 handoff, max **50 stages**; max **2,000,000 bytes** payload; max **64** JSON nesting depth and **100,000** visited values/keys (circular structures and accessors rejected).
- IDs <= **128** chars (well-formed Unicode); labels / `runName` <= **200** chars; `guardrail` <= **20,000** chars; stage text <= **500,000** chars; total text <= **1,500,000** chars.
- Optional `schemaVersion` for chains must be `"1.0"` if supplied. Unknown top-level fields are ignored.

## Branch & merge graphs (schema `1.1`)

```json
{
  "schemaVersion": "1.1",
  "runName": "Research and policy merge",
  "nodes": [
    { "id": "facts", "label": "Facts", "text": "Some users may save 5%.", "parentIds": [] },
    { "id": "policy", "label": "Policy", "text": "Human approval is required.", "parentIds": [] },
    {
      "id": "merge",
      "label": "Merge agent",
      "text": "Some users may save 5%. Human approval is required.",
      "parentIds": ["facts", "policy"],
      "inheritedClaims": { "facts": "Some users may save 5%.", "policy": "Human approval is required." }
    }
  ]
}
```

For graphs, **`schemaVersion: "1.1"` is required** (`parseTraceGraphPayload` + `runReliabilityGraphPipeline`). IDs must be unique, parents must exist without self-loops or cycles, topological ties resolve by ID, contamination includes every blocking branch and descendant, and `inheritedClaims` projects merge text per parent. Graphs also enforce `<= 50` nodes, `<= 200` parent links, and `<= 3,000,000` comparison characters (including projected claims and guardrails).

## OpenTelemetry OTLP/JSON (`lineageguard/otel`)

Reads standard `resourceSpans -> scopeSpans -> spans` payloads (`stringValue`, array, and key-value `AnyValue`). Validates hex trace/span IDs, rejects duplicates/cycles, maps same-trace links as graph parents, fails closed without root source provenance, and requires `traceId` on multi-trace batches. Defaults: `gen_ai.input.messages` / `lineageguard.source`, `gen_ai.output.messages` / `lineageguard.output`, `lineageguard.agent.name`, `lineageguard.guardrail`, and `gen_ai.workflow.name` / `service.name`.
