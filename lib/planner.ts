import { randomUUID } from "node:crypto";
import { AppError } from "./errors";
import { addDays, clock, pacificInstant, timeMinutes, todayPacific } from "./time";
import type { Course, Notice, Period, StudentState, StudyPlan, StudyTask } from "./types";

const PERIODS: Period[] = ["Morning", "Afternoon", "Evening"];
const STARTS = [9 * 60, 14 * 60, 19 * 60];

function budgets(hours: number): number[] {
  const result = [0, 0, 0];
  for (let i = 0; i < Math.round(hours * 2); i++) result[i % 3] += 30;
  return result;
}

function lastExam(courses: Course[]): string {
  return courses.filter((c) => c.examStatus === "scheduled")
    .map((c) => c.examAt.slice(0, 10)).sort().at(-1) || "";
}

export function validateForPlanning(state: StudentState, now = new Date()): void {
  if (!state.courses.length) throw new AppError("Add at least one course first.");
  for (const course of state.courses) {
    if (!course.confirmed || course.examStatus === "unknown") {
      throw new AppError(`Confirm the exam status and syllabus for ${course.code} first.`);
    }
    if (course.examStatus === "none") continue;
    if (!course.examAt || !course.topics.length) {
      throw new AppError(`${course.code} needs an exam date, time, and syllabus topics. Please supply anything not found online.`);
    }
    const exam = pacificInstant(course.examAt);
    if (!Number.isFinite(exam.getTime()) || exam <= now || course.examAt < "2026-08-01" || course.examAt > "2026-12-31T23:59") {
      throw new AppError(`${course.code} needs a future Fall 2026 exam date.`);
    }
  }
  if (!lastExam(state.courses)) throw new AppError("None of these courses has a final exam. Add a course with a confirmed final to build an exam-driven plan.");
}

function makeTasks(state: StudentState): StudyTask[] {
  const tasks: StudyTask[] = [];
  const active = state.courses.filter((c) => c.examStatus === "scheduled");
  const chunk = Math.min(60, Math.max(...budgets(state.hoursPerDay)));
  for (const course of active) {
    const rank = Math.max(0, state.confidenceOrder.filter((id) => active.some((c) => c.id === id)).indexOf(course.id));
    const factor = active.length > 1 ? 1 + 0.5 * (1 - rank / (active.length - 1)) : 1.25;
    for (const topic of course.topics) {
      let remaining = Math.ceil(topic.minutes * factor / 15) * 15;
      let part = 1;
      const count = Math.ceil(remaining / chunk);
      while (remaining > 0) {
        const minutes = Math.min(chunk, remaining);
        tasks.push({
          id: randomUUID(), courseId: course.id, topicId: topic.id,
          title: `${topic.title}${count > 1 ? ` · session ${part}/${count}` : ""}`,
          instructions: `${topic.description || `Review your course materials on ${topic.title}.`} Work through examples without looking at solutions, explain the idea aloud, and note uncertainties. Finish with the understanding check; its time is included in this session.`,
          kind: "learn", date: null, period: "Morning", startTime: "09:00", minutes,
          status: "pending", deferrals: 0,
        });
        remaining -= minutes;
        part++;
      }
    }
    tasks.push({
      id: randomUUID(), courseId: course.id, topicId: course.topics[0].id,
      title: `${course.code} · timed final review`,
      instructions: "Use a linked past paper if one has been verified, or an instructor-provided practice exam. If neither exists, revisit representative problems from each syllabus topic under timed conditions. Review mistakes and check understanding before finishing.",
      kind: "practice", date: null, period: "Morning", startTime: "09:00",
      minutes: chunk, status: "pending", deferrals: 0,
    });
  }
  return tasks;
}

function slotsFor(task: StudyTask, state: StudentState, placed: StudyTask[], start: string): { date: string; period: Period; startTime: string; score: number }[] {
  const course = state.courses.find((c) => c.id === task.courseId)!;
  const limits = budgets(state.hoursPerDay);
  const end = course.examAt.slice(0, 10);
  const result: { date: string; period: Period; startTime: string; score: number }[] = [];
  const previous = placed.filter((t) => t.courseId === task.courseId && t.date && t.status !== "overdue" &&
    (task.kind === "practice" ? t.kind === "learn" : t.topicId === task.topicId));
  const notBefore = previous.reduce((value, t) => {
    const finish = `${t.date}T${clock(timeMinutes(t.startTime) + t.minutes)}`;
    return finish > value ? finish : value;
  }, "");
  for (let day = start, i = 0; day <= end && i < 160; day = addDays(day, 1), i++) {
    if (task.kind === "practice" && day < addDays(end, -2)) continue;
    const dayTasks = placed.filter((t) => t.date === day);
    const dayUsed = dayTasks.reduce((sum, t) => sum + t.minutes, 0);
    if (dayUsed + task.minutes > Math.round(state.hoursPerDay * 60)) continue;
    const examsToday = state.courses.filter((c) => c.examStatus === "scheduled" && c.examAt.startsWith(day));
    const cutoff = examsToday.length ? Math.min(...examsToday.map((c) => timeMinutes(c.examAt.slice(11)))) - 60 : 24 * 60;
    for (let p = 0; p < PERIODS.length; p++) {
      const existing = dayTasks.filter((t) => t.period === PERIODS[p]);
      if (existing.reduce((sum, t) => sum + t.minutes, 0) + task.minutes > limits[p]) continue;
      let at = STARTS[p];
      for (const booked of [...existing].sort((a, b) => a.startTime.localeCompare(b.startTime))) {
        const bookedAt = timeMinutes(booked.startTime);
        if (at + task.minutes + 10 <= bookedAt) break;
        at = Math.max(at, bookedAt + booked.minutes + 10);
      }
      if (at + task.minutes > Math.min(cutoff, STARTS[p] + 220)) continue;
      if (`${day}T${clock(at)}` < notBefore) continue;
      result.push({ date: day, period: PERIODS[p], startTime: clock(at), score: dayUsed / Math.max(1, state.hoursPerDay * 60) + i * 0.0001 + p * 0.00001 });
    }
  }
  return result.sort((a, b) => a.score - b.score);
}

function schedule(state: StudentState, tasks: StudyTask[], start: string, fixed: StudyTask[] = []): StudyTask[] {
  const placed = [...fixed];
  const ordered = [...tasks].sort((a, b) => {
    const aCourse = state.courses.find((c) => c.id === a.courseId)!;
    const bCourse = state.courses.find((c) => c.id === b.courseId)!;
    return Number(a.kind === "practice") - Number(b.kind === "practice") || aCourse.examAt.localeCompare(bCourse.examAt);
  });
  for (const task of ordered) {
    const slot = slotsFor(task, state, placed, start)[0];
    placed.push(slot ? { ...task, ...slot, status: "pending" } : { ...task, date: null, status: "overdue" });
  }
  return placed;
}

function updateWarnings(state: StudentState): void {
  const plan = state.plan!;
  const missing = plan.tasks.filter((t) => !t.date && t.status !== "completed");
  plan.warnings = [
    "Workloads are estimates, not a guarantee of mastery. Breaks are additional to your selected study hours; exam days stop one hour before the first exam.",
  ];
  if (missing.length) {
    const hours = Math.round(missing.reduce((sum, t) => sum + t.minutes, 0) / 60 * 10) / 10;
    plan.warnings.unshift(`Your available hours cannot fit all content before the exams: ${missing.length} sessions (${hours} hours) are unscheduled. Increase daily hours or discuss priorities with your instructor; nothing has been silently omitted.`);
  }
  const noFinal = state.courses.filter((c) => c.examStatus === "none");
  if (noFinal.length) plan.warnings.push(`No confirmed final: ${noFinal.map((c) => c.code).join(", ")}. These courses are excluded from the exam-driven calendar.`);
}

export function buildPlan(state: StudentState, now = new Date()): StudentState {
  const next = structuredClone(state);
  if (next.plan) return rebalancePlan(next, now);
  validateForPlanning(state, now);
  const start = addDays(todayPacific(now), 1);
  next.plan = {
    id: randomUUID(), createdAt: now.toISOString(), startsOn: start,
    endsOn: lastExam(next.courses), tasks: [], warnings: [],
  };
  next.plan.tasks = schedule(next, makeTasks(next), start);
  updateWarnings(next);
  return next;
}

export function rebalancePlan(state: StudentState, now = new Date()): StudentState {
  if (!state.plan) throw new AppError("Build your study plan first.");
  const next = structuredClone(state);
  const start = addDays(todayPacific(now), 1);
  const fixed = next.plan!.tasks.filter((t) => t.status === "completed" || t.deferrals >= 3);
  const moving = next.plan!.tasks.filter((t) => t.status !== "completed" && t.deferrals < 3);
  next.plan!.tasks = schedule(next, moving, start, fixed);
  updateWarnings(next);
  return next;
}

export function deferTask(state: StudentState, id: string, now = new Date()): StudentState {
  if (!state.plan) throw new AppError("Build your study plan first.");
  const next = structuredClone(state);
  const task = next.plan!.tasks.find((t) => t.id === id);
  if (!task) throw new AppError("Task not found.", 404);
  if (task.status === "completed") throw new AppError("This task is already complete.");
  if (task.deferrals >= 3) throw new AppError("All three adjustments are used. Keep this task on your priority list and finish it before postponing other work.", 409);
  const start = addDays(task.date && task.date > todayPacific(now) ? task.date : todayPacific(now), 1);
  const others = next.plan!.tasks.filter((t) => t.id !== id);
  const slot = slotsFor(task, next, others, start)[0];
  if (!slot) throw new AppError("There is no later space before this final. The task has not been moved; try increasing your daily study hours.", 409);
  Object.assign(task, slot, { deferrals: task.deferrals + 1, status: "pending" });
  updateWarnings(next);
  return next;
}

export function completeWithQuiz(state: StudentState, id: string, passed: boolean, now = new Date()): { state: StudentState; message: string } {
  if (!state.plan) throw new AppError("Study plan not found.", 404);
  let next = structuredClone(state);
  const task = next.plan!.tasks.find((t) => t.id === id);
  if (!task) throw new AppError("Task not found.", 404);
  if (task.status === "completed") throw new AppError("This task has already been checked off.", 409);
  task.status = "completed";
  task.quizPassed = passed;
  task.completedAt = now.toISOString();
  let message = "Great work. This study session is complete.";
  if (!passed) {
    const revision: StudyTask = {
      ...task, id: randomUUID(), title: `${task.title.replace(/^Revisit: /, "")} · revision`,
      instructions: "Review the explanations from your understanding check. Rework the concepts you missed without notes, then take a fresh check to confirm your understanding.",
      kind: "revision", status: "pending", date: null,
      minutes: Math.min(30, task.minutes), deferrals: 0,
      completedAt: undefined, quizPassed: undefined,
    };
    const slot = slotsFor(revision, next, next.plan!.tasks, addDays(todayPacific(now), 1))[0];
    next.plan!.tasks.push(slot ? { ...revision, ...slot } : { ...revision, status: "overdue" });
    message = slot ? "Good effort. A revision session has been added before your final—mistakes are part of learning." : "Good effort. Revision is needed, but there is no free time before the final. It is on your unscheduled priority list.";
  } else {
    const dayTasks = next.plan!.tasks.filter((t) => t.date === task.date);
    if (task.date && dayTasks.every((t) => t.status === "completed")) {
      const end = Math.max(...dayTasks.map((t) => timeMinutes(t.startTime) + t.minutes));
      const finishedEarly = now < pacificInstant(`${task.date}T${clock(end)}`);
      if (finishedEarly) {
        next = rebalancePlan(next, now);
        message = "Congratulations—you finished the day's work early! Remaining flexible sessions have been spread across the days before your finals. Tasks with three adjustments stay fixed.";
      } else message = "Congratulations—you completed the day's study plan. Take a well-earned break.";
    }
  }
  updateWarnings(next);
  return { state: next, message };
}

export function getNotices(state: StudentState, now = new Date()): Notice[] {
  const notices: Notice[] = [];
  for (const course of state.courses) {
    if (course.examStatus !== "scheduled" || !course.examAt || !course.confirmed) continue;
    const left = pacificInstant(course.examAt).getTime() - now.getTime();
    if (left > 0 && left <= 60 * 60 * 1000) notices.push({
      id: `exam-hour-${course.id}-${course.examAt}`, kind: "exam", title: `${course.code}: final within one hour`,
      message: `Your final starts on ${course.examAt.slice(0, 10)} at ${course.examAt.slice(11)} Pacific.`,
    });
    else if (left > 60 * 60 * 1000 && left <= 24 * 60 * 60 * 1000) notices.push({
      id: `exam-day-${course.id}-${course.examAt}`, kind: "exam", title: `${course.code}: final within 24 hours`,
      message: `Your final is on ${course.examAt.slice(0, 10)} at ${course.examAt.slice(11)} Pacific.`,
    });
  }
  for (const task of state.plan?.tasks || []) {
    if (task.status === "completed") continue;
    const late = task.date && pacificInstant(`${task.date}T${clock(timeMinutes(task.startTime) + task.minutes)}`) < now;
    if (!late && task.date) continue;
    notices.push({
      id: `task-${task.id}-${task.date || "unscheduled"}-${task.deferrals}`, kind: "task",
      title: task.date ? "A gentle nudge" : "This topic still needs time",
      message: `${task.title} is unfinished. ${task.deferrals >= 3 ? "All 3 adjustments have been used; please make this a priority." : `${3 - task.deferrals} adjustments remain if you need to move it.`}`,
    });
  }
  return notices;
}

export function visibleState(state: StudentState, now = new Date()): StudentState {
  const result = structuredClone(state);
  for (const task of result.plan?.tasks || []) {
    if (task.status !== "completed" && task.date && task.deferrals >= 3 &&
      pacificInstant(`${task.date}T${clock(timeMinutes(task.startTime) + task.minutes)}`) < now) task.status = "overdue";
  }
  return result;
}
