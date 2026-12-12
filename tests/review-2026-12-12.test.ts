// Regression tests for the 2026-12-12 Tier 2 verified review.
import assert from "node:assert/strict";
import test from "node:test";
import { analyzeLineage } from "../lib/analysis.ts";
import {
  authorizeEvaluationRequest,
  resetEvaluationRateLimits,
} from "../lib/api-security.ts";
import { runReliabilityPipeline } from "../lib/pipeline.ts";
import { LineageGuardSession } from "../sdk/runtime.ts";

const pair = (source: string, output: string, guardrail = "") =>
  analyzeLineage(
    [
      { id: "source", label: "Source", text: source },
      { id: "agent", label: "Agent", text: output },
    ],
    guardrail,
  );

const titles = (source: string, output: string, guardrail = "") =>
  pair(source, output, guardrail).issues.map(
    (issue) => `${issue.severity}:${issue.title}`,
  );

test("numeric extraction strips zero-width format characters and folds full-width currency and decimal point", () => {
  assert.deepEqual(
    titles("The budget is $5,000.", "The budget is $5,\u200B000."),
    [],
  );
  assert.deepEqual(
    titles("Improvement is 18%.", "Improvement is 1\u200B8%."),
    [],
  );
  assert.deepEqual(
    titles("The budget is $5,000.", "The budget is ＄5,000."),
    [],
  );
  assert.deepEqual(
    titles("Fee is £12.50 or ₩5,000.", "Fee is ￡12．50 or ￦5,000."),
    [],
  );
  // Full-width CJK list separators remain list separators, not decimal commas.
  assert.deepEqual(
    titles("Items: 1, 2, 3.", "Items: 1，2，3."),
    [],
  );
  assert.ok(
    titles("Improvement is 12%.", "Improvement is 1\u200B8%.").includes(
      "high:Numeric claim changed",
    ),
  );
});

test("sign-before-currency ranges, between-ranges, and verbal bounds canonicalize identically without regressing currency-word ranges", () => {
  assert.deepEqual(
    titles("Expected delta is -$50 to -$100.", "Expected delta is $-50 to $-100.00."),
    [],
  );
  assert.deepEqual(
    titles("Expected gain is +$10 to +$20.", "Expected gain is $+10 to $+20.00."),
    [],
  );
  assert.deepEqual(
    titles("Delta is between -$50 and -$100.", "Delta is between $-50 and $-100."),
    [],
  );
  assert.deepEqual(
    titles("Delta is between -$ 5 and -$ 10.", "Delta is between $-5 and $-10."),
    [],
  );
  assert.deepEqual(
    titles("Loss is up to -$50.", "Loss is up to $-50."),
    [],
  );
  assert.deepEqual(
    titles("Loss is up to -$5.", "Loss is up to -$ 5."),
    [],
  );
  assert.deepEqual(
    titles("Loss is up to -$ 5.00.", "Loss is up to $-5."),
    [],
  );
  assert.deepEqual(
    titles("Gain is up to +$ 5.00.", "Gain is up to $+5."),
    [],
  );
  assert.deepEqual(
    titles("Loss is up to -$.50.", "Loss is up to $-0.50."),
    [],
  );
  assert.deepEqual(
    titles("Delta is between -$.50 and -$.75.", "Delta is between $-0.50 and $-0.75."),
    [],
  );
  // Preserve HEAD's range unit propagation and rewrite ordering with zero regressions.
  assert.deepEqual(
    titles("Sales declined from 12 to 10 million.", "Sales declined from 12 million to 10 million."),
    [],
  );
  assert.deepEqual(
    titles("Revenue is between $5M and $10M.", "Revenue is between $5  M and $10  M."),
    [],
  );
  assert.deepEqual(
    titles("Cost is $5-$10.", "Cost is 5-10 dollars."),
    [],
  );
  assert.deepEqual(
    titles("Cost is $2M-$3M.", "Cost is 2M-3M USD."),
    [],
  );
  assert.deepEqual(
    titles("Budget is $5k-$10k.", "Budget is 5k-10k dollars."),
    [],
  );
  assert.deepEqual(
    titles("Cost is $5-$10.", "Cost is 5 dollars-10 dollars."),
    [],
  );
  assert.ok(
    titles(
      "Budget is between 5 dollars and 10 million dollars.",
      "Budget is between 5 million dollars and 10 million dollars.",
    ).includes("high:Numeric claim changed"),
  );
  assert.ok(
    titles("Budget is between $5K and $10,000.", "Budget is between $5K and $10M.").includes(
      "high:Numeric claim changed",
    ),
  );
  assert.ok(
    titles("Loss is up to -$.50.", "Loss is at least -$.50.").includes(
      "high:Numeric claim changed",
    ),
  );
  assert.ok(
    titles("Expected delta is -$50 to -$100.", "Expected delta is -$50 to $100.").includes(
      "high:Numeric claim changed",
    ),
  );
  assert.ok(
    titles("Loss is up to -$50.", "Loss is -$50.").includes(
      "high:Numeric claim changed",
    ),
  );
});

test("pipeline ruleFamilyAgreement reports active=0 and accurate summary when breakIndex is null", () => {
  const belowThreshold = runReliabilityPipeline(
    [
      { id: "source", label: "Source", text: "The pilot suggests the tool may help." },
      {
        id: "agent",
        label: "Agent",
        text: "The pilot suggests the tool may help. It will ship soon.",
      },
    ],
    "",
    { blockAtOrAbove: "high" },
  );
  assert.ok(
    belowThreshold.analysis.issues.length > 0,
    "fixture must include a below-threshold issue",
  );
  assert.equal(belowThreshold.ruleFamilyAgreement.transitionIndex, null);
  assert.equal(belowThreshold.ruleFamilyAgreement.active, 0);
  assert.equal(
    belowThreshold.ruleFamilyAgreement.summary,
    "No transition crossed the configured blocking threshold.",
  );
  assert.equal(belowThreshold.recovery.status, "not-required");

  const explicitNoRecovery = runReliabilityPipeline(
    [
      { id: "source", label: "Source", text: "Budget is $5." },
      { id: "agent", label: "Agent", text: "Budget is $50." },
    ],
    "",
    { recoveryTransitionIndex: null },
  );
  assert.equal(explicitNoRecovery.ruleFamilyAgreement.transitionIndex, null);
  assert.equal(explicitNoRecovery.ruleFamilyAgreement.active, 0);
  assert.equal(
    explicitNoRecovery.ruleFamilyAgreement.summary,
    "No recovery transition was selected for this run.",
  );
});

test("toolExecutionStore persists reservation when sideEffect is elevated or approval-gated, and skips unapproved read-only tools", async () => {
  const saved = new Map<string, unknown>();
  let saveCalls = 0;
  const store = {
    load: async (id: string) => structuredClone((saved.get(id) ?? null) as never),
    save: async (snapshot: { sessionId: string }) => {
      saveCalls += 1;
      saved.set(snapshot.sessionId, structuredClone(snapshot));
    },
  };
  const approvalVerifier = (check: { approval: { token: string } }) =>
    check.approval.token === "TOK-ELEVATED" ||
    check.approval.token === "TOK-APPROVAL-ONLY";

  const session = new LineageGuardSession({
    toolPolicy: {
      allowedTools: ["emit_metric"],
      sideEffectTools: ["send_*", "emit_metric"],
      approvalRequiredTools: ["read_secret"],
    },
    approvalVerifier,
    toolExecutionStore: store,
  }).recordSource("src", "Draft email for customer.");

  // Plain read-only tool with no policy match skips reservation persistence.
  await session.executeTool(
    {
      toolName: "read_public",
      action: "read",
      input: { id: 1 },
      sideEffect: false,
    },
    () => "public",
  );
  assert.equal(saveCalls, 0);

  // Explicitly allowed tool elevated by sideEffectTools (no approval needed)
  // still persists its pending idempotency record before executing.
  await session.executeTool(
    {
      toolName: "emit_metric",
      action: "emit",
      input: { name: "hits" },
      sideEffect: false,
      idempotencyKey: "metric:1",
    },
    () => {
      assert.equal(saveCalls, 1, "pending record must be persisted before execution");
      const snap = saved.get(session.sessionId) as {
        toolExecutions: Array<{ idempotencyKey: string; status: string }>;
      };
      assert.ok(
        snap.toolExecutions.some(
          (entry) => entry.idempotencyKey === "metric:1" && entry.status === "pending",
        ),
        "saved snapshot must contain pending metric:1 before execution",
      );
      return "recorded";
    },
  );
  assert.equal(saveCalls, 1);

  // Approval-only tool persists consumed approval before execution.
  await session.executeTool(
    {
      toolName: "read_secret",
      action: "read",
      input: { id: 2 },
      sideEffect: false,
      approval: { token: "TOK-APPROVAL-ONLY", approvedBy: "reviewer" },
      idempotencyKey: "secret:1",
    },
    () => {
      assert.equal(saveCalls, 2, "approval-only tool must persist before execution");
      const snap = saved.get(session.sessionId) as {
        consumedApprovalTokenFingerprints: string[];
        toolExecutions: Array<{ idempotencyKey: string; status: string }>;
      };
      assert.equal(snap.consumedApprovalTokenFingerprints.length, 1);
      assert.ok(
        snap.toolExecutions.some(
          (entry) => entry.idempotencyKey === "secret:1" && entry.status === "pending",
        ),
        "saved snapshot must contain pending secret:1 before execution",
      );
      return "secret";
    },
  );
  assert.equal(saveCalls, 2);

  // Policy-elevated sideEffectTools persists reservation before execution.
  let crash = true;
  await assert.rejects(
    session.executeTool(
      {
        toolName: "send_mail",
        action: "send",
        input: { to: "a@example.com" },
        sideEffect: false,
        approval: { token: "TOK-ELEVATED", approvedBy: "reviewer" },
        idempotencyKey: "elevated:1",
      },
      () => {
        if (crash) throw new Error("simulated crash after side effect");
        return "sent";
      },
    ),
    /simulated crash after side effect/,
  );
  assert.equal(saveCalls, 3);

  crash = false;
  const resumed = await LineageGuardSession.resume(store, session.sessionId, {
    approvalVerifier,
    toolExecutionStore: store,
  });
  await assert.rejects(
    resumed.executeTool(
      {
        toolName: "read_secret",
        action: "read",
        input: { id: 2 },
        sideEffect: false,
        approval: { token: "TOK-APPROVAL-ONLY", approvedBy: "reviewer" },
        idempotencyKey: "secret:2",
      },
      () => "secret-again",
    ),
    /already been consumed/i,
  );
  await assert.rejects(
    resumed.executeTool(
      {
        toolName: "send_mail",
        action: "send",
        input: { to: "a@example.com" },
        sideEffect: false,
        approval: { token: "TOK-ELEVATED", approvedBy: "reviewer" },
        idempotencyKey: "elevated:1",
      },
      () => "sent-again",
    ),
    /already recorded/i,
  );
  await assert.rejects(
    resumed.executeTool(
      {
        toolName: "send_mail",
        action: "send",
        input: { to: "a@example.com" },
        sideEffect: false,
        approval: { token: "TOK-ELEVATED", approvedBy: "reviewer" },
        idempotencyKey: "elevated:2",
      },
      () => "sent-again",
    ),
    /already been consumed/i,
  );
});

test("concurrent reservation saves and checkpoints are serialized so an older slow save never overwrites a newer tool's consumed token", async () => {
  const saved = new Map<string, unknown>();
  let activeSaves = 0;
  let maxConcurrentSaves = 0;
  let releaseFirstSave!: () => void;
  let notifyFirstSave!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    notifyFirstSave = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    releaseFirstSave = resolve;
  });

  let saveCount = 0;
  const store = {
    load: async (id: string) => structuredClone((saved.get(id) ?? null) as never),
    save: async (snapshot: { sessionId: string }) => {
      saveCount += 1;
      const myCall = saveCount;
      activeSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
      try {
        if (myCall === 1) {
          notifyFirstSave();
          await firstGate;
        }
        saved.set(snapshot.sessionId, structuredClone(snapshot));
      } finally {
        activeSaves -= 1;
      }
    },
  };

  let verifiedB = false;
  const approvalVerifier = (check: { approval: { token: string } }) => {
    if (check.approval.token === "TOK-B") verifiedB = true;
    return check.approval.token === "TOK-A" || check.approval.token === "TOK-B";
  };

  const session = new LineageGuardSession({
    toolPolicy: { sideEffectTools: ["send_a"] },
    approvalVerifier,
    toolExecutionStore: store,
  }).recordSource("src", "Coordinate two side-effecting tool calls.");

  const callA = session.executeTool(
    {
      toolName: "send_a",
      action: "send",
      input: { to: "a@example.com" },
      sideEffect: false,
      approval: { token: "TOK-A", approvedBy: "reviewer" },
      idempotencyKey: "conc:a",
    },
    () => "A-done",
  );
  await Promise.race([
    firstEntered,
    callA.then(() => {
      throw new Error("send_a completed without saving reservation");
    }),
  ]);

  let bExecuted = false;
  const callB = session.executeTool(
    {
      toolName: "send_b",
      action: "send",
      input: { to: "b@example.com" },
      sideEffect: true,
      approval: { token: "TOK-B", approvedBy: "reviewer" },
      idempotencyKey: "conc:b",
    },
    () => {
      bExecuted = true;
      return "B-done";
    },
  );

  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(verifiedB, true, "callB must have completed authorization");
  assert.equal(saveCount, 1, "callB's save must wait for callA's save");
  assert.equal(bExecuted, false, "callB must not execute before callA's save completes");

  releaseFirstSave();
  assert.deepEqual(await Promise.all([callA, callB]), ["A-done", "B-done"]);
  assert.equal(saveCount, 2);
  assert.equal(maxConcurrentSaves, 1, "reservation saves must be serialized");

  const resumed = await LineageGuardSession.resume(store, session.sessionId, {
    approvalVerifier,
    toolExecutionStore: store,
  });
  await assert.rejects(
    resumed.executeTool(
      {
        toolName: "send_b",
        action: "send",
        input: { to: "b@example.com" },
        sideEffect: true,
        approval: { token: "TOK-B", approvedBy: "reviewer" },
        idempotencyKey: "conc:b",
      },
      () => "B-replayed",
    ),
    /already recorded/i,
  );
  await assert.rejects(
    resumed.executeTool(
      {
        toolName: "send_b",
        action: "send",
        input: { to: "b@example.com" },
        sideEffect: true,
        approval: { token: "TOK-B", approvedBy: "reviewer" },
        idempotencyKey: "conc:b2",
      },
      () => "B-replayed-token",
    ),
    /already been consumed/i,
  );

  // Also verify a delayed checkpoint() cannot overwrite a subsequent tool's
  // reservation save on the same store.
  let releaseCkpt!: () => void;
  let notifyCkpt!: () => void;
  const ckptEntered = new Promise<void>((resolve) => {
    notifyCkpt = resolve;
  });
  const ckptGate = new Promise<void>((resolve) => {
    releaseCkpt = resolve;
  });
  const ckptSaved = new Map<string, unknown>();
  let ckptSaves = 0;
  let ckptMaxConcurrent = 0;
  let ckptActive = 0;
  const ckptStore = {
    load: async (id: string) => structuredClone((ckptSaved.get(id) ?? null) as never),
    save: async (snapshot: { sessionId: string }) => {
      ckptSaves += 1;
      const callNum = ckptSaves;
      ckptActive += 1;
      ckptMaxConcurrent = Math.max(ckptMaxConcurrent, ckptActive);
      try {
        if (callNum === 1) {
          notifyCkpt();
          await ckptGate;
        }
        ckptSaved.set(snapshot.sessionId, structuredClone(snapshot));
      } finally {
        ckptActive -= 1;
      }
    },
  };
  const ckptVerifier = (check: { approval: { token: string } }) =>
    check.approval.token === "TOK-CKPT";
  const ckptSession = new LineageGuardSession({
    approvalVerifier: ckptVerifier,
    toolExecutionStore: ckptStore,
  }).recordSource("src", "Verify checkpoint ordering.");

  const ckptPromise = ckptSession.checkpoint(ckptStore);
  await ckptEntered;

  let toolAfterCkptRan = false;
  const toolAfterCkpt = ckptSession.executeTool(
    {
      toolName: "send_after_ckpt",
      action: "send",
      input: { to: "c@example.com" },
      sideEffect: true,
      approval: { token: "TOK-CKPT", approvedBy: "reviewer" },
      idempotencyKey: "ckpt:1",
    },
    () => {
      toolAfterCkptRan = true;
      return "done";
    },
  );
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(ckptSaves, 1, "tool reservation must wait for in-flight checkpoint");
  assert.equal(toolAfterCkptRan, false);

  releaseCkpt();
  await Promise.all([ckptPromise, toolAfterCkpt]);
  assert.equal(ckptSaves, 2);
  assert.equal(ckptMaxConcurrent, 1);

  const resumedAfterCkpt = await LineageGuardSession.resume(
    ckptStore,
    ckptSession.sessionId,
    { approvalVerifier: ckptVerifier, toolExecutionStore: ckptStore },
  );
  await assert.rejects(
    resumedAfterCkpt.executeTool(
      {
        toolName: "send_after_ckpt",
        action: "send",
        input: { to: "c@example.com" },
        sideEffect: true,
        approval: { token: "TOK-CKPT", approvedBy: "reviewer" },
        idempotencyKey: "ckpt:2",
      },
      () => "replayed",
    ),
    /already been consumed/i,
  );
});

test("failed reservation save rolls back pending idempotency key before next queued tool snapshots", async () => {
  let releaseFirstSave!: () => void;
  let notifyFirstSave!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    notifyFirstSave = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    releaseFirstSave = resolve;
  });

  const saved = new Map<string, unknown>();
  let saveCalls = 0;
  const store = {
    load: async (id: string) => structuredClone((saved.get(id) ?? null) as never),
    save: async (snapshot: { sessionId: string }) => {
      saveCalls += 1;
      if (saveCalls === 1) {
        notifyFirstSave();
        await firstGate;
        throw new Error("simulated transient store failure");
      }
      saved.set(snapshot.sessionId, structuredClone(snapshot));
    },
  };

  const session = new LineageGuardSession({
    toolPolicy: {
      allowedTools: ["emit_a", "emit_b"],
      sideEffectTools: ["emit_*"],
    },
    toolExecutionStore: store,
  }).recordSource("src", "Verify failed-save rollback ordering.");

  let aExecuted = false;
  const callA = session.executeTool(
    {
      toolName: "emit_a",
      action: "emit",
      input: { id: "a" },
      sideEffect: false,
      idempotencyKey: "fail:a",
    },
    () => {
      aExecuted = true;
      return "A";
    },
  );
  await firstEntered;

  const callB = session.executeTool(
    {
      toolName: "emit_b",
      action: "emit",
      input: { id: "b" },
      sideEffect: false,
      idempotencyKey: "ok:b",
    },
    () => "B",
  );
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  releaseFirstSave();
  await assert.rejects(callA, /simulated transient store failure/);
  assert.equal(await callB, "B");
  assert.equal(aExecuted, false);

  const savedSnap = saved.get(session.sessionId) as {
    toolExecutions: Array<{ idempotencyKey: string }>;
  };
  assert.ok(
    savedSnap.toolExecutions.some((entry) => entry.idempotencyKey === "ok:b"),
    "queued tool B must be persisted",
  );
  assert.ok(
    !savedSnap.toolExecutions.some((entry) => entry.idempotencyKey === "fail:a"),
    "failed tool A pending key must be rolled back before tool B snapshots",
  );

  // Resuming from B's saved snapshot must allow A to retry cleanly.
  const resumed = await LineageGuardSession.resume(store, session.sessionId, {
    toolExecutionStore: store,
  });
  const retried = await resumed.executeTool(
    {
      toolName: "emit_a",
      action: "emit",
      input: { id: "a" },
      sideEffect: false,
      idempotencyKey: "fail:a",
    },
    () => "A-retried",
  );
  assert.equal(retried, "A-retried");
});

test("auth-failure keys isolate pipe delimiters and cap caller length symmetrically", () => {
  const original = process.env.LINEAGEGUARD_API_KEYS_JSON;
  process.env.LINEAGEGUARD_API_KEYS_JSON = JSON.stringify({
    "b|c": "strong-secret",
    "real-tenant": "strong-secret",
  });
  try {
    resetEvaluationRateLimits();
    for (let i = 0; i < 10; i += 1) {
      const r = authorizeEvaluationRequest(
        new Request("https://public.example/api/evaluate", {
          headers: {
            "cf-connecting-ip": "a|b",
            "x-lineageguard-tenant": "c",
            authorization: `Bearer wrong-${i}`,
          },
        }),
        1_000_000,
      );
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.status, 401);
    }
    const distinctPair = authorizeEvaluationRequest(
      new Request("https://public.example/api/evaluate", {
        headers: {
          "cf-connecting-ip": "a",
          "x-lineageguard-tenant": "b|c",
          authorization: "Bearer strong-secret",
        },
      }),
      1_000_000,
    );
    assert.equal(distinctPair.ok, true);

    // Caller length is capped to 200 chars symmetrically with tenant length.
    resetEvaluationRateLimits();
    const prefix = "x".repeat(200);
    for (let i = 0; i < 10; i += 1) {
      const r = authorizeEvaluationRequest(
        new Request("https://public.example/api/evaluate", {
          headers: {
            "cf-connecting-ip": `${prefix}-tail-${i}`,
            "x-lineageguard-tenant": "real-tenant",
            authorization: `Bearer wrong-${i}`,
          },
        }),
        1_000_000,
      );
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.status, 401);
    }
    const locked = authorizeEvaluationRequest(
      new Request("https://public.example/api/evaluate", {
        headers: {
          "cf-connecting-ip": `${prefix}-tail-999`,
          "x-lineageguard-tenant": "real-tenant",
          authorization: "Bearer strong-secret",
        },
      }),
      1_000_000,
    );
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.status, 429);
  } finally {
    resetEvaluationRateLimits();
    if (original === undefined) delete process.env.LINEAGEGUARD_API_KEYS_JSON;
    else process.env.LINEAGEGUARD_API_KEYS_JSON = original;
  }
});
