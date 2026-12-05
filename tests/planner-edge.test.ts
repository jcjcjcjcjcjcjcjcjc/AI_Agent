import test from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/planner";
import { syntheticCourse, syntheticState } from "./synthetic-fixtures";

test("an existing plan can adjust availability after its first exam has passed", () => {
  const first = syntheticCourse("synthetic-first", { examAt: "2026-12-10T14:00" });
  const last = syntheticCourse("synthetic-last", { examAt: "2026-12-18T14:00" });
  const state = buildPlan(syntheticState([first, last], 4), new Date("2026-12-04T18:00:00Z"));
  for (const task of state.plan!.tasks.filter((task) => task.courseId === first.id)) {
    task.status = "completed";
    task.quizPassed = true;
    task.completedAt = "2026-12-09T22:00:00Z";
  }
  const next = buildPlan({ ...state, hoursPerDay: 3 }, new Date("2026-12-11T18:00:00Z"));
  assert.equal(next.plan!.id, state.plan!.id);
  assert.ok(next.plan!.tasks.filter((task) => task.courseId === first.id).every((task) => task.status === "completed"));
  assert.ok(next.plan!.tasks.filter((task) => task.courseId === last.id).every((task) => task.date && task.date >= "2026-12-12" && task.date <= "2026-12-18"));
});
