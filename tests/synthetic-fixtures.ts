import type { Course, StudentState, StudyTask, Topic } from "../lib/types";

// SYNTHETIC TEST DATA ONLY. These invented courses, instructors and exam
// dates are not claims about any real institution, syllabus or examination.
export const NOW = new Date("2026-12-04T10:00:00-08:00");
export const NOW_MS = NOW.getTime();

export function syntheticTopic(id: string, minutes = 60): Topic {
  return {
    id, title: `Synthetic topic ${id}`, description: `Invented test material for ${id}.`,
    minutes, resources: [],
  };
}

export function syntheticCourse(id = "synthetic-a", overrides: Partial<Course> = {}): Course {
  return {
    id, code: `SYNTHETIC ${id}`, name: "Invented test course — not a real course",
    instructor: "Synthetic Instructor", examStatus: "scheduled",
    examAt: "2026-12-16T17:00",
    examSources: [], syllabusSources: [], syllabusText: "Synthetic syllabus for tests only.",
    topics: [syntheticTopic(`${id}-one`), syntheticTopic(`${id}-two`)],
    confirmed: true, missing: [], conflicts: [], ...overrides,
  };
}

export function syntheticState(courses = [syntheticCourse()], hoursPerDay = 3): StudentState {
  return { courses, hoursPerDay, confidenceOrder: courses.map((c) => c.id), plan: null, version: 0 };
}

export function syntheticTask(overrides: Partial<StudyTask> = {}): StudyTask {
  return {
    id: "synthetic-task", courseId: "synthetic-a", topicId: "synthetic-a-one",
    title: "Synthetic study task", instructions: "Review invented test material.",
    kind: "learn", date: "2026-12-05", period: "Morning", startTime: "09:00",
    minutes: 30, status: "pending", deferrals: 0, ...overrides,
  };
}

export function syntheticPlan(tasks: StudyTask[], courses = [syntheticCourse()], hoursPerDay = 3): StudentState {
  return {
    ...syntheticState(courses, hoursPerDay),
    plan: {
      id: "synthetic-plan", createdAt: NOW.toISOString(), startsOn: "2026-12-05",
      endsOn: courses.map((c) => c.examAt.slice(0, 10)).sort().at(-1) || "2026-12-31",
      tasks, warnings: [],
    },
  };
}

// The second topic is deliberately independent of the timed final review.
// A long, sparse horizon leaves room for three successful deferrals.
export function syntheticSparseState(): StudentState {
  return syntheticState([syntheticCourse("synthetic-a", {
    examAt: "2026-12-31T17:00",
    topics: [syntheticTopic("synthetic-anchor", 15), syntheticTopic("synthetic-flexible", 15)],
  })], 3);
}
