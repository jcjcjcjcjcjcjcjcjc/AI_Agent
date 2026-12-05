import { pacificInstant } from "./time";
import type { StudentState } from "./types";

function escape(value: string): string {
  return value.replaceAll("\\", "\\\\").replace(/\r?\n/g, "\\n").replaceAll(";", "\\;").replaceAll(",", "\\,").replaceAll("\r", "");
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function fold(line: string): string {
  const parts: string[] = [];
  let current = "";
  for (const char of line) {
    if (Buffer.byteLength(current + char) > 75) {
      parts.push(current);
      current = " ";
    }
    current += char;
  }
  parts.push(current);
  return parts.join("\r\n");
}

export function calendarFile(state: StudentState, now = new Date()): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//BearPlan//Fall 2026//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:BearPlan · Fall 2026", "X-WR-TIMEZONE:America/Los_Angeles"];
  for (const task of state.plan?.tasks || []) {
    if (!task.date) continue;
    const start = pacificInstant(`${task.date}T${task.startTime}`);
    lines.push("BEGIN:VEVENT", `UID:task-${task.id}@bearplan.local`, `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(start.getTime() + task.minutes * 60000))}`,
      `SUMMARY:${escape(task.title)}`, `DESCRIPTION:${escape(task.instructions)}`, "END:VEVENT");
  }
  for (const course of state.courses) {
    if (!course.confirmed || course.examStatus !== "scheduled" || !course.examAt) continue;
    lines.push("BEGIN:VEVENT", `UID:exam-${encodeURIComponent(course.id)}@bearplan.local`, `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(pacificInstant(course.examAt))}`, `SUMMARY:${escape(`${course.code} final exam`)}`,
      `DESCRIPTION:${escape("Student-confirmed exam start. Duration is not provided; verify with your course announcement.")}`,
      "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY", `DESCRIPTION:${escape(`${course.code} final within one day: ${course.examAt.slice(0, 10)} at ${course.examAt.slice(11)} Pacific.`)}`, "END:VALARM",
      "BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", `DESCRIPTION:${escape(`${course.code} final within one hour: ${course.examAt.slice(0, 10)} at ${course.examAt.slice(11)} Pacific.`)}`, "END:VALARM", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
