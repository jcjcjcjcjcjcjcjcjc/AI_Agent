import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError } from "./errors";
import { EMPTY_STATE, type Quiz, type StudentState } from "./types";

export type PrivateQuiz = Quiz & { answers: { correctIndex: number; explanation: string }[] };
const globals = globalThis as unknown as { bearPlanDb?: DatabaseSync };

function db(): DatabaseSync {
  if (!globals.bearPlanDb) {
    const directory = process.env.AI_AGENT_DATA_DIR || path.join(process.cwd(), "data");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const database = new DatabaseSync(path.join(directory, "study.sqlite"));
    database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS quizzes (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), task_id TEXT NOT NULL, payload TEXT NOT NULL, submitted INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS ai_usage (profile_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(profile_id, day));
    `);
    globals.bearPlanDb = database;
  }
  return globals.bearPlanDb;
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function startSession(email: string): { token: string; profileId: string } {
  const database = db();
  database.prepare("INSERT OR IGNORE INTO profiles(id,email,state) VALUES(?,?,?)")
    .run(randomUUID(), email, JSON.stringify(EMPTY_STATE));
  const row = database.prepare("SELECT id FROM profiles WHERE email = ?").get(email) as { id: string };
  const token = randomBytes(32).toString("hex");
  database.prepare("DELETE FROM sessions WHERE expires < ?").run(Date.now());
  database.prepare("INSERT INTO sessions(token,profile_id,expires) VALUES(?,?,?)")
    .run(digest(token), row.id, Date.now() + 14 * 86400000);
  return { token, profileId: row.id };
}

export function resolveSession(token?: string): { id: string; email: string } | null {
  if (!token) return null;
  return db().prepare("SELECT p.id, p.email FROM sessions s JOIN profiles p ON p.id = s.profile_id WHERE s.token = ? AND s.expires > ?")
    .get(digest(token), Date.now()) as { id: string; email: string } | undefined || null;
}

export function endSession(token?: string): void {
  if (token) db().prepare("DELETE FROM sessions WHERE token = ?").run(digest(token));
}

export function getState(profileId: string): StudentState {
  const row = db().prepare("SELECT state FROM profiles WHERE id = ?").get(profileId) as { state: string } | undefined;
  if (!row) throw new AppError("Please select your local profile again.", 401);
  return JSON.parse(row.state);
}

export function updateState(profileId: string, change: (state: StudentState) => StudentState): StudentState {
  const database = db();
  database.exec("BEGIN IMMEDIATE");
  try {
    const previous = getState(profileId);
    const next = change(previous);
    next.version = previous.version + 1;
    database.prepare("UPDATE profiles SET state = ? WHERE id = ?").run(JSON.stringify(next), profileId);
    database.exec("COMMIT");
    return next;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function saveQuiz(profileId: string, quiz: PrivateQuiz, version: number): void {
  if (getState(profileId).version !== version) throw new AppError("Your plan changed while the quiz was being created. Please try again.", 409);
  db().prepare("INSERT INTO quizzes(id,profile_id,task_id,payload) VALUES(?,?,?,?)")
    .run(quiz.id, profileId, quiz.taskId, JSON.stringify(quiz));
}

export function submitQuiz<T>(profileId: string, quizId: string, grade: (quiz: PrivateQuiz, state: StudentState) => { state: StudentState; result: T }): { state: StudentState; result: T } {
  const database = db();
  database.exec("BEGIN IMMEDIATE");
  try {
    const row = database.prepare("SELECT payload, submitted FROM quizzes WHERE id = ? AND profile_id = ?")
      .get(quizId, profileId) as { payload: string; submitted: number } | undefined;
    if (!row) throw new AppError("Quiz not found for this profile.", 404);
    if (row.submitted) throw new AppError("This quiz has already been submitted.", 409);
    const previous = getState(profileId);
    const outcome = grade(JSON.parse(row.payload), previous);
    outcome.state.version = previous.version + 1;
    database.prepare("UPDATE profiles SET state = ? WHERE id = ?").run(JSON.stringify(outcome.state), profileId);
    database.prepare("UPDATE quizzes SET submitted = 1 WHERE id = ?").run(quizId);
    database.exec("COMMIT");
    return outcome;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function countAiAction(profileId: string): void {
  const day = new Date().toISOString().slice(0, 10);
  const result = db().prepare(`INSERT INTO ai_usage(profile_id,day,count) VALUES(?,?,1)
    ON CONFLICT(profile_id,day) DO UPDATE SET count = count + 1 WHERE count < 60 RETURNING count`)
    .get(profileId, day);
  if (!result) throw new AppError("This local profile has reached its 60 AI actions for today. Try again tomorrow; manual planning is still available.", 429);
}
