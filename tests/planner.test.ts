import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../lib/errors";
import {
  buildPlan, completeWithQuiz, deferTask, getNotices, rebalancePlan,
  validateForPlanning, visibleState,
} from "../lib/planner";
import type { StudentState } from "../lib/types";
import { NOW, syntheticCourse, syntheticPlan, syntheticSparseState, syntheticState, syntheticTask, syntheticTopic } from "./synthetic-fixtures";

// Independent PST oracle: all fixture exam dates are in December 2026.
const instant = (local: string) => Date.parse(`${local}:00-08:00`);
const minutesAt = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const findTask = (state: StudentState, id: string) => state.plan!.tasks.find((t) => t.id === id)!;
const isError = (status: number, text: RegExp) => (error: unknown) =>
  error instanceof AppError && error.status === status && text.test(error.message);

function assertScheduleSafety(state: StudentState): void {
  assert.ok(state.plan);
  const dated = state.plan.tasks.filter((t) => t.date !== null);
  for (const task of dated) {
    const course = state.courses.find((c) => c.id === task.courseId)!;
    const finish = instant(`${task.date}T${task.startTime}`) + task.minutes * 60_000;
    assert.ok(task.date! >= state.plan.startsOn, `${task.title} starts before the plan`);
    assert.ok(finish < instant(course.examAt), `${task.title} finishes after its own exam`);
    for (const exam of state.courses.filter((c) => c.examStatus === "scheduled" && c.examAt.startsWith(task.date!))) {
      assert.ok(finish <= instant(exam.examAt) - 3_600_000, `${task.title} violates the one-hour exam-day cutoff`);
    }
  }
  for (const day of new Set(dated.map((t) => t.date))) {
    const tasks = dated.filter((t) => t.date === day).sort((a, b) => a.startTime.localeCompare(b.startTime));
    assert.ok(tasks.reduce((sum, t) => sum + t.minutes, 0) <= state.hoursPerDay * 60, `${day} exceeds capacity`);
    for (let i = 1; i < tasks.length; i++) {
      assert.ok(minutesAt(tasks[i - 1].startTime) + tasks[i - 1].minutes <= minutesAt(tasks[i].startTime), `${day} contains overlapping tasks`);
    }
  }
}

function threeDeferrals(): { state: StudentState; id: string } {
  let state = buildPlan(syntheticSparseState(), NOW);
  const id = state.plan!.tasks.find((t) => t.topicId === "synthetic-flexible")!.id;
  for (let count = 1; count <= 3; count++) {
    const previous = structuredClone(state);
    const before = findTask(state, id);
    state = deferTask(state, id, NOW);
    const after = findTask(state, id);
    assert.equal(after.deferrals, count);
    assert.ok(after.date! > before.date!);
    assert.deepEqual(previous.plan!.tasks.filter((t) => t.id !== id), state.plan!.tasks.filter((t) => t.id !== id));
    assert.equal(before.deferrals, count - 1, "deferral must not mutate its input");
    assertScheduleSafety(state);
  }
  return { state, id };
}

test("synthetic schedule starts tomorrow in Pacific, even when UTC is already December 5", () => {
  for (const now of [NOW, new Date("2026-12-05T07:59:00Z")]) {
    const input = syntheticState();
    const before = structuredClone(input);
    const state = buildPlan(input, now);
    assert.equal(state.plan!.startsOn, "2026-12-05");
    assert.equal(state.plan!.createdAt, now.toISOString());
    assert.equal(state.plan!.endsOn, "2026-12-16");
    assert.equal(state.plan!.tasks.filter((t) => t.date).map((t) => t.date).sort()[0], "2026-12-05");
    assert.deepEqual(input, before, "building must not mutate input");
    assertScheduleSafety(state);
  }
});

test("all synthetic syllabus topics and final reviews survive planning with unique task IDs", () => {
  const courses = [syntheticCourse("synthetic-a"), syntheticCourse("synthetic-b", { examAt: "2026-12-18T14:00" })];
  const state = buildPlan(syntheticState(courses, 4), NOW);
  assert.equal(new Set(state.plan!.tasks.map((t) => t.id)).size, state.plan!.tasks.length);
  for (const course of courses) {
    for (const topic of course.topics) {
      const sessions = state.plan!.tasks.filter((t) => t.courseId === course.id && t.topicId === topic.id && t.kind === "learn");
      assert.ok(sessions.length > 0, `${topic.id} is missing`);
      assert.ok(sessions.every((t) => t.date && t.status === "pending" && t.minutes > 0));
      assert.ok(sessions.reduce((sum, t) => sum + t.minutes, 0) >= topic.minutes);
    }
    assert.equal(state.plan!.tasks.filter((t) => t.courseId === course.id && t.kind === "practice").length, 1);
  }
  assertScheduleSafety(state);
});

for (const hours of [0.5, 1, 2.5, 4, 9]) {
  test(`synthetic ${hours}-hour plan respects capacity, nonoverlap and ALL exam-day cutoffs`, () => {
    const state = buildPlan(syntheticState([
      syntheticCourse("synthetic-earlier", { examAt: "2026-12-06T11:00", topics: [syntheticTopic("synthetic-earlier-heavy", 600)] }),
      syntheticCourse("synthetic-later", { examAt: "2026-12-10T16:00", topics: [syntheticTopic("synthetic-later-heavy", 600)] }),
    ], hours), NOW);
    assert.ok(state.plan!.tasks.some((t) => t.date === "2026-12-06"), "exercise an actual exam-day slot");
    assertScheduleSafety(state);
  });
}

test("an early synthetic exam leaves its date unavailable for all study, including another course", () => {
  const state = buildPlan(syntheticState([
    syntheticCourse("synthetic-early", { examAt: "2026-12-06T09:00", topics: [syntheticTopic("synthetic-early-heavy", 300)] }),
    syntheticCourse("synthetic-late", { examAt: "2026-12-07T17:00", topics: [syntheticTopic("synthetic-late-heavy", 600)] }),
  ], 9), NOW);
  assert.equal(state.plan!.tasks.filter((t) => t.date === "2026-12-06").length, 0);
  assertScheduleSafety(state);
});

test("weakest confidence gets more time for equal synthetic syllabi, and swapping rank swaps allocation", () => {
  const a = syntheticCourse("synthetic-a");
  const b = syntheticCourse("synthetic-b");
  const input = syntheticState([a, b]);
  const learningMinutes = (state: StudentState, id: string) => state.plan!.tasks
    .filter((t) => t.courseId === id && t.kind === "learn").reduce((sum, t) => sum + t.minutes, 0);
  const first = buildPlan(input, NOW);
  assert.equal(learningMinutes(first, a.id), 180);
  assert.equal(learningMinutes(first, b.id), 120);
  assert.ok(learningMinutes(first, a.id) > learningMinutes(first, b.id));
  const swapped = buildPlan({ ...input, confidenceOrder: [b.id, a.id] }, NOW);
  assert.equal(learningMinutes(swapped, b.id), 180);
  assert.equal(learningMinutes(swapped, a.id), 120);
});

test("low-hours shortage is visible and no synthetic topic or estimated minute is dropped", () => {
  const course = syntheticCourse("synthetic-a", {
    examAt: "2026-12-06T10:00", topics: [syntheticTopic("synthetic-heavy-one", 600), syntheticTopic("synthetic-heavy-two", 600)],
  });
  const state = buildPlan(syntheticState([course], 0.5), NOW);
  const tasks = state.plan!.tasks;
  for (const topic of course.topics) {
    assert.equal(tasks.filter((t) => t.topicId === topic.id && t.kind === "learn").reduce((sum, t) => sum + t.minutes, 0), 750);
  }
  const missing = tasks.filter((t) => t.date === null);
  assert.ok(missing.length > 0);
  assert.ok(missing.every((t) => t.status === "overdue"));
  assert.match(state.plan!.warnings.join(" "), /unscheduled.*nothing has been silently omitted/i);
  assert.match(state.plan!.warnings[0], new RegExp(`${missing.length} sessions`));
  assert.equal(getNotices(state, NOW).filter((n) => n.kind === "task").length, missing.length);
  assertScheduleSafety(state);
});

test("three successful deferrals are allowed on a sparse horizon, but no fourth", () => {
  const { state, id } = threeDeferrals();
  const before = structuredClone(state);
  assert.throws(() => deferTask(state, id, NOW), isError(409, /three adjustments/i));
  assert.deepEqual(state, before);
});

test("failed deferral with no later space is atomic and does not consume an adjustment", () => {
  const state = syntheticPlan([syntheticTask()], [syntheticCourse("synthetic-a", { examAt: "2026-12-05T11:00" })]);
  const before = structuredClone(state);
  assert.throws(() => deferTask(state, "synthetic-task", NOW), isError(409, /no later space/i));
  assert.deepEqual(state, before);
});

test("rebalance and repeated build preserve exhausted deferrals and completed progress exactly", () => {
  const { state, id } = threeDeferrals();
  const other = state.plan!.tasks.find((t) => t.id !== id)!;
  Object.assign(other, { status: "completed", quizPassed: true, completedAt: NOW.toISOString() });
  const before = structuredClone(state);
  for (const next of [rebalancePlan(state, NOW), buildPlan(state, NOW)]) {
    assert.equal(next.plan!.id, state.plan!.id);
    assert.deepEqual(findTask(next, id), findTask(state, id));
    assert.deepEqual(findTask(next, other.id), other);
    assert.deepEqual(next.plan!.tasks.map((t) => t.id).sort(), state.plan!.tasks.map((t) => t.id).sort());
    assertScheduleSafety(next);
  }
  assert.deepEqual(state, before);
});

test("exhausted past tasks become visibly overdue without being moved or mutating stored state", () => {
  const task = syntheticTask({ date: "2026-12-03", deferrals: 3 });
  const state = syntheticPlan([task]);
  const rebalanced = rebalancePlan(state, NOW);
  assert.deepEqual(findTask(rebalanced, task.id), task);
  const view = visibleState(rebalanced, NOW);
  assert.equal(findTask(view, task.id).date, "2026-12-03");
  assert.equal(findTask(view, task.id).status, "overdue");
  assert.equal(findTask(rebalanced, task.id).status, "pending");
  assert.match(getNotices(view, NOW)[0].message, /All 3 adjustments have been used/);
});

for (const passed of [true, false]) {
  test(`synthetic ${passed ? "passed" : "failed"} understanding check retains completion and ${passed ? "adds no" : "adds a"} revision`, () => {
    const state = buildPlan(syntheticSparseState(), NOW);
    const task = state.plan!.tasks.find((t) => t.topicId === "synthetic-flexible")!;
    const before = structuredClone(state);
    const result = completeWithQuiz(state, task.id, passed, NOW);
    const completed = findTask(result.state, task.id);
    assert.equal(completed.status, "completed");
    assert.equal(completed.quizPassed, passed);
    assert.equal(completed.completedAt, NOW.toISOString());
    const revisions = result.state.plan!.tasks.filter((t) => t.kind === "revision");
    assert.equal(revisions.length, passed ? 0 : 1);
    if (!passed) {
      const revision = revisions[0];
      assert.notEqual(revision.id, task.id);
      assert.equal(revision.topicId, task.topicId);
      assert.equal(revision.courseId, task.courseId);
      assert.equal(revision.status, "pending");
      assert.equal(revision.deferrals, 0);
      assert.equal(revision.quizPassed, undefined);
      assert.equal(revision.completedAt, undefined);
      assert.ok(revision.minutes <= 30);
      assert.match(result.message, /revision session has been added/i);
    }
    assertScheduleSafety(result.state);
    assert.deepEqual(findTask(rebalancePlan(result.state, NOW), task.id), completed);
    assert.throws(() => completeWithQuiz(result.state, task.id, passed, NOW), isError(409, /already been checked off/i));
    assert.throws(() => deferTask(result.state, task.id, NOW), isError(400, /already complete/i));
    assert.deepEqual(state, before);
  });
}

test("failed check keeps revision visible when no space remains before the synthetic exam", () => {
  const state = syntheticPlan([syntheticTask()], [syntheticCourse("synthetic-a", { examAt: "2026-12-05T10:30" })], 0.5);
  const result = completeWithQuiz(state, "synthetic-task", false, NOW);
  const revision = result.state.plan!.tasks.find((t) => t.kind === "revision")!;
  assert.equal(revision.date, null);
  assert.equal(revision.status, "overdue");
  assert.equal(findTask(result.state, "synthetic-task").status, "completed");
  assert.match(result.message, /unscheduled priority list/i);
  assert.match(result.state.plan!.warnings[0], /1 sessions/);
});

test("early completion congratulates, rebalances flexible work and keeps completed/exhausted work", () => {
  const course = syntheticCourse("synthetic-a", { examAt: "2026-12-31T17:00" });
  const early = syntheticTask();
  const flexible = syntheticTask({ id: "synthetic-flexible-task", topicId: "synthetic-a-two", date: "2026-12-20" });
  const exhausted = syntheticTask({ id: "synthetic-fixed-task", topicId: "synthetic-fixed-topic", date: "2026-12-21", deferrals: 3 });
  const state = syntheticPlan([early, flexible, exhausted], [course]);
  const nextMorning = new Date("2026-12-05T09:05:00-08:00");
  const result = completeWithQuiz(state, early.id, true, nextMorning);
  assert.match(result.message, /Congratulations.*early/);
  assert.equal(findTask(result.state, early.id).status, "completed");
  assert.equal(findTask(result.state, early.id).completedAt, nextMorning.toISOString());
  assert.deepEqual(findTask(result.state, exhausted.id), exhausted);
  assert.equal(findTask(result.state, flexible.id).date, "2026-12-06");
  assertScheduleSafety(result.state);
});

test("completion at or after the day's scheduled finish congratulates without early rebalance", () => {
  const state = syntheticPlan([
    syntheticTask(), syntheticTask({ id: "synthetic-later", topicId: "synthetic-a-two", date: "2026-12-12" }),
  ]);
  const result = completeWithQuiz(state, "synthetic-task", true, new Date("2026-12-05T09:30:00-08:00"));
  assert.match(result.message, /Congratulations.*well-earned break/);
  assert.equal(findTask(result.state, "synthetic-later").date, "2026-12-12");
});

test("synthetic exam notices work without locations at exact 24h/1h boundaries with stable IDs", () => {
  const course = syntheticCourse("synthetic-notice", { examAt: "2026-12-05T10:00" });
  assert.equal(Object.hasOwn(course, "examLocation"), false);
  const state = syntheticState([course]);
  const at = (date: string) => getNotices(state, new Date(date));
  assert.deepEqual(at("2026-12-04T09:59:59-08:00"), []);
  const day = at("2026-12-04T10:00:00-08:00");
  assert.equal(day.length, 1);
  assert.equal(day[0].id, `exam-day-${course.id}-${course.examAt}`);
  assert.equal(day[0].title, `${course.code}: final within 24 hours`);
  assert.match(day[0].message, /2026-12-05 at 10:00 Pacific/);
  assert.equal(at("2026-12-05T08:59:59-08:00")[0].id, day[0].id);
  const hour = at("2026-12-05T09:00:00-08:00");
  assert.equal(hour.length, 1, "do not also emit a 24-hour notice in the one-hour window");
  assert.equal(hour[0].id, `exam-hour-${course.id}-${course.examAt}`);
  assert.equal(hour[0].title, `${course.code}: final within one hour`);
  assert.match(hour[0].message, /2026-12-05 at 10:00 Pacific/);
  for (const notice of [...day, ...hour]) {
    assert.doesNotMatch(`${notice.title} ${notice.message}`, /location|head (?:to|out)|room/i);
  }
  assert.notEqual(day[0].id, hour[0].id);
  assert.equal(at("2026-12-05T09:59:59-08:00")[0].id, hour[0].id);
  // The stateless backend supplies stable IDs; a notification consumer can show
  // each threshold only once without relying on generated UUIDs or timestamps.
  const seen = new Set<string>();
  let shown = 0;
  for (const notices of [day, day, hour, hour]) {
    assert.equal(new Set(notices.map((n) => n.id)).size, notices.length);
    for (const notice of notices) if (!seen.has(notice.id)) { seen.add(notice.id); shown++; }
  }
  assert.equal(shown, 2);
  assert.deepEqual(at("2026-12-05T10:00:00-08:00"), []);
  assert.deepEqual(at("2026-12-05T10:00:01-08:00"), []);
});

test("unconfirmed, unknown and no-final courses do not send synthetic exam notices", () => {
  const courses = [
    syntheticCourse("synthetic-unconfirmed", { confirmed: false, examAt: "2026-12-05T10:00" }),
    syntheticCourse("synthetic-none", { examStatus: "none", examAt: "2026-12-05T10:00" }),
    syntheticCourse("synthetic-unknown", { examStatus: "unknown", examAt: "2026-12-05T10:00" }),
  ];
  assert.deepEqual(getNotices(syntheticState(courses), NOW), []);
});

test("completed tasks do not generate nudges, and task notice IDs are stable until a deferral", () => {
  const unfinished = syntheticTask({ date: "2026-12-03" });
  const state = syntheticPlan([unfinished, syntheticTask({ id: "synthetic-done", date: "2026-12-03", status: "completed" })]);
  const first = getNotices(state, NOW);
  assert.equal(first.length, 1);
  assert.match(first[0].message, /3 adjustments remain/);
  assert.deepEqual(getNotices(state, NOW), first);
  state.plan!.tasks[0].deferrals = 1;
  assert.notEqual(getNotices(state, NOW)[0].id, first[0].id);
  assert.match(getNotices(state, NOW)[0].message, /2 adjustments remain/);
});

test("notes/syllabus without a confirmed exam cannot create an exam-driven plan", () => {
  const noFinal = syntheticCourse("synthetic-notes-only", { examStatus: "none", examAt: "" });
  assert.throws(() => buildPlan(syntheticState([noFinal]), NOW), isError(400, /None of these courses has a final exam/i));
  assert.throws(() => buildPlan(syntheticState([]), NOW), isError(400, /at least one course/i));
  assert.throws(() => buildPlan(syntheticState([syntheticCourse("synthetic-unknown", { examStatus: "unknown" })]), NOW), isError(400, /Confirm the exam status/i));
  assert.throws(() => buildPlan(syntheticState([syntheticCourse("synthetic-unconfirmed", { confirmed: false })]), NOW), isError(400, /Confirm the exam status/i));
});

test("mixed synthetic notes-only and exam courses exclude notes from tasks and explain exclusion", () => {
  const noFinal = syntheticCourse("synthetic-notes", { examStatus: "none", examAt: "" });
  const state = buildPlan(syntheticState([syntheticCourse(), noFinal]), NOW);
  assert.ok(state.plan!.tasks.every((t) => t.courseId !== noFinal.id));
  assert.match(state.plan!.warnings.join(" "), /No confirmed final: SYNTHETIC synthetic-notes/);
});

test("notes-only confidence ranks cannot reduce or omit scheduled courses' syllabus workloads", () => {
  const notes = [1, 2, 3].map((n) => syntheticCourse(`synthetic-notes-${n}`, { examStatus: "none", examAt: "" }));
  const active = [syntheticCourse("synthetic-weak"), syntheticCourse("synthetic-strong")];
  const mixed = buildPlan(syntheticState([...notes, ...active]), NOW);
  const baseline = buildPlan(syntheticState(active), NOW);
  for (const course of active) {
    for (const topic of course.topics) {
      const workload = (state: StudentState) => state.plan!.tasks
        .filter((t) => t.courseId === course.id && t.topicId === topic.id && t.kind === "learn")
        .reduce((sum, t) => sum + t.minutes, 0);
      assert.ok(workload(mixed) >= topic.minutes, `${topic.id} must not disappear because no-final courses rank above it`);
      assert.equal(workload(mixed), workload(baseline), "excluded courses must not alter active confidence allocation");
    }
  }
});

test("confirmed future exams schedule all syllabus work without a location", () => {
  const course = syntheticCourse();
  assert.equal(Object.hasOwn(course, "examLocation"), false);
  const input = syntheticState([course]);
  assert.doesNotThrow(() => validateForPlanning(input, NOW));
  const state = buildPlan(input, NOW);
  assert.ok(state.plan!.tasks.length > 0);
  assert.ok(state.plan!.tasks.every((task) => task.date && task.status === "pending"));
  for (const topic of course.topics) {
    assert.ok(state.plan!.tasks.some((task) => task.topicId === topic.id && task.kind === "learn"));
  }
  assert.ok(state.plan!.tasks.some((task) => task.kind === "practice"));
  assertScheduleSafety(state);
});

test("planning rejects incomplete, past and out-of-term synthetic exams", () => {
  for (const overrides of [
    { examAt: "" }, { topics: [] },
    { examAt: "2026-12-04T09:00" }, { examAt: "2027-01-01T09:00" },
  ]) {
    assert.throws(() => validateForPlanning(syntheticState([syntheticCourse("synthetic-invalid", overrides)]), NOW), AppError);
  }
});

test("task operations reject missing plans/tasks rather than silently succeeding", () => {
  const noPlan = syntheticState();
  assert.throws(() => rebalancePlan(noPlan, NOW), AppError);
  assert.throws(() => deferTask(noPlan, "synthetic-missing", NOW), AppError);
  assert.throws(() => completeWithQuiz(noPlan, "synthetic-missing", true, NOW), AppError);
  const state = syntheticPlan([syntheticTask()]);
  assert.throws(() => deferTask(state, "synthetic-missing", NOW), isError(404, /not found/i));
  assert.throws(() => completeWithQuiz(state, "synthetic-missing", true, NOW), isError(404, /not found/i));
});
