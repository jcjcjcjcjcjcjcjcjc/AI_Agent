import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { extractText } from "unpdf";
import { AppError } from "@/lib/errors";
import { calendarFile } from "@/lib/calendar";
import { createQuiz, discoverInstructors, extractTopics, geminiConfigured, researchCourse } from "@/lib/gemini";
import { buildPlan, completeWithQuiz, deferTask, getNotices, rebalancePlan, visibleState } from "@/lib/planner";
import { countAiAction, endSession, getState, resolveSession, saveQuiz, startSession, submitQuiz, updateState } from "@/lib/store";
import { courseQuerySchema, courseSchema, emailSchema, hoursSchema } from "@/lib/validation";
import type { Bootstrap } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 240;
const COOKIE = "bearplan_session";
const activeAi = new Set<string>();

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function bytes(request: NextRequest, max: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length") || 0) > max) throw new AppError("Uploaded content is too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) {
      await reader.cancel();
      throw new AppError("Uploaded content is too large.", 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function payload(request: NextRequest): Promise<unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(await bytes(request, 600000)));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("Please send valid JSON.");
  }
}

function bootstrap(profile: { id: string; email: string } | null): Bootstrap {
  const state = profile ? getState(profile.id) : null;
  return {
    profile: profile ? { email: profile.email, name: profile.email.split("@")[0] } : null,
    geminiConfigured: geminiConfigured(), state: state ? visibleState(state) : null,
    notices: state ? getNotices(state) : [],
  };
}

async function runAi<T>(profileId: string, action: () => Promise<T>): Promise<T> {
  if (!geminiConfigured()) throw new AppError("Gemini is not configured. Set GEMINI_API_KEY in .env.local and restart the server. Manual course entry and planning still work.", 503);
  if (activeAi.has(profileId)) throw new AppError("An AI request is already running for this profile. Please wait for it to finish.", 429);
  countAiAction(profileId);
  activeAi.add(profileId);
  try { return await action(); } finally { activeAi.delete(profileId); }
}

async function handle(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  try {
    const url = new URL(request.url);
    // NextRequest normalizes 127.0.0.1 to localhost; compare Origin to the actual Host.
    const externalUrl = new URL(`${url.protocol}//${request.headers.get("host") || url.host}`);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(externalUrl.hostname)) throw new AppError("This password-free prototype accepts local connections only.", 403);
    const origin = request.headers.get("origin");
    if ((origin && origin !== externalUrl.origin) || request.headers.get("sec-fetch-site") === "cross-site") throw new AppError("Cross-site requests are not allowed.", 403);
    const route = (await context.params).path.join("/");
    const token = request.cookies.get(COOKIE)?.value;
    const profile = resolveSession(token);

    if (route === "session") {
      if (request.method === "GET") return json(bootstrap(profile));
      if (request.method === "POST") {
        const { email } = z.object({ email: emailSchema }).parse(await payload(request));
        const { token: fresh, profileId } = startSession(email);
        if (token) endSession(token);
        const response = json(bootstrap({ id: profileId, email }));
        response.cookies.set(COOKIE, fresh, { httpOnly: true, sameSite: "strict", secure: url.protocol === "https:", path: "/", maxAge: 14 * 86400 });
        return response;
      }
      if (request.method === "DELETE") {
        endSession(token);
        const response = json({ ok: true });
        response.cookies.delete(COOKIE);
        return response;
      }
    }
    if (!profile) throw new AppError("Select your local Berkeley profile first.", 401);
    if (request.method === "GET" && route === "state") return json(bootstrap(profile));
    if (request.method === "GET" && route === "calendar") {
      return new NextResponse(calendarFile(getState(profile.id)), { headers: {
        "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": "attachment; filename=berkeley-finals-fall-2026.ics", "Cache-Control": "no-store",
      } });
    }
    if (request.method !== "POST") throw new AppError("Route not found.", 404);
    if (route === "syllabus") {
      const body = await bytes(request, 5 * 1024 * 1024 + 65536);
      const form = await new Response(Buffer.from(body), { headers: { "Content-Type": request.headers.get("content-type") || "" } }).formData();
      const file = form.get("file");
      if (!(file instanceof File) || file.size > 5 * 1024 * 1024) throw new AppError("Upload a PDF or text syllabus of at most 5 MB.");
      const data = new Uint8Array(await file.arrayBuffer());
      let text: string;
      if (file.name.toLowerCase().endsWith(".pdf") && new TextDecoder().decode(data.slice(0, 5)) === "%PDF-") {
        try {
          const result = await extractText(data, { mergePages: true });
          text = result.text;
        } catch { throw new AppError("This PDF could not be read. Paste the syllabus text instead.", 422); }
      } else if (file.name.toLowerCase().endsWith(".txt")) text = new TextDecoder().decode(data);
      else throw new AppError("Only PDF and plain-text syllabi are supported.");
      if (!text.trim()) throw new AppError("No readable text was found. This may be a scanned PDF; paste the syllabus text instead.", 422);
      if (text.length > 60000) throw new AppError("This document is longer than 60,000 characters. Paste the relevant syllabus and exam scope; content has not been truncated.", 422);
      return json({ text, filename: file.name });
    }
    const data = await payload(request);
    if (route === "instructors") {
      const { code } = z.object({ code: z.string().trim().min(2).max(60) }).parse(data);
      return json(await runAi(profile.id, () => discoverInstructors(code)));
    }
    if (route === "research") {
      const { code, instructor } = courseQuerySchema.parse(data);
      return json(await runAi(profile.id, () => researchCourse(code, instructor)));
    }
    if (route === "topics") {
      const { course } = z.object({ course: courseSchema }).parse(data);
      return json(await runAi(profile.id, () => extractTopics(course)));
    }
    if (route === "courses") {
      const { course } = z.object({ course: courseSchema }).parse(data);
      if (new Set(course.topics.map((t) => t.id)).size !== course.topics.length) throw new AppError("Each topic must have a unique identifier.");
      const state = updateState(profile.id, (state) => {
        if (state.plan) throw new AppError("Course definitions are locked after planning so your completed work stays consistent. You can still adjust study hours and reschedule tasks.", 409);
        if (state.courses.some((c) => c.id !== course.id && c.code.toLowerCase() === course.code.toLowerCase())) throw new AppError("This course is already in your plan.", 409);
        const index = state.courses.findIndex((c) => c.id === course.id);
        if (index < 0) {
          if (state.courses.length >= 8) throw new AppError("A plan supports at most 8 courses.");
          state.courses.push(course);
          state.confidenceOrder.push(course.id);
        } else state.courses[index] = course;
        return state;
      });
      return json({ state });
    }
    if (route === "courses/remove") {
      const { courseId } = z.object({ courseId: z.string() }).parse(data);
      return json({ state: updateState(profile.id, (state) => {
        if (state.plan) throw new AppError("Courses are locked after planning to preserve your progress.", 409);
        state.courses = state.courses.filter((c) => c.id !== courseId);
        state.confidenceOrder = state.confidenceOrder.filter((id) => id !== courseId);
        return state;
      }) });
    }
    if (route === "plan") {
      const settings = z.object({ hoursPerDay: hoursSchema, confidenceOrder: z.array(z.string()).max(8) }).parse(data);
      return json({ state: updateState(profile.id, (state) => {
        const ids = state.courses.map((c) => c.id);
        if (state.plan && settings.confidenceOrder.some((id, index) => id !== state.confidenceOrder[index])) throw new AppError("Confidence rankings are fixed for an existing plan to preserve its workload estimates. You can still change daily hours and rebalance.", 409);
        if (settings.confidenceOrder.length !== ids.length || new Set(settings.confidenceOrder).size !== ids.length || settings.confidenceOrder.some((id) => !ids.includes(id))) throw new AppError("Rank each course exactly once, least confident first.");
        return buildPlan({ ...state, ...settings });
      }) });
    }
    if (route === "rebalance") return json({ state: updateState(profile.id, (state) => rebalancePlan(state)), message: "Remaining flexible sessions have been redistributed without resetting any adjustments or completed work." });
    if (route === "tasks/defer") {
      const { taskId } = z.object({ taskId: z.string() }).parse(data);
      return json({ state: updateState(profile.id, (state) => deferTask(state, taskId)), message: "Task moved to the next available study day before its final. You've got this." });
    }
    if (route === "quiz") {
      const { taskId } = z.object({ taskId: z.string() }).parse(data);
      const state = getState(profile.id);
      const task = state.plan?.tasks.find((t) => t.id === taskId);
      if (!task) throw new AppError("Task not found.", 404);
      if (task.status === "completed") throw new AppError("This session is already complete.", 409);
      const course = state.courses.find((c) => c.id === task.courseId)!;
      const privateQuiz = await runAi(profile.id, () => createQuiz(course, task));
      saveQuiz(profile.id, privateQuiz, state.version);
      return json({ id: privateQuiz.id, taskId: privateQuiz.taskId, questions: privateQuiz.questions, sources: privateQuiz.sources });
    }
    if (route === "quiz/submit") {
      const { quizId, answers } = z.object({ quizId: z.string(), answers: z.array(z.number().int().min(0).max(3)).length(3) }).parse(data);
      const outcome = submitQuiz(profile.id, quizId, (quiz, state) => {
        const feedback = quiz.questions.map((q, i) => ({ questionId: q.id, correct: answers[i] === quiz.answers[i].correctIndex, ...quiz.answers[i] }));
        const score = feedback.filter((f) => f.correct).length;
        const passed = score >= 2;
        const completed = completeWithQuiz(state, quiz.taskId, passed);
        return { state: completed.state, result: { passed, score, total: 3, feedback, message: completed.message } };
      });
      return json({ ...outcome.result, state: outcome.state });
    }
    throw new AppError("Route not found.", 404);
  } catch (error) {
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    if (error instanceof z.ZodError) return json({ error: error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") }, 400);
    console.error("BearPlan request failed:", error instanceof Error ? error.name : "Unknown error");
    return json({ error: "The request could not be completed. Your saved plan has not been replaced. Please try again." }, 500);
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
