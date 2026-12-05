import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { GET, POST } from "../app/api/[...path]/route";

const directory = mkdtempSync(path.join(tmpdir(), "bearplan-api-test-"));
process.env.AI_AGENT_DATA_DIR = directory;

async function call(route: string, data?: unknown, cookie = "", origin = "http://127.0.0.1:3000") {
  const request = new NextRequest(`http://127.0.0.1:3000/api/${route}`, {
    method: data === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, Origin: origin, Host: "127.0.0.1:3000" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return (data === undefined ? GET : POST)(request, { params: Promise.resolve({ path: route.split("/") }) });
}

test("API accepts courses without locations through confirmation, planning, quiz and calendar flow", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T18:00:00Z") });
  const originalKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    assert.equal((await call("state")).status, 401);
    assert.equal((await call("session", { email: "invalid@example.test" })).status, 400);
    assert.equal((await call("session", { email: "synthetic@berkeley.edu" }, "", "https://example.test")).status, 403);
    const session = await call("session", { email: "synthetic-api-test@berkeley.edu" });
    assert.equal(session.status, 200);
    assert.match(session.headers.get("set-cookie")!, /HttpOnly/i);
    assert.match(session.headers.get("set-cookie")!, /SameSite=strict/i);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const course = {
      id: "synthetic-api-course", code: "SYNTHETIC 101", name: "Synthetic API fixture only", instructor: "Synthetic professor",
      examStatus: "scheduled", examAt: "2026-12-18T14:00",
      examSources: [], syllabusSources: [], syllabusText: "Synthetic syllabus: truth tables and logical implications.",
      topics: [{ id: "synthetic-logic", title: "Truth tables", description: "Practice logical implications.", minutes: 60, resources: [] }],
      confirmed: false, missing: [], conflicts: [],
    };
    assert.equal((await call("courses", { course }, cookie)).status, 200);
    assert.equal((await call("plan", { hoursPerDay: 3, confidenceOrder: [course.id] }, cookie)).status, 400);
    course.confirmed = true;
    assert.equal((await call("courses", { course }, cookie)).status, 200);
    const planResponse = await call("plan", { hoursPerDay: 3, confidenceOrder: [course.id] }, cookie);
    assert.equal(planResponse.status, 200);
    const { state } = await planResponse.json();
    assert.equal(state.plan.startsOn, "2026-12-05");
    assert.equal(Object.hasOwn(state.courses[0], "examLocation"), false);
    assert.ok(state.plan.tasks.length > 0);
    assert.ok(state.plan.tasks.every((task: { date: string | null }) => task.date));
    const taskId = state.plan.tasks[0].id;
    assert.equal((await call("quiz", { taskId }, cookie)).status, 503);
    assert.equal((await call("tasks/defer", { taskId: "someone-elses-task" }, cookie)).status, 404);
    process.env.GEMINI_API_KEY = "synthetic-test-key-never-sent";
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({
      sufficientContext: true,
      questions: ["Synthetic question A", "Synthetic question B", "Synthetic question C"].map((prompt) => ({
        prompt, options: ["Correct synthetic option", "Incorrect option 1", "Incorrect option 2", "Incorrect option 3"],
        correctIndex: 0, explanation: "Synthetic explanation for test verification only.",
      })),
    }) }] }, finishReason: "STOP" }] }), { headers: { "Content-Type": "application/json" } }));
    const quizResponse = await call("quiz", { taskId }, cookie);
    assert.equal(quizResponse.status, 200);
    const quiz = await quizResponse.json();
    assert.equal(quiz.questions.length, 3);
    assert.equal(JSON.stringify(quiz).includes("correctIndex"), false);
    const otherSession = await call("session", { email: "other-synthetic-api-test@berkeley.edu" });
    const otherCookie = otherSession.headers.get("set-cookie")!.split(";")[0];
    const otherState = await (await call("state", undefined, otherCookie)).json();
    assert.deepEqual(otherState.state.courses, []);
    assert.equal((await call("quiz/submit", { quizId: quiz.id, answers: [1, 1, 1] }, otherCookie)).status, 404);
    const submitted = await call("quiz/submit", { quizId: quiz.id, answers: [1, 1, 1] }, cookie);
    assert.equal(submitted.status, 200);
    const result = await submitted.json();
    assert.equal(result.passed, false);
    assert.equal(result.score, 0);
    assert.ok(result.state.plan.tasks.some((task: { kind: string }) => task.kind === "revision"));
    assert.equal((await call("quiz/submit", { quizId: quiz.id, answers: [0, 0, 0] }, cookie)).status, 409);
    const calendar = await call("calendar", undefined, cookie);
    assert.equal(calendar.headers.get("content-type"), "text/calendar; charset=utf-8");
    const ics = (await calendar.text()).replace(/\r\n[ \t]/g, "");
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.doesNotMatch(ics, /(?:^|\r\n)LOCATION[;:]/);
    assert.match(ics, /TRIGGER:-P1D/);
    assert.match(ics, /TRIGGER:-PT1H/);
    assert.match(ics, /2026-12-18 at 14:00 Pacific/);
    const blockedEdit = await call("courses", { course: { ...course, examAt: "2026-12-17T14:00" } }, cookie);
    assert.equal(blockedEdit.status, 409);
  } finally {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
    rmSync(directory, { recursive: true, force: true });
  }
});
