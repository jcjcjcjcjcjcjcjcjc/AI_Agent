export type Source = { id: string; title: string; url: string };
export type Resource = { title: string; url: string; type: "reading" | "video" | "slides" | "past-paper" };
export type Topic = {
  id: string;
  title: string;
  description: string;
  minutes: number;
  resources: Resource[];
};
export type Course = {
  id: string;
  code: string;
  name: string;
  instructor: string;
  examStatus: "unknown" | "scheduled" | "none";
  examAt: string;
  examSources: Source[];
  syllabusSources: Source[];
  syllabusText: string;
  topics: Topic[];
  confirmed: boolean;
  missing: string[];
  conflicts: string[];
};
export type Period = "Morning" | "Afternoon" | "Evening";
export type StudyTask = {
  id: string;
  courseId: string;
  topicId: string;
  title: string;
  instructions: string;
  kind: "learn" | "practice" | "revision";
  date: string | null;
  period: Period;
  startTime: string;
  minutes: number;
  status: "pending" | "completed" | "overdue";
  deferrals: number;
  quizPassed?: boolean;
  completedAt?: string;
};
export type StudyPlan = {
  id: string;
  createdAt: string;
  startsOn: string;
  endsOn: string;
  tasks: StudyTask[];
  warnings: string[];
};
export type StudentState = {
  courses: Course[];
  hoursPerDay: number;
  confidenceOrder: string[];
  plan: StudyPlan | null;
  version: number;
};
export type Notice = {
  id: string;
  title: string;
  message: string;
  kind: "exam" | "task" | "success";
};
export type Bootstrap = {
  profile: { email: string; name: string } | null;
  geminiConfigured: boolean;
  state: StudentState | null;
  notices: Notice[];
};
export type ResearchResult = { course: Course; trace: string[] };
export type QuizQuestion = { id: string; prompt: string; options: string[] };
export type Quiz = { id: string; taskId: string; questions: QuizQuestion[]; sources: Source[] };
export type QuizResult = {
  passed: boolean;
  score: number;
  total: number;
  feedback: { questionId: string; correct: boolean; correctIndex: number; explanation: string }[];
  state: StudentState;
  message: string;
};
export const COMMON_COURSE_CODES = [
  "COMPSCI 61A", "COMPSCI 61B", "COMPSCI 61C", "COMPSCI 70", "COMPSCI 170",
  "DATA C8", "DATA C100", "MATH 1A", "MATH 1B", "MATH 53", "MATH 54",
  "ECON 1", "ECON 100A", "CHEM 1A", "PHYSICS 7A", "BIOLOGY 1A", "PSYCH 1",
];
export const EMPTY_STATE: StudentState = {
  courses: [], hoursPerDay: 4, confidenceOrder: [], plan: null, version: 0,
};
