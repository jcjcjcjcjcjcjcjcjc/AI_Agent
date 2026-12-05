import test, { after, before, beforeEach, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { POST } from "../app/api/[...path]/route";
import { AppError } from "../lib/errors";
import { calendarFile } from "../lib/calendar";
import { buildPlan, getNotices, validateForPlanning, visibleState } from "../lib/planner";
import {
  countAiAction, endSession, getState, resolveSession, saveQuiz, startSession, submitQuiz, updateState,
  type PrivateQuiz,
} from "../lib/store";
import { EMPTY_STATE } from "../lib/types";
import { emailSchema } from "../lib/validation";
import { NOW, NOW_MS, syntheticSparseState } from "./synthetic-fixtures";

// Node isolates test files in separate processes; set the database directory before opening it.
const originalDataDir = process.env.AI_AGENT_DATA_DIR;
const globals = globalThis as unknown as { bearPlanDb?: DatabaseSync };
let temporaryDirectory: string;
let sequence = 0;

before(() => {
  assert.equal(globals.bearPlanDb, undefined, "no database should have been opened during imports");
  temporaryDirectory = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".synthetic-store-"));
  process.env.AI_AGENT_DATA_DIR = temporaryDirectory;
});

beforeEach((context) => {
  const t = context as TestContext;
  t.mock.timers.enable({ apis: ["Date"], now: NOW_MS });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Synthetic tests forbid network/API calls"); });
});

after(() => {
  globals.bearPlanDb?.close();
  delete globals.bearPlanDb;
  if (originalDataDir === undefined) delete process.env.AI_AGENT_DATA_DIR;
  else process.env.AI_AGENT_DATA_DIR = originalDataDir;
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
});

const isError = (status: number, pattern: RegExp) => (error: unknown) =>
  error instanceof AppError && error.status === status && pattern.test(error.message);
const newProfile = () => startSession(emailSchema.parse(`synthetic.fixture.${++sequence}@berkeley.edu`));

function plannedProfile() {
  const profile = newProfile();
  const state = updateState(profile.profileId, () => buildPlan(syntheticSparseState(), NOW));
  const task = state.plan!.tasks.find((t) => t.topicId === "synthetic-flexible")!;
  return { ...profile, state, task };
}

function syntheticQuiz(taskId: string): PrivateQuiz {
  return {
    id: `synthetic-quiz-${++sequence}`, taskId, sources: [],
    questions: [0, 1, 2].map((i) => ({
      id: `synthetic-question-${i}`, prompt: `Invented synthetic test question ${i}`,
      options: [0, 1, 2, 3].map((n) => `Synthetic option ${n}`),
    })),
    answers: [1, 2, 0].map((correctIndex) => ({ correctIndex, explanation: "Synthetic grading explanation; no factual course claim." })),
  };
}

async function postLocal(route: string, data: unknown, token?: string) {
  // Invoke the backend handler directly, not HTTP/fetch and not any AI endpoint.
  const request = new NextRequest(`http://localhost/api/${route}`, {
    method: "POST", headers: {
      "Content-Type": "application/json",
      ...(token ? { Cookie: `bearplan_session=${token}` } : {}),
    }, body: JSON.stringify(data),
  });
  const response = await POST(request, { params: Promise.resolve({ path: route.split("/") }) });
  return { response, body: await response.json() };
}

test("normalized synthetic email selects the same persistent profile with distinct sessions", () => {
  const first = startSession(emailSchema.parse("  SYNTHETIC.Normalized@BERKELEY.EDU  "));
  const second = startSession(emailSchema.parse("synthetic.normalized@berkeley.edu"));
  assert.equal(first.profileId, second.profileId);
  assert.notEqual(first.token, second.token);
  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.deepEqual({ ...resolveSession(first.token) }, { id: first.profileId, email: "synthetic.normalized@berkeley.edu" });
  assert.deepEqual(resolveSession(second.token), resolveSession(first.token));
  assert.deepEqual(getState(first.profileId), EMPTY_STATE);
  const tokens = globals.bearPlanDb!.prepare("SELECT token FROM sessions WHERE profile_id = ?").all(first.profileId);
  assert.ok(tokens.every((row) => row.token !== first.token && row.token !== second.token), "only token digests may be persisted");
});

test("backend session boundary normalizes valid email and rejects non-Berkeley input", async () => {
  const valid = await postLocal("session", { email: "  SYNTHETIC.Route@BERKELEY.EDU  " });
  assert.equal(valid.response.status, 200);
  assert.equal(valid.body.profile.email, "synthetic.route@berkeley.edu");
  assert.match(valid.response.headers.get("set-cookie")!, /bearplan_session=/);
  assert.match(valid.response.headers.get("set-cookie")!, /HttpOnly/i);
  const invalid = await postLocal("session", { email: "synthetic@berkeley.edu.example.test" });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.response.headers.get("set-cookie"), null);
});

test("synthetic profiles, version increments and returned state objects remain isolated", () => {
  const a = newProfile();
  const b = newProfile();
  assert.notEqual(a.profileId, b.profileId);
  const originalB = getState(b.profileId);
  const next = updateState(a.profileId, (state) => ({ ...state, hoursPerDay: 7.5 }));
  assert.equal(next.version, 1);
  assert.equal(getState(a.profileId).hoursPerDay, 7.5);
  assert.deepEqual(getState(b.profileId), originalB);
  const detached = getState(a.profileId);
  detached.hoursPerDay = 0.5;
  assert.equal(getState(a.profileId).hoursPerDay, 7.5);
  assert.equal(updateState(a.profileId, (state) => ({ ...state, hoursPerDay: 2 })).version, 2);
  assert.deepEqual(EMPTY_STATE, { courses: [], hoursPerDay: 4, confidenceOrder: [], plan: null, version: 0 });
  assert.throws(() => getState("synthetic-missing-profile"), isError(401, /select your local profile/i));
});

test("legacy JSON location properties are unused and saved progress survives without migration", () => {
  for (const examLocation of ["Synthetic unused legacy room", null]) {
    const profile = plannedProfile();
    const saved = updateState(profile.profileId, (state) => {
      Object.assign(state.courses[0], { examLocation });
      Object.assign(state.plan!.tasks[0], { status: "completed", quizPassed: true, completedAt: NOW.toISOString() });
      state.plan!.tasks[1].deferrals = 3;
      return state;
    });
    const loaded = getState(profile.profileId);
    assert.deepEqual(loaded, saved);
    assert.deepEqual(visibleState(loaded, NOW), saved);
    assert.doesNotThrow(() => validateForPlanning(loaded, NOW));
    for (const now of [new Date("2026-12-30T17:00:00-08:00"), new Date("2026-12-31T16:00:00-08:00")]) {
      const notices = getNotices(loaded, now).filter((notice) => notice.kind === "exam");
      assert.equal(notices.length, 1);
      assert.match(notices[0].message, /2026-12-31 at 17:00 Pacific/);
      assert.doesNotMatch(JSON.stringify(notices), /legacy room|location|head (?:to|out)/i);
    }
    const ics = calendarFile(loaded, NOW).replace(/\r\n[ \t]/g, "");
    assert.doesNotMatch(ics, /(?:^|\r\n)LOCATION[;:]|Synthetic unused legacy room/);
    assert.deepEqual(getState(profile.profileId), saved, "reading and exporting must not rewrite the profile");
    const rebalanced = updateState(profile.profileId, (state) => buildPlan(state, NOW));
    assert.equal(rebalanced.plan!.id, saved.plan!.id);
    for (const task of saved.plan!.tasks.slice(0, 2)) {
      assert.deepEqual(rebalanced.plan!.tasks.find((entry) => entry.id === task.id), task);
    }
    assert.deepEqual(rebalanced.courses, saved.courses);
    assert.equal(rebalanced.version, saved.version + 1);
    assert.deepEqual(getState(profile.profileId), rebalanced);
  }
});

test("sessions expire at exactly 14 days, with missing/invalid tokens rejected", (t) => {
  const profile = newProfile();
  assert.equal(resolveSession(), null);
  assert.equal(resolveSession(""), null);
  assert.equal(resolveSession("synthetic-invalid-token"), null);
  t.mock.timers.setTime(NOW_MS + 14 * 86_400_000 - 1);
  assert.equal(resolveSession(profile.token)?.id, profile.profileId);
  t.mock.timers.setTime(NOW_MS + 14 * 86_400_000);
  assert.equal(resolveSession(profile.token), null);
  t.mock.timers.setTime(NOW_MS + 14 * 86_400_000 + 1);
  assert.equal(resolveSession(profile.token), null);
  assert.deepEqual(getState(profile.profileId), EMPTY_STATE, "expiry must not erase saved progress");
});

test("logout revokes only that session, retaining other sessions and saved progress", () => {
  const profile = newProfile();
  const email = resolveSession(profile.token)!.email;
  const other = startSession(email);
  updateState(profile.profileId, (state) => ({ ...state, hoursPerDay: 6 }));
  endSession(profile.token);
  assert.equal(resolveSession(profile.token), null);
  assert.equal(resolveSession(other.token)?.id, profile.profileId);
  assert.equal(getState(profile.profileId).hoursPerDay, 6);
  endSession(profile.token);
  endSession();
  assert.equal(startSession(email).profileId, profile.profileId);
});

test("updateState rolls back a mutating callback that throws and releases its transaction", () => {
  const profile = newProfile();
  const before = getState(profile.profileId);
  assert.throws(() => updateState(profile.profileId, (state) => {
    state.hoursPerDay = 8;
    state.confidenceOrder.push("synthetic-uncommitted");
    throw new Error("Synthetic rollback sentinel");
  }), /Synthetic rollback sentinel/);
  assert.deepEqual(getState(profile.profileId), before);
  const next = updateState(profile.profileId, (state) => ({ ...state, hoursPerDay: 2 }));
  assert.equal(next.version, 1);
  assert.equal(next.hoursPerDay, 2);
});

test("updateState serialization failure is rolled back without persisting partial state", () => {
  const profile = newProfile();
  const before = getState(profile.profileId);
  assert.throws(() => updateState(profile.profileId, (state) => {
    Object.assign(state, { syntheticCycle: state });
    return state;
  }), /circular/i);
  assert.deepEqual(getState(profile.profileId), before);
  assert.equal(updateState(profile.profileId, (state) => state).version, 1);
});

test("stale synthetic quizzes cannot be saved after the plan version changes", () => {
  const profile = plannedProfile();
  const quiz = syntheticQuiz(profile.task.id);
  updateState(profile.profileId, (state) => ({ ...state, hoursPerDay: 4 }));
  assert.throws(() => saveQuiz(profile.profileId, quiz, profile.state.version), isError(409, /plan changed/i));
  assert.throws(() => submitQuiz(profile.profileId, quiz.id, () => { throw new Error("must never grade"); }), isError(404, /Quiz not found/i));
});

test("cross-profile quiz submission is denied without invoking grading or consuming the quiz", () => {
  const owner = plannedProfile();
  const intruder = newProfile();
  const quiz = syntheticQuiz(owner.task.id);
  saveQuiz(owner.profileId, quiz, owner.state.version);
  const beforeOwner = getState(owner.profileId);
  const beforeIntruder = getState(intruder.profileId);
  let graded = 0;
  assert.throws(() => submitQuiz(intruder.profileId, quiz.id, (privateQuiz, state) => {
    graded++;
    return { state, result: privateQuiz.id };
  }), isError(404, /for this profile/i));
  assert.equal(graded, 0);
  assert.deepEqual(getState(owner.profileId), beforeOwner);
  assert.deepEqual(getState(intruder.profileId), beforeIntruder);
  const accepted = submitQuiz(owner.profileId, quiz.id, (privateQuiz, state) => {
    assert.deepEqual(privateQuiz, quiz);
    return { state, result: "synthetic-grade-accepted" };
  });
  assert.equal(accepted.result, "synthetic-grade-accepted");
  assert.equal(accepted.state.version, beforeOwner.version + 1);
  assert.throws(() => submitQuiz(owner.profileId, quiz.id, () => { throw new Error("must never grade a replay"); }), isError(409, /already been submitted/i));
});

test("failed grading rolls back state and leaves the synthetic quiz available for retry", () => {
  const profile = plannedProfile();
  const quiz = syntheticQuiz(profile.task.id);
  saveQuiz(profile.profileId, quiz, profile.state.version);
  const before = getState(profile.profileId);
  assert.throws(() => submitQuiz(profile.profileId, quiz.id, (_quiz, state) => {
    state.hoursPerDay = 8;
    state.plan!.tasks[0].status = "completed";
    throw new Error("Synthetic grading failure");
  }), /Synthetic grading failure/);
  assert.deepEqual(getState(profile.profileId), before);
  assert.equal(submitQuiz(profile.profileId, quiz.id, (_quiz, state) => ({ state, result: true })).result, true);
  assert.equal(getState(profile.profileId).version, before.version + 1);
});

test("quiz transaction rolls back a written profile if marking submitted fails", () => {
  const profile = plannedProfile();
  const quiz = syntheticQuiz(profile.task.id);
  saveQuiz(profile.profileId, quiz, profile.state.version);
  const before = getState(profile.profileId);
  const database = globals.bearPlanDb!;
  // A test-only temporary trigger exercises failure AFTER the profile UPDATE.
  database.exec("CREATE TEMP TRIGGER synthetic_abort_quiz BEFORE UPDATE OF submitted ON quizzes BEGIN SELECT RAISE(ABORT, 'Synthetic post-write failure'); END;");
  try {
    assert.throws(() => submitQuiz(profile.profileId, quiz.id, (_quiz, state) => ({
      state: { ...state, hoursPerDay: 8 }, result: "synthetic-never-committed",
    })), /Synthetic post-write failure/);
    assert.deepEqual(getState(profile.profileId), before);
  } finally {
    database.exec("DROP TRIGGER synthetic_abort_quiz");
  }
  const retry = submitQuiz(profile.profileId, quiz.id, (_quiz, state) => ({ state, result: "synthetic-retry" }));
  assert.equal(retry.result, "synthetic-retry");
  assert.equal(retry.state.version, before.version + 1);
});

for (const [answers, score] of [
  [[0, 0, 3], 0], [[1, 0, 3], 1], [[1, 2, 3], 2], [[1, 2, 0], 3],
] as const) {
  test(`real backend grading scores synthetic answers ${score}/3 with correct pass/revision behavior`, async () => {
    const profile = plannedProfile();
    const quiz = syntheticQuiz(profile.task.id);
    saveQuiz(profile.profileId, quiz, profile.state.version);
    const passed = score >= 2;
    const response = await postLocal("quiz/submit", { quizId: quiz.id, answers }, profile.token);
    assert.equal(response.response.status, 200);
    assert.equal(response.body.score, score);
    assert.equal(response.body.total, 3);
    assert.equal(response.body.passed, passed);
    assert.equal(response.body.feedback.length, 3);
    for (let i = 0; i < 3; i++) {
      assert.equal(response.body.feedback[i].questionId, quiz.questions[i].id);
      assert.equal(response.body.feedback[i].correct, answers[i] === quiz.answers[i].correctIndex);
      assert.equal(response.body.feedback[i].correctIndex, quiz.answers[i].correctIndex);
      assert.equal(response.body.feedback[i].explanation, quiz.answers[i].explanation);
    }
    const saved = getState(profile.profileId);
    const completed = saved.plan!.tasks.find((t) => t.id === profile.task.id)!;
    assert.equal(completed.status, "completed");
    assert.equal(completed.quizPassed, passed);
    assert.equal(completed.completedAt, NOW.toISOString());
    assert.equal(saved.plan!.tasks.filter((t) => t.kind === "revision").length, passed ? 0 : 1);
    assert.equal(saved.version, profile.state.version + 1);
    assert.deepEqual(response.body.state, saved);
    const replay = await postLocal("quiz/submit", { quizId: quiz.id, answers }, profile.token);
    assert.equal(replay.response.status, 409);
    assert.deepEqual(getState(profile.profileId), saved, "replay must not duplicate revisions or advance progress");
  });
}

test("backend rejects missing, cross-profile and malformed quiz submissions without losing the valid attempt", async () => {
  const owner = plannedProfile();
  const other = newProfile();
  const quiz = syntheticQuiz(owner.task.id);
  saveQuiz(owner.profileId, quiz, owner.state.version);
  const payload = { quizId: quiz.id, answers: [1, 2, 0] };
  assert.equal((await postLocal("quiz/submit", payload)).response.status, 401);
  assert.equal((await postLocal("quiz/submit", payload, other.token)).response.status, 404);
  for (const answers of [[1, 2], [1, 2, 0, 0], [-1, 2, 0], [4, 2, 0], [1.5, 2, 0], ["1", 2, 0]]) {
    assert.equal((await postLocal("quiz/submit", { quizId: quiz.id, answers }, owner.token)).response.status, 400);
    assert.deepEqual(getState(owner.profileId), owner.state);
  }
  assert.equal((await postLocal("quiz/submit", payload, owner.token)).response.status, 200);
});

test("a second saved quiz cannot complete the same task twice", async () => {
  const profile = plannedProfile();
  const first = syntheticQuiz(profile.task.id);
  const second = syntheticQuiz(profile.task.id);
  saveQuiz(profile.profileId, first, profile.state.version);
  saveQuiz(profile.profileId, second, profile.state.version);
  assert.equal((await postLocal("quiz/submit", { quizId: first.id, answers: [1, 2, 0] }, profile.token)).response.status, 200);
  const saved = getState(profile.profileId);
  const rejected = await postLocal("quiz/submit", { quizId: second.id, answers: [1, 2, 0] }, profile.token);
  assert.equal(rejected.response.status, 409);
  assert.match(rejected.body.error, /already been checked off/i);
  assert.deepEqual(getState(profile.profileId), saved);
});

test("AI action accounting is per-profile and per-day without making any AI calls", (t) => {
  const first = newProfile();
  const second = newProfile();
  for (let i = 0; i < 60; i++) countAiAction(first.profileId);
  assert.throws(() => countAiAction(first.profileId), isError(429, /60 AI actions/i));
  assert.doesNotThrow(() => countAiAction(second.profileId));
  t.mock.timers.setTime(NOW_MS + 86_400_000);
  assert.doesNotThrow(() => countAiAction(first.profileId));
});
