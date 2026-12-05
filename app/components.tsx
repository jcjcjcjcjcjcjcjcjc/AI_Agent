"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, BookOpen, Check, CheckCircle2, ChevronDown, ExternalLink, FileText, Info, LoaderCircle, Plus, Search, Sparkles, Trash2, Upload, X } from "lucide-react";
import { COMMON_COURSE_CODES, type Course, type Quiz, type QuizResult, type ResearchResult, type Source, type StudentState, type StudyTask, type Topic } from "@/lib/types";
import GroundingEvidence, { type GroundingEvidenceData } from "./GroundingEvidence";

export async function api<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    credentials: "same-origin",
    cache: "no-store",
    headers: body instanceof FormData || body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `The request could not be completed (${response.status}). Please try again.`);
  if (!data) throw new Error("The server returned an unreadable response. Please try again.");
  return data as T;
}

export function errorText(error: unknown) { return error instanceof Error ? error.message : "Something went wrong. Please try again."; }
export function safeUrl(url: string) { try { const parsed = new URL(url); return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : null; } catch { return null; } }
export function pacificDay() { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
export function addDays(date: string, days: number) { const value = new Date(`${date}T12:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10); }
export function dateLabel(date: string, options: Intl.DateTimeFormatOptions = { month: "long", day: "numeric" }) { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`)); }
export function pacificInput(value: string) {
  if (!value) return "";
  if (!/(Z|[+-]\d\d:\d\d)$/i.test(value)) return value.slice(0, 16);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
export function examLabel(value: string) { const local = pacificInput(value); if (!local) return "Time not confirmed"; const [day, time] = local.split("T"); return `${dateLabel(day, { month: "short", day: "numeric", weekday: "short" })} · ${time} PT`; }
export function duration(minutes: number) { const h = Math.floor(minutes / 60), m = minutes % 60; return [h ? `${h}h` : "", m ? `${m}m` : ""].filter(Boolean).join(" ") || "0m"; }
export function blankCourse(): Course { return { id: crypto.randomUUID(), code: "", name: "", instructor: "", examStatus: "unknown", examAt: "", examSources: [], syllabusSources: [], syllabusText: "", topics: [], confirmed: false, missing: [], conflicts: [] }; }

export function Spinner({ label = "Working…" }: { label?: string }) { return <span className="inline-loading"><LoaderCircle size={16} className="spin" aria-hidden="true" />{label}</span>; }
export function Sources({ sources, title = "Sources" }: { sources: Source[]; title?: string }) {
  if (!sources.length) return null;
  return <details className="sources"><summary>{title} ({sources.length})</summary><ul>{sources.map((source, index) => { const url = safeUrl(source.url); return <li key={`${source.id}-${index}`}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{source.title || source.url}<ExternalLink size={12} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a> : <span>{source.title} — link unavailable</span>}</li>; })}</ul></details>;
}

export function Steps({ step }: { step: 1 | 2 | 3 }) {
  return <ol className="steps" aria-label="Plan setup progress">{["Courses", "Preferences", "Plan"].map((name, i) => <li key={name} className={i + 1 === step ? "current" : i + 1 < step ? "done" : ""} aria-current={i + 1 === step ? "step" : undefined}><span className="step-index">{i + 1 < step ? <Check size={13} aria-hidden="true" /> : `0${i + 1}`}</span><span>{name}</span>{i < 2 && <ArrowRight size={14} className="step-arrow" aria-hidden="true" />}</li>)}</ol>;
}

export function CourseEditor({ initial, configured, onSave, onCancel, locked }: { initial: Course; configured: boolean; onSave: (course: Course) => Promise<void>; onCancel: () => void; locked: boolean }) {
  const [course, setCourse] = useState<Course>({ ...initial, examAt: pacificInput(initial.examAt), confirmed: false });
  const [instructors, setInstructors] = useState<string[]>([]);
  const [instructorSources, setInstructorSources] = useState<Source[]>([]);
  const [customInstructor, setCustomInstructor] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [trace, setTrace] = useState<string[]>([]);
  const [evidence, setEvidence] = useState<GroundingEvidenceData | null>(null);
  const [manualTopics, setManualTopics] = useState("");
  const [verified, setVerified] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const errorPanel = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (error) errorPanel.current?.focus(); }, [error]);
  const disabled = Boolean(busy) || locked;
  function change(patch: Partial<Course>) { setCourse((old) => ({ ...old, ...patch, confirmed: false })); setVerified(false); }
  async function run(action: string, work: (signal: AbortSignal) => Promise<void>) {
    if (request.current || disabled) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(action); setError("");
    try { await work(controller.signal); } catch (err) { if (!controller.signal.aborted) setError(errorText(err)); }
    finally { request.current = null; if (!controller.signal.aborted) setBusy(""); }
  }
  function topicChange(id: string, patch: Partial<Topic>) { change({ topics: course.topics.map((topic) => topic.id === id ? { ...topic, ...patch } : topic) }); }
  async function discover() {
    await run("instructors", async (signal) => {
      const data = await api<{ instructors: string[]; sources: Source[]; notice?: string } & GroundingEvidenceData>("/api/instructors", { code: course.code.trim() }, undefined, signal);
      setInstructors(data.instructors); setInstructorSources(data.sources); setEvidence(data);
      setCustomInstructor(!data.instructors.length || Boolean(course.instructor && !data.instructors.includes(course.instructor)));
      setNotice(data.notice || (data.instructors.length ? "Choose your instructor." : "No verified instructor found; enter the name from your syllabus."));
    });
  }
  async function research() {
    setTrace([]);
    await run("research", async (signal) => {
      const data = await api<ResearchResult & GroundingEvidenceData>("/api/research", { code: course.code.trim(), instructor: course.instructor.trim() }, undefined, signal);
      setEvidence(data);
      setCourse({ ...data.course, id: initial.id, examAt: pacificInput(data.course.examAt), confirmed: false });
      setVerified(false); setTrace(data.trace); setNotice("Research complete. Review the findings below.");
    });
  }
  async function upload(file: File | undefined) {
    if (!file) return;
    if (!/\.(pdf|txt)$/i.test(file.name) || file.size > 5 * 1024 * 1024) { setError("Choose a PDF or TXT syllabus no larger than 5 MB."); return; }
    await run("upload", async (signal) => {
      const form = new FormData(); form.append("file", file);
      const data = await api<{ text: string; filename: string }>("/api/syllabus", form, undefined, signal);
      change({ syllabusText: data.text }); setNotice(`Imported ${data.filename}.`);
    });
  }
  async function extract() {
    await run("topics", async (signal) => {
      const data = await api<{ topics: Topic[]; sources: Source[] }>("/api/topics", { course }, undefined, signal);
      const all = [...course.syllabusSources, ...data.sources];
      change({ topics: data.topics, syllabusSources: all.filter((source, i) => all.findIndex((other) => other.url === source.url) === i) });
      setNotice("Topics updated. Review the titles and minutes.");
    });
  }
  function addTopics() {
    const titles = manualTopics.split("\n").map((title) => title.trim()).filter(Boolean);
    if (!titles.length) return;
    change({ topics: [...course.topics, ...titles.map((title): Topic => ({ id: crypto.randomUUID(), title, description: "", minutes: 60, resources: [] }))] });
    setManualTopics("");
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!verified) { setError("Please explicitly confirm the course, exam, syllabus, and topics before saving."); return; }
    if (!course.code.trim() || !course.instructor.trim()) { setError("Enter a course code and instructor."); return; }
    if (course.syllabusText.length > 60000) { setError("The syllabus exceeds 60,000 characters. Keep the relevant syllabus and exam scope; your text has not been truncated."); return; }
    if (course.examStatus === "unknown") { setError("Resolve the final exam status before confirming this course."); return; }
    if (course.examStatus === "scheduled" && (!course.examAt || !course.topics.length)) { setError("Add a Pacific final date and time and at least one reviewed topic."); return; }
    if (course.topics.some((topic) => !topic.title.trim() || !Number.isFinite(topic.minutes) || !Number.isInteger(topic.minutes) || topic.minutes < 15 || topic.minutes > 600)) { setError("Every topic needs a title and an estimated study time of 15–600 whole minutes."); return; }
    await run("save", async () => { await onSave({ ...course, code: course.code.trim(), instructor: course.instructor.trim(), confirmed: true }); });
  }
  return <section className="panel course-editor" aria-labelledby="editor-heading">
    <div className="panel-heading"><h2 id="editor-heading">{initial.code ? "Edit course" : "Add course"}</h2><button type="button" className="icon-button" aria-label="Close course editor" onClick={onCancel} disabled={Boolean(busy)}><X size={19} /></button></div>
    <form onSubmit={save}>
      {error && <div ref={errorPanel} tabIndex={-1} className="callout error" role="alert"><Info size={17} /><p>{error}</p></div>}
      {notice && <p className="form-notice" role="status">{notice}</p>}
      <fieldset disabled={disabled} className="borderless-fieldset">
        <div className="editor-section">
          <div className="section-intro"><span className="section-number">01</span><div><h3>Find your course</h3><p>Fall 2026 · University of California, Berkeley</p></div></div>
          <div className="form-grid">
            <div className="field"><label htmlFor="course-code">Course code</label><input id="course-code" minLength={2} maxLength={60} list="course-suggestions" placeholder="e.g. COMPSCI 61A" value={course.code} onChange={(e) => { change({ code: e.target.value }); setInstructors([]); setInstructorSources([]); setEvidence(null); setCustomInstructor(true); }} required autoComplete="off" aria-describedby="code-hint" /><datalist id="course-suggestions">{COMMON_COURSE_CODES.map((code) => <option key={code} value={code} />)}</datalist><span className="field-hint" id="code-hint">Common identifiers only — not verified Fall 2026 offerings.</span></div>
            <div className="field"><label htmlFor={customInstructor ? "instructor-manual" : "instructor-select"}>Instructor</label>{instructors.length > 0 && <select id="instructor-select" aria-label="Discovered instructor" value={customInstructor ? "__manual" : course.instructor} onChange={(e) => { if (e.target.value === "__manual") { setCustomInstructor(true); change({ instructor: "" }); } else { setCustomInstructor(false); change({ instructor: e.target.value }); } }}><option value="">Select an instructor</option>{instructors.map((name) => <option key={name} value={name}>{name}</option>)}<option value="__manual">Enter instructor manually…</option></select>}{customInstructor && <input id="instructor-manual" maxLength={160} placeholder="Name from your syllabus" value={course.instructor} onChange={(e) => change({ instructor: e.target.value })} required />}</div>
          </div>
          <div className="button-row"><button className="button secondary" type="button" onClick={discover} disabled={!configured || !course.code.trim()}>{busy === "instructors" ? <Spinner label="Finding instructors…" /> : <><Search size={16} />Find instructors</>}</button><button className="button primary" type="button" onClick={research} disabled={!configured || !course.code.trim() || !course.instructor.trim()}>{busy === "research" ? <Spinner label="Researching…" /> : <><Sparkles size={16} />Deep research</>}</button></div>
          {!configured && <div className="callout"><Info size={17} /><p>Gemini is unavailable. Enter details manually; AI research and quizzes are disabled.</p></div>}
          <p className="field-hint">AI sends queries and syllabus material to Google; only share permitted material. Search and model usage may incur charges.</p>
          <Sources sources={instructorSources} title="Instructor discovery sources" />
          <GroundingEvidence evidence={evidence} />
          {busy === "research" && <div className="research-loading" role="status"><Spinner label="Checking sources · up to 3 minutes" /><p>Two search passes aim for 4+ supported topics; evidence may be incomplete.</p></div>}
          {trace.length > 0 && <details className="trace"><summary>Research notes <ChevronDown size={14} /></summary><ol>{trace.map((line, i) => <li key={i}>{line}</li>)}</ol></details>}
        </div>
        <div className="editor-section">
          <div className="section-intro"><span className="section-number">02</span><h3>Final exam</h3></div>
          <div className="field"><label htmlFor="course-name">Course title <span className="optional">(optional)</span></label><input id="course-name" maxLength={200} value={course.name} onChange={(e) => change({ name: e.target.value })} placeholder="Title from the course catalog or syllabus" /></div>
          <div className="form-grid"><div className="field"><label htmlFor="exam-status">Final exam status</label><select id="exam-status" value={course.examStatus} onChange={(e) => change({ examStatus: e.target.value as Course["examStatus"] })}><option value="unknown">Unknown — needs verification</option><option value="scheduled">Scheduled final exam</option><option value="none">No final exam</option></select></div>{course.examStatus === "scheduled" && <div className="field"><label htmlFor="exam-at">Final date & time <span className="optional">(Pacific)</span></label><input id="exam-at" type="datetime-local" min="2026-08-01T00:00" max="2026-12-31T23:59" step="60" value={course.examAt} onChange={(e) => change({ examAt: e.target.value })} required /></div>}</div>
          {course.examStatus === "none" && <div className="callout"><Info size={17} /><p>Excluded from the finals study plan.</p></div>}
          {course.examStatus === "unknown" && <p className="field-hint warning-text">Verify the final exam status before saving.</p>}
          {(course.missing.length > 0 || course.conflicts.length > 0) && <div className="callout warning"><Info size={17} /><div><strong>Verify missing or conflicting facts</strong><ul>{[...course.missing, ...course.conflicts].map((item, i) => <li key={i}>{item}</li>)}</ul></div></div>}
          <Sources sources={course.examSources} title="Exam citations" />
          {!course.examSources.length && <p className="field-hint">No exam sources. Check your instructor or syllabus.</p>}
        </div>
        <div className="editor-section">
          <div className="section-intro"><span className="section-number">03</span><h3>Syllabus & topics</h3></div>
          <div className="upload-row"><FileText size={22} /><div><strong>Import syllabus</strong><span>PDF / TXT · 5 MB max · replaces text below</span></div><input ref={fileInput} className="sr-only" type="file" accept=".pdf,.txt,application/pdf,text/plain" aria-label="Upload syllabus PDF or TXT" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} tabIndex={-1} /><button type="button" className="button secondary small" onClick={() => fileInput.current?.click()}>{busy === "upload" ? <Spinner label="Importing…" /> : <><Upload size={15} />Upload syllabus</>}</button></div>
          <div className="field"><label htmlFor="syllabus">Syllabus text</label><textarea id="syllabus" rows={5} value={course.syllabusText} onChange={(e) => change({ syllabusText: e.target.value })} placeholder="Paste your syllabus or exam topic list here. Do not include sensitive personal information." /></div>
          <div className="button-row"><button type="button" className="button secondary" onClick={extract} disabled={!configured || (!course.syllabusText.trim() && !course.syllabusSources.length)}>{busy === "topics" ? <Spinner label="Extracting topics…" /> : <><Sparkles size={15} />{course.topics.length ? "Re-extract study topics" : "Extract study topics"}</>}</button><span className="field-hint">Re-extracting replaces all topics.</span></div>
          <Sources sources={course.syllabusSources} title="Syllabus & topic citations" />
          <div className="topics-heading"><h4>Study topics <span className="count">{course.topics.length}</span></h4><span className="field-hint">Editable time estimates</span></div>
          {course.topics.length ? <div className="topic-editor-list">{course.topics.map((topic, index) => <div className="topic-edit" key={topic.id}><div className="topic-edit-top"><span className="topic-index">{String(index + 1).padStart(2, "0")}</span><div className="field"><label htmlFor={`topic-${topic.id}`}>Topic title</label><input id={`topic-${topic.id}`} value={topic.title} required onChange={(e) => topicChange(topic.id, { title: e.target.value })} /></div><div className="field minutes-field"><label htmlFor={`minutes-${topic.id}`}>Minutes</label><input id={`minutes-${topic.id}`} type="number" min="15" max="600" step="1" required value={topic.minutes || ""} onChange={(e) => topicChange(topic.id, { minutes: Number(e.target.value) })} /></div><button className="icon-button danger" type="button" aria-label={`Remove topic ${topic.title || index + 1}`} onClick={() => change({ topics: course.topics.filter((item) => item.id !== topic.id) })}><Trash2 size={16} /></button></div><details className="topic-description"><summary>Notes & resources{topic.resources.length > 0 ? ` (${topic.resources.length})` : ""}</summary><div className="field"><label htmlFor={`description-${topic.id}`}>Scope / notes <span className="optional">(optional)</span></label><textarea id={`description-${topic.id}`} rows={2} value={topic.description} onChange={(e) => topicChange(topic.id, { description: e.target.value })} /></div>{topic.resources.length > 0 && <ResourceLinks topic={topic} />}</details></div>)}</div> : <div className="empty-inline"><BookOpen size={19} /><p>No topics yet.</p></div>}
          <div className="field manual-topics"><label htmlFor="manual-topics">Add topics manually <span className="optional">(one per line)</span></label><textarea id="manual-topics" rows={3} placeholder="Enter only topics from your course materials" value={manualTopics} onChange={(e) => setManualTopics(e.target.value)} /><span className="field-hint">60 minutes per topic; editable above.</span></div><button type="button" className="button secondary small" disabled={!manualTopics.trim()} onClick={addTopics}><Plus size={15} />Add topics</button>
        </div>
        <div className="confirmation-box"><label className="check-label"><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />I checked the sources for Fall 2026 and my section, and confirm the instructor, final details, syllabus, topics, and time estimates.</label></div>
      </fieldset>
      <div className="editor-footer"><button type="button" className="button ghost" onClick={onCancel} disabled={disabled}>Cancel</button><button type="submit" className="button primary" disabled={disabled || !verified || course.examStatus === "unknown"}>{busy === "save" ? <Spinner label="Saving course…" /> : <><Check size={16} />Save course</>}</button></div>
    </form>
  </section>;
}

export function Rhythm({ state, busy, onBack, onGenerate }: { state: StudentState; busy: boolean; onBack: () => void; onGenerate: (hours: number, order: string[]) => void }) {
  const eligible = state.courses.filter((course) => course.confirmed && course.examStatus === "scheduled");
  const [hours, setHours] = useState(state.hoursPerDay);
  const [order, setOrder] = useState(() => [...state.confidenceOrder.filter((id) => eligible.some((course) => course.id === id)), ...eligible.filter((course) => !state.confidenceOrder.includes(course.id)).map((course) => course.id)]);
  function move(index: number, direction: number) { setOrder((old) => { const next = [...old]; [next[index], next[index + direction]] = [next[index + direction], next[index]]; return next; }); }
  const ready = eligible.length > 0 && state.courses.every((course) => course.confirmed && course.examStatus !== "unknown");
  return <section className="panel rhythm-panel">
    <div className="rhythm-content"><section><div className="section-intro"><span className="section-number">01</span><h3>Daily study hours</h3></div><div className="hours-display"><strong>{hours}</strong><span>hours / day</span></div><label className="sr-only" htmlFor="hours">Daily availability in hours</label><input id="hours" className="hours-range" type="range" min="0.5" max="9" step="0.5" value={hours} disabled={busy} onChange={(e) => setHours(Number(e.target.value))} aria-valuetext={`${hours} hours per day`} /><div className="range-labels"><span>30 minutes</span><span>9 hours</span></div></section>
    <section className="confidence-section"><div className="section-intro"><span className="section-number">02</span><div><h3>Course confidence</h3><p>Least to most confident. Use arrows to reorder.</p></div></div><div className="rank-label">LEAST CONFIDENT · MORE ATTENTION</div><ol className="confidence-list">{order.map((id, index) => { const course = eligible.find((item) => item.id === id); if (!course) return null; return <li key={id}><span className="rank-index">{index + 1}</span><div><strong>{course.code}</strong><span>{course.name || course.instructor}</span></div><div className="rank-controls"><button type="button" className="icon-button" disabled={busy || Boolean(state.plan) || index === 0} onClick={() => move(index, -1)} aria-label={`Move ${course.code} up toward least confident`}><ArrowUp size={17} /></button><button type="button" className="icon-button" disabled={busy || Boolean(state.plan) || index === order.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${course.code} down toward most confident`}><ArrowDown size={17} /></button></div></li>; })}</ol><div className="rank-label bottom">MOST CONFIDENT</div><p className="sr-only" aria-live="polite">Current order: {order.map((id) => eligible.find((c) => c.id === id)?.code).join(", ")}.</p></section>
    <div className="callout"><Info size={17} /><p>{state.plan ? "Confidence order is fixed. Changing hours preserves progress and adjustment counts." : "Starts tomorrow, Pacific time, for confirmed finals. Any workload that won’t fit stays visible."}</p></div>{!ready && <div className="callout warning"><Info size={17} /><p>Confirm every course and add at least one scheduled final before generating a plan.</p></div>}</div>
    <div className="editor-footer"><button type="button" className="button ghost" onClick={onBack} disabled={busy}><ArrowLeft size={16} />{state.plan ? "Back to plan" : "Back to courses"}</button><button type="button" className="button primary" onClick={() => onGenerate(hours, [...order, ...state.courses.filter((course) => !order.includes(course.id)).map((course) => course.id)])} disabled={busy || !ready}>{busy ? <Spinner label="Building your schedule…" /> : <>{state.plan ? "Update & rebalance" : "Build my study plan"}<ArrowRight size={16} /></>}</button></div>
  </section>;
}

export function ResourceLinks({ topic }: { topic: Topic }) {
  return <div className="resource-links">{topic.resources.map((resource, index) => { const url = safeUrl(resource.url); return url ? <a key={index} href={url} target="_blank" rel="noopener noreferrer"><FileText size={13} /><span>{resource.title}<small>{resource.type.replace("-", " ")}</small></span><ExternalLink size={12} /><span className="sr-only"> (opens in a new tab)</span></a> : null; })}</div>;
}

export function TaskCard({ task, course, busy, today, onQuiz, onDefer }: { task: StudyTask; course?: Course; busy: string; today: string; onQuiz: (task: StudyTask) => void; onDefer: (task: StudyTask) => void }) {
  const completed = task.status === "completed";
  const overdue = !completed && (task.status === "overdue" || Boolean(task.date && task.date < today));
  const topic = course?.topics.find((item) => item.id === task.topicId);
  return <article className={`task-card ${completed ? "is-completed" : ""}`}><div className="task-meta"><span className="course-label">{course?.code || "Course"}</span><span>{duration(task.minutes)}{task.date && task.startTime ? ` · ${task.startTime} PT` : ""}</span></div><div className="task-title-row"><h4>{task.title}</h4>{completed && (task.quizPassed === false ? <Info size={18} aria-label="Check attempted; revision needed" /> : <CheckCircle2 size={18} aria-label="Completed" />)}</div><div className="task-badges"><span className={`badge ${task.kind === "revision" ? "gold" : "neutral"}`}>{task.kind === "learn" ? "Learn" : task.kind === "practice" ? "Practice" : "Revision"}</span>{completed && <span className={`badge ${task.quizPassed === false ? "warning" : "success"}`}>{task.quizPassed === false ? "Check attempted · revision needed" : task.quizPassed ? "Quiz passed" : "Completed"}</span>}{overdue && <span className="badge warning">Overdue{task.date ? ` · ${dateLabel(task.date, { month: "short", day: "numeric" })}` : ""}</span>}{!task.date && <span className="badge warning">Unscheduled</span>}</div><p className="task-instructions">{task.instructions}</p>{topic && topic.resources.length > 0 && <details className="task-resources"><summary><BookOpen size={14} />Study resources ({topic.resources.length})<ChevronDown size={13} /></summary><ResourceLinks topic={topic} /></details>}{!completed && <div className="task-actions"><button type="button" className="button secondary small" onClick={() => onQuiz(task)} disabled={Boolean(busy)}>{busy === `quiz:${task.id}` ? <Spinner label="Preparing quiz…" /> : <>Check understanding<ArrowRight size={14} /></>}</button><button type="button" className="text-button" onClick={() => onDefer(task)} disabled={Boolean(busy) || task.deferrals >= 3} title={task.deferrals >= 3 ? "Maximum of three deferrals reached" : "Ask the planner to move this task"}>{busy === `defer:${task.id}` ? "Moving…" : `Defer (${task.deferrals}/3)`}</button></div>}</article>;
}

export function QuizDialog({ quiz, result, busy, error, onSubmit, onClose }: { quiz: Quiz; result: QuizResult | null; busy: boolean; error: string; onSubmit: (answers: number[]) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [answers, setAnswers] = useState<number[]>(() => Array(quiz.questions.length).fill(-1));
  useEffect(() => { const node = dialog.current; node?.showModal(); return () => node?.close(); }, []);
  const validQuiz = quiz.questions.length === 3;
  return <dialog ref={dialog} className="quiz-dialog" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} aria-labelledby="quiz-title"><div className="dialog-heading"><div><h2 id="quiz-title">{result ? "Quiz results" : "Practice quiz"}</h2></div><button className="icon-button" type="button" onClick={onClose} disabled={busy} aria-label="Close quiz"><X size={19} /></button></div><div className="dialog-body">{result ? <><div className={`quiz-result ${result.passed ? "passed" : ""}`}><strong>{result.score}<span> / {result.total}</span></strong><div><h3>{result.passed ? "Task complete" : "Revision needed"}</h3><p>{result.message}</p></div></div><div className="quiz-feedback">{quiz.questions.map((question, index) => { const feedback = result.feedback.find((item) => item.questionId === question.id); return <section key={question.id}><div className="feedback-heading"><span className={`badge ${feedback?.correct ? "success" : "warning"}`}>{feedback?.correct ? "Correct" : "Review"}</span><h3>{index + 1}. {question.prompt}</h3></div><p>Your answer: {question.options[answers[index]]}</p>{feedback && <><p><strong>Correct answer:</strong> {question.options[feedback.correctIndex]}</p><p>{feedback.explanation}</p></>}</section>; })}</div></> : <><p className="dialog-intro">Answer all 3 questions. Missed checks add revision work.</p>{!validQuiz ? <div role="alert" className="callout error">The server did not return a three-question quiz. Close this dialog and try again.</div> : <form id="quiz-form" onSubmit={(event) => { event.preventDefault(); if (answers.every((answer) => answer >= 0)) onSubmit(answers); }}>{quiz.questions.map((question, index) => <fieldset className="quiz-question" key={question.id} disabled={busy}><legend><span>{String(index + 1).padStart(2, "0")}</span>{question.prompt}</legend>{question.options.map((option, choice) => <label key={choice} className={`quiz-option ${answers[index] === choice ? "selected" : ""}`}><input type="radio" name={`question-${question.id}`} value={choice} checked={answers[index] === choice} onChange={() => setAnswers((old) => old.map((answer, i) => i === index ? choice : answer))} required /><span>{option}</span></label>)}</fieldset>)}</form>}</>}
      <p className="field-hint">AI practice, not official exam questions or proof of mastery. Check explanations against course materials.</p><Sources sources={quiz.sources} title="Course context sources" />{error && <div className="callout error" role="alert"><Info size={17} /><p>{error}</p></div>}</div><div className="dialog-footer">{result ? <button className="button primary" type="button" onClick={onClose}>Back to my plan<ArrowRight size={16} /></button> : <><span className="field-hint">{answers.filter((answer) => answer >= 0).length} of 3 answered</span><button className="button primary" type="submit" form="quiz-form" disabled={busy || !validQuiz || answers.some((answer) => answer < 0)}>{busy ? <Spinner label="Checking answers…" /> : "Submit answers"}</button></>}</div></dialog>;
}
