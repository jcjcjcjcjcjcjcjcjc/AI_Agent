import test from "node:test";
import assert from "node:assert/strict";
import { courseQuerySchema, courseSchema, emailSchema, hoursSchema, safeUrl, topicSchema } from "../lib/validation";
import { syntheticCourse, syntheticTopic } from "./synthetic-fixtures";

test("synthetic Berkeley emails are trimmed and case-normalized before profile lookup", () => {
  assert.equal(emailSchema.parse("  SYNTHETIC.Test+Fixture@BERKELEY.EDU  "), "synthetic.test+fixture@berkeley.edu");
  for (const value of ["", "not-an-email", "synthetic@example.test", "synthetic@berkeley.edu.example.test", "synthetic@sub.berkeley.edu", "synthetic@evilberkeley.edu", "synthetic@berkeley.edu\nother@example.test"]) {
    assert.equal(emailSchema.safeParse(value).success, false, `must reject ${JSON.stringify(value)}`);
  }
});

test("daily capacity accepts only finite half-hour increments within 0.5 to 9 hours", () => {
  for (let value = 0.5; value <= 9; value += 0.5) assert.equal(hoursSchema.parse(value), value);
  for (const value of [0, -1, 0.25, 0.75, 9.5, NaN, Infinity, "3"]) assert.equal(hoursSchema.safeParse(value).success, false);
});

test("synthetic reference URLs must be HTTPS without embedded credentials", () => {
  assert.equal(safeUrl.parse("https://example.test/synthetic-syllabus?q=a%20b"), "https://example.test/synthetic-syllabus?q=a%20b");
  for (const url of ["http://example.test", "javascript:alert(1)", "file:///tmp/synthetic", "https://user:password@example.test", "https://user@example.test", "not-a-url"]) {
    assert.equal(safeUrl.safeParse(url).success, false);
  }
});

test("course/topic validation accepts labeled synthetic data, enforces workload bounds and trims names", () => {
  assert.deepEqual(courseSchema.parse(syntheticCourse()), syntheticCourse());
  assert.equal(topicSchema.parse({ ...syntheticTopic("synthetic-topic"), title: "  Synthetic topic  " }).title, "Synthetic topic");
  for (const minutes of [14, 601, 30.5, 0]) assert.equal(topicSchema.safeParse(syntheticTopic("synthetic-topic", minutes)).success, false);
  assert.equal(topicSchema.safeParse({ ...syntheticTopic("synthetic-topic"), title: "   " }).success, false);
  assert.deepEqual(courseQuerySchema.parse({ code: "  SYNTHETIC 1  ", instructor: "  Synthetic Instructor  " }), { code: "SYNTHETIC 1", instructor: "Synthetic Instructor" });
  assert.equal(courseQuerySchema.safeParse({ code: "SYNTHETIC", instructor: " " }).success, false);
  assert.equal(courseSchema.safeParse(syntheticCourse("synthetic-a", { examAt: "12/16/2026 17:00" })).success, false);
  assert.equal(courseSchema.safeParse(syntheticCourse("synthetic-a", { examAt: "2027-01-01T17:00" })).success, false);
  assert.equal(courseSchema.safeParse(syntheticCourse("synthetic-a", { examStatus: "none", examAt: "" })).success, true);
});

test("course input accepts a scheduled final without a location and ignores legacy location data", () => {
  const course = syntheticCourse();
  assert.equal(Object.hasOwn(course, "examLocation"), false);
  assert.deepEqual(courseSchema.parse(course), course);
  for (const examLocation of ["Synthetic legacy room", null, { unused: true }]) {
    assert.deepEqual(courseSchema.parse({ ...course, examLocation }), course);
  }
});

for (const examAt of ["2026-13-01T10:00", "2026-12-32T10:00", "2026-11-31T10:00", "2026-12-16T24:00", "2026-12-16T12:60"]) {
  test(`exam validation rejects impossible synthetic calendar time ${examAt}`, () => {
    assert.equal(courseSchema.safeParse(syntheticCourse("synthetic-invalid-date", { examAt })).success, false, "reject invalid date/time before timezone conversion or persistence");
  });
}
