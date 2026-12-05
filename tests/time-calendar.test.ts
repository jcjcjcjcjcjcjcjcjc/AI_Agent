import test from "node:test";
import assert from "node:assert/strict";
import { calendarFile } from "../lib/calendar";
import { TIME_ZONE, addDays, clock, pacificInstant, timeMinutes, todayPacific } from "../lib/time";
import { courseSchema } from "../lib/validation";
import { NOW, syntheticCourse, syntheticPlan, syntheticState, syntheticTask } from "./synthetic-fixtures";

const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, "");
const eventCount = (ics: string) => unfold(ics).split("\r\n").filter((line) => line === "BEGIN:VEVENT").length;

test("Pacific day selection is independent of UTC midnight", () => {
  assert.equal(TIME_ZONE, "America/Los_Angeles");
  assert.equal(todayPacific(NOW), "2026-12-04");
  assert.equal(todayPacific(new Date("2026-12-05T07:59:59.999Z")), "2026-12-04");
  assert.equal(todayPacific(new Date("2026-12-05T08:00:00.000Z")), "2026-12-05");
});

test("Pacific local timestamps convert to the correct UTC instant in PST and PDT", () => {
  assert.equal(pacificInstant("2026-12-04T10:00").toISOString(), "2026-12-04T18:00:00.000Z");
  assert.equal(pacificInstant("2026-12-05T19:30").toISOString(), "2026-12-06T03:30:00.000Z");
  assert.equal(pacificInstant("2026-09-15T09:00").toISOString(), "2026-09-15T16:00:00.000Z");
  assert.equal(pacificInstant("2026-11-01T00:30").toISOString(), "2026-11-01T07:30:00.000Z");
  assert.equal(pacificInstant("2026-11-01T02:30").toISOString(), "2026-11-01T10:30:00.000Z");
});

test("date arithmetic crosses month/year boundaries without host-timezone drift", () => {
  assert.equal(addDays("2026-12-04", 1), "2026-12-05");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-12-01", -1), "2026-11-30");
  assert.equal(addDays("2026-10-31", 2), "2026-11-02");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-12-04", 0), "2026-12-04");
  for (const minutes of [0, 1, 59, 60, 540, 865, 1439]) assert.equal(timeMinutes(clock(minutes)), minutes);
  assert.equal(clock(9 * 60 + 5), "09:05");
});

test("ICS exports sessions and confirmed exams without locations, retaining both timed alarms", () => {
  const task = syntheticTask({ startTime: "19:30", period: "Evening", minutes: 45 });
  const course = syntheticCourse("synthetic-a", { examAt: "2026-12-06T09:00" });
  assert.equal(Object.hasOwn(course, "examLocation"), false);
  const state = syntheticPlan([task], [course]);
  const original = structuredClone(state);
  const raw = calendarFile(state, NOW);
  const ics = unfold(raw);
  assert.ok(raw.startsWith("BEGIN:VCALENDAR\r\n"));
  assert.ok(raw.endsWith("END:VCALENDAR\r\n"));
  assert.equal(eventCount(raw), 2);
  assert.match(ics, /DTSTAMP:20261204T180000Z/);
  assert.match(ics, /DTSTART:20261206T033000Z\r\nDTEND:20261206T041500Z/);
  assert.match(ics, /DTSTART:20261206T170000Z/);
  assert.doesNotMatch(ics, /(?:^|\r\n)LOCATION[;:]/);
  assert.equal(ics.split("TRIGGER:-P1D").length - 1, 1);
  assert.equal(ics.split("TRIGGER:-PT1H").length - 1, 1);
  const alarms = [...ics.matchAll(/BEGIN:VALARM\r\n([\s\S]*?)END:VALARM/g)].map((match) => match[1]);
  assert.equal(alarms.length, 2);
  assert.match(alarms[0], /final within one day/);
  assert.match(alarms[1], /final within one hour/);
  for (const alarm of alarms) {
    assert.match(alarm, /ACTION:DISPLAY/);
    assert.match(alarm, /2026-12-06 at 09:00 Pacific/);
    assert.doesNotMatch(alarm, /location|head (?:to|out)|room/i);
  }
  const exam = ics.split("BEGIN:VEVENT").find((entry) => entry.includes("UID:exam-"))!;
  assert.ok(!exam.includes("DTEND:"), "do not invent a synthetic exam duration");
  assert.deepEqual(state, original);
  assert.equal(calendarFile(state, NOW), raw, "same state/time yields stable export and UIDs");
});

test("ICS excludes unscheduled tasks and unknown, unconfirmed or no-final courses", () => {
  const state = syntheticPlan([
    syntheticTask(),
    syntheticTask({ id: "synthetic-unscheduled", title: "Synthetic unscheduled sentinel", date: null, status: "overdue" }),
    syntheticTask({ id: "synthetic-completed", title: "Synthetic completed session", date: "2026-12-06", status: "completed" }),
  ], [
    syntheticCourse(),
    syntheticCourse("synthetic-no-final", { examStatus: "none", examAt: "" }),
    syntheticCourse("synthetic-unknown", { examStatus: "unknown" }),
    syntheticCourse("synthetic-unconfirmed", { confirmed: false }),
  ]);
  const ics = unfold(calendarFile(state, NOW));
  assert.equal(eventCount(ics), 3);
  assert.ok(!ics.includes("synthetic-unscheduled"));
  assert.ok(!ics.includes("Synthetic unscheduled sentinel"));
  assert.ok(ics.includes("Synthetic completed session"), "retain completed history in the calendar");
  assert.ok(!ics.includes("UID:exam-synthetic-no-final"));
  assert.ok(!ics.includes("UID:exam-synthetic-unknown"));
  assert.ok(!ics.includes("UID:exam-synthetic-unconfirmed"));
  assert.equal(eventCount(calendarFile(syntheticState([]), NOW)), 0);
});

test("ICS escapes text punctuation, backslashes and CR/LF to prevent extra properties/events", () => {
  const task = syntheticTask({
    title: "Synthetic, title; \\ path\r\nBEGIN:VEVENT\nSUMMARY:injected\rEND:VEVENT",
    instructions: "Synthetic notes, step; \\ example\nDESCRIPTION:Injected text",
  });
  const course = syntheticCourse("synthetic-a", {
    code: "SYNTHETIC, CODE; \\ wing\r\nBEGIN:VEVENT\nATTENDEE:injected",
  });
  const ics = unfold(calendarFile(syntheticPlan([task], [course]), NOW));
  const lines = ics.split("\r\n");
  assert.equal(eventCount(ics), 2);
  assert.ok(lines.includes("SUMMARY:Synthetic\\, title\\; \\\\ path\\nBEGIN:VEVENT\\nSUMMARY:injectedEND:VEVENT"));
  assert.ok(lines.includes("DESCRIPTION:Synthetic notes\\, step\\; \\\\ example\\nDESCRIPTION:Injected text"));
  assert.ok(lines.includes("SUMMARY:SYNTHETIC\\, CODE\\; \\\\ wing\\nBEGIN:VEVENT\\nATTENDEE:injected final exam"));
  assert.ok(!lines.includes("SUMMARY:injected"));
  assert.ok(!lines.includes("ATTENDEE:injected"));
  assert.ok(!lines.includes("DESCRIPTION:Injected text"));
  assert.doesNotMatch(ics, /(?:^|\r\n)LOCATION[;:]/);
  assert.ok(!ics.replaceAll("\r\n", "").includes("\r"));
  assert.ok(!ics.replaceAll("\r\n", "").includes("\n"));
});

test("ICS folds UTF-8 lines at 75 octets without splitting multibyte characters", () => {
  const title = "Synthetic ".concat("测试é".repeat(60));
  const raw = calendarFile(syntheticPlan([syntheticTask({ title })]), NOW);
  for (const line of raw.split("\r\n")) assert.ok(Buffer.byteLength(line, "utf8") <= 75, `oversized line: ${line}`);
  assert.ok(raw.includes("\r\n "), "exercise continuation lines");
  assert.ok(unfold(raw).split("\r\n").includes(`SUMMARY:${title}`));
  assert.ok(!raw.includes("\uFFFD"));
});

test("user-supplied synthetic course IDs cannot inject ICS events through UID", () => {
  const id = "synthetic-id\r\nBEGIN:VEVENT\r\nSUMMARY:Synthetic injected event";
  const parsed = courseSchema.safeParse(syntheticCourse(id, { code: "SYNTHETIC ID INJECTION" }));
  // Either reject unsafe IDs at the validation boundary or serialize them safely.
  if (!parsed.success) return;
  const ics = calendarFile(syntheticState([parsed.data]), NOW);
  assert.equal(eventCount(ics), 1, "a schema-accepted course ID must not create another VEVENT");
  assert.ok(!unfold(ics).split("\r\n").includes("SUMMARY:Synthetic injected event"));
});
