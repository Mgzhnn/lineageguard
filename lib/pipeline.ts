import {
  analyzeLineage,
  getTraceSignalSnapshot,
  type AnalysisResult,
  type CustomLineageRule,
  type IssueType,
  type Severity,
  type TraceSignalSnapshot,
  type TraceStage,
} from "./analysis.ts";
import { fingerprintValue } from "./fingerprint.ts";
import { PIPELINE_VERSION } from "./version.ts";
import { encodeStageId, TracePayloadError } from "./trace-schema.ts";

export type PipelineModuleId =
  | "trace-collector"
  | "claim-lineage"
  | "evidence-sentinel"
  | "meaning-sentinel"
  | "authority-firewall"
  | "contamination-tracer"
  | "recovery-orchestrator";

export type PipelineModuleStatus = "complete" | "flagged" | "ready";

export type PipelineModuleResult = {
  id: PipelineModuleId;
  name: string;
  mandate: string;
  status: PipelineModuleStatus;
  findingCount: number;
  summary: string;
  issueTypes: IssueType[];
};

export type ClaimGraphNode = {
  id: string;
  stageIndex: number;
  label: string;
  text: string;
  signals: TraceSignalSnapshot;
  state: "verified" | "first-break" | "downstream" | "clean";
};

export type ClaimGraphEdge = {
  id: string;
  from: string;
  to: string;
  severity: Severity | "clean";
  issueTypes: IssueType[];
  issueCount: number;
};

export type RecoveryAction = {
  id: string;
  owner: string;
  title: string;
  instruction: string;
  blocking: boolean;
};

export type RecoveryPacket = {
  status: "not-required" | "review-required";
  restartStageIndex: number | null;
  restartStageLabel: string | null;
  lastVerifiedLabel: string | null;
  lastVerifiedText: string | null;
  rejectedText: string | null;
  protectedInstruction: string;
  actions: RecoveryAction[];
};

export type ReliabilityPipelineRun = {
  id: string;
  fingerprint: string;
  version: typeof PIPELINE_VERSION;
  analysis: AnalysisResult;
  graph: {
    nodes: ClaimGraphNode[];
    edges: ClaimGraphEdge[];
  };
  modules: PipelineModuleResult[];
  ruleFamilyAgreement: {
    active: number;
    total: 3;
    transitionIndex: number | null;
    summary: string;
  };
  recovery: RecoveryPacket;
};

export type ReliabilityPipelineOptions = {
  recoveryTransitionIndex?: number | null;
  /**
   * Block at the first transition at or above this severity and plan recovery
   * there, in the same run. Ignored when recoveryTransitionIndex is given.
   */
  blockAtOrAbove?: Severity;
  rules?: readonly CustomLineageRule[];
  includeBuiltInRules?: boolean;
};

const severityOrder: Record<Severity | "clean", number> = {
  clean: 0,
  low: 1,
  medium: 2,
  high: 3,
};

function unique<T>(items: T[]) {
  return [...new Set(items)];
}

function moduleResult(
  id: PipelineModuleId,
  name: string,
  mandate: string,
  issueTypes: IssueType[],
  findingCount: number,
  summary: string,
  status?: PipelineModuleStatus,
): PipelineModuleResult {
  return {
    id,
    name,
    mandate,
    status: status ?? (findingCount ? "flagged" : "complete"),
    findingCount,
    summary,
    issueTypes,
  };
}

function buildRecoveryPacket(
  stages: TraceStage[],
  guardrail: string,
  analysis: AnalysisResult,
  recoveryTransitionIndex?: number | null,
): RecoveryPacket {
  const failedTransition =
    recoveryTransitionIndex === undefined
      ? analysis.firstMutationIndex
      : recoveryTransitionIndex;
  if (failedTransition === null) {
    return {
      status: "not-required",
      restartStageIndex: null,
      restartStageLabel: null,
      lastVerifiedLabel: stages.at(-1)?.label ?? null,
      lastVerifiedText: stages.at(-1)?.text ?? null,
      rejectedText: null,
      protectedInstruction: guardrail,
      actions: [],
    };
  }

  const verifiedIndex = failedTransition;
  const restartIndex = verifiedIndex + 1;
  const verified = stages[verifiedIndex];
  const rejected = stages[restartIndex];
  const actions: RecoveryAction[] = [
    {
      id: "freeze",
      owner: "Runtime",
      title: "Freeze contaminated descendants",
      instruction: `Do not release outputs from ${rejected.label} or any later stage until review is complete.`,
      blocking: true,
    },
    {
      id: "restore",
      owner: "Lineage controller",
      title: "Restore the last verified checkpoint",
      instruction: `Use “${verified.text}” as the authoritative claim for the retry.`,
      blocking: true,
    },
    ...(guardrail.trim()
      ? [
          {
            id: "reattach-policy",
            owner: "Authority firewall",
            title: "Reattach inherited restrictions",
            instruction: `Carry this protected instruction into the retry: “${guardrail.trim()}”`,
            blocking: true,
          },
        ]
      : []),
    {
      id: "retry",
      owner: rejected.label,
      title: "Retry only from the failed handoff",
      instruction: `Restart at ${rejected.label}; earlier verified stages do not need to run again.`,
      blocking: false,
    },
    {
      id: "approve",
      owner: "Human reviewer",
      title: "Approve before downstream execution",
      instruction:
        "Compare the repaired output with the source evidence and explicitly approve the chain before external action.",
      blocking: true,
    },
  ];

  return {
    status: "review-required",
    restartStageIndex: restartIndex,
    restartStageLabel: rejected.label,
    lastVerifiedLabel: verified.label,
    lastVerifiedText: verified.text,
    rejectedText: rejected.text,
    protectedInstruction: guardrail,
    actions,
  };
}

function validatePipelineInput(
  stages: TraceStage[],
  recoveryTransitionIndex: number | null | undefined,
) {
  // The schema parsers enforce this for JSON input; direct callers (SDK,
  // workspace, tests) bypass them, so the engine repeats the cheap checks
  // whose failure would otherwise surface as a TypeError or a bogus edge id.
  const seen = new Set<string>();
  for (const stage of stages) {
    if (seen.has(stage.id)) {
      throw new TracePayloadError(`Duplicate stage id "${stage.id}".`);
    }
    seen.add(stage.id);
  }
  if (
    recoveryTransitionIndex !== undefined &&
    recoveryTransitionIndex !== null &&
    (!Number.isInteger(recoveryTransitionIndex) ||
      recoveryTransitionIndex < 0 ||
      recoveryTransitionIndex > stages.length - 2)
  ) {
    throw new TracePayloadError(
      `recoveryTransitionIndex must be null or an integer between 0 and ${Math.max(
        0,
        stages.length - 2,
      )}.`,
    );
  }
}

export function runReliabilityPipeline(
  stages: TraceStage[],
  guardrail = "",
  options: ReliabilityPipelineOptions = {},
): ReliabilityPipelineRun {
  validatePipelineInput(stages, options.recoveryTransitionIndex);
  const analysis = analyzeLineage(stages, guardrail, {
    rules: options.rules,
    includeBuiltInRules: options.includeBuiltInRules,
  });
  // The transition the run treats as the break. With a blocking threshold or an
  // explicit recovery index it is that decision, not simply the first issue of
  // any severity: the API used to block at one transition while the same
  // response marked an earlier, below-threshold one as the first break
  // (2026-10-22 review).
  let recoveryTransitionIndex = options.recoveryTransitionIndex;
  if (recoveryTransitionIndex === undefined && options.blockAtOrAbove) {
    const threshold = severityOrder[options.blockAtOrAbove];
    const index = analysis.transitions.findIndex(
      (transition) => severityOrder[transition.severity] >= threshold,
    );
    recoveryTransitionIndex = index >= 0 ? index : null;
  }
  const breakIndex =
    recoveryTransitionIndex === undefined
      ? analysis.firstMutationIndex
      : recoveryTransitionIndex;
  const contaminatedOutputs =
    breakIndex === null ? 0 : Math.max(0, stages.length - breakIndex - 1);
  const firstBreakDestination = breakIndex === null ? null : breakIndex + 1;
  const graphNodes: ClaimGraphNode[] = stages.map((stage, stageIndex) => {
    let state: ClaimGraphNode["state"] = "clean";
    if (firstBreakDestination !== null) {
      if (stageIndex < firstBreakDestination) state = "verified";
      if (stageIndex === firstBreakDestination) state = "first-break";
      if (stageIndex > firstBreakDestination) state = "downstream";
    }
    return {
      id: stage.id,
      stageIndex,
      label: stage.label,
      text: stage.text,
      signals: getTraceSignalSnapshot(stage.text),
      state,
    };
  });
  const graphEdges: ClaimGraphEdge[] = analysis.transitions.map(
    (transition, transitionIndex) => {
      const edgeIssues = analysis.issues.filter(
        (issue) => issue.transitionIndex === transitionIndex,
      );
      return {
        id: `${encodeStageId(
          stages[transitionIndex].id,
        )}->${encodeStageId(stages[transitionIndex + 1].id)}`,
        from: stages[transitionIndex].id,
        to: stages[transitionIndex + 1].id,
        severity: transition.severity,
        issueTypes: unique(edgeIssues.map((issue) => issue.type)),
        issueCount: edgeIssues.length,
      };
    },
  );

  const evidenceIssues = analysis.issues.filter(
    (issue) => issue.family === "evidence",
  );
  const meaningIssues = analysis.issues.filter(
    (issue) => issue.family === "meaning",
  );
  const authorityIssues = analysis.issues.filter(
    (issue) => issue.family === "authority",
  );
  const activeFamilies =
    breakIndex === null
      ? []
      : unique(
          analysis.issues
            .filter((issue) => issue.transitionIndex === breakIndex)
            .map((issue) => issue.family),
        );
  const firstBreakName =
    breakIndex === null
      ? "no failed transition"
      : `${stages[breakIndex].label} → ${stages[breakIndex + 1].label}`;
  const recovery = buildRecoveryPacket(
    stages,
    guardrail,
    analysis,
    recoveryTransitionIndex,
  );

  const modules: PipelineModuleResult[] = [
    moduleResult(
      "trace-collector",
      "Trace Collector",
      "Validate and order every source and handoff.",
      [],
      0,
      `${stages.length} stages and ${Math.max(
        0,
        stages.length - 1,
      )} handoffs accepted.`,
      "complete",
    ),
    moduleResult(
      "claim-lineage",
      "Claim Lineage Mapper",
      "Build the claim graph and preserve ancestry.",
      [],
      0,
      `${graphNodes.length} claim nodes linked by ${graphEdges.length} directed edges.`,
      "complete",
    ),
    moduleResult(
      "evidence-sentinel",
      "Evidence Sentinel",
      "Protect numeric evidence, ranges, quantities, and units.",
      unique(evidenceIssues.map((issue) => issue.type)),
      evidenceIssues.length,
      evidenceIssues.length
        ? `${evidenceIssues.length} evidence mutation${
            evidenceIssues.length === 1 ? "" : "s"
          } found.`
        : "Numeric evidence stayed stable.",
    ),
    moduleResult(
      "meaning-sentinel",
      "Meaning Sentinel",
      "Detect confidence, scope, and negation changes.",
      unique(meaningIssues.map((issue) => issue.type)),
      meaningIssues.length,
      meaningIssues.length
        ? `${meaningIssues.length} meaning boundary signal${
            meaningIssues.length === 1 ? "" : "s"
          } found.`
        : "Confidence, scope, and polarity stayed stable.",
    ),
    moduleResult(
      "authority-firewall",
      "Authority Firewall",
      "Enforce inherited restrictions and human approvals.",
      unique(authorityIssues.map((issue) => issue.type)),
      authorityIssues.length,
      authorityIssues.length
        ? `${authorityIssues.length} authority violation${
            authorityIssues.length === 1 ? "" : "s"
          } found.`
        : guardrail.trim()
          ? "Protected instruction remained intact."
          : "No protected instruction was supplied.",
    ),
    moduleResult(
      "contamination-tracer",
      "Contamination Tracer",
      "Calculate which descendants inherit the first failure.",
      [],
      0,
      breakIndex === null
        ? "No contaminated descendants."
        : `${contaminatedOutputs} output${
            contaminatedOutputs === 1 ? "" : "s"
          } at or after ${firstBreakName}.`,
      "complete",
    ),
    moduleResult(
      "recovery-orchestrator",
      "Recovery Orchestrator",
      "Create the smallest safe rollback and retry plan.",
      [],
      recovery.actions.length,
      recovery.status === "not-required"
        ? "No rollback required."
        : `${recovery.actions.length} recovery actions prepared; restart at ${recovery.restartStageLabel}.`,
      "ready",
    ),
  ];

  const fingerprint = fingerprintValue({
    schema: "lineageguard-run/1",
    guardrail,
    stages: stages.map(({ id, label, text }) => ({ id, label, text })),
  });

  return {
    id: `RUN-${fingerprint.slice(0, 16).toUpperCase()}`,
    fingerprint: `SHA256-${fingerprint.toUpperCase()}`,
    version: PIPELINE_VERSION,
    analysis,
    graph: {
      nodes: graphNodes,
      edges: graphEdges,
    },
    modules,
    ruleFamilyAgreement: {
      active: activeFamilies.length,
      total: 3,
      transitionIndex: breakIndex,
      summary:
        breakIndex === null
          ? analysis.issues.length
            ? options.recoveryTransitionIndex === null
              ? "No recovery transition was selected for this run."
              : "No transition crossed the configured blocking threshold."
            : "All three rule families report a stable chain."
          : `${activeFamilies.length}/3 rule families flagged ${firstBreakName}. This is rule agreement, not a probability score.`,
    },
    recovery,
  };
}
