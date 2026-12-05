"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Bell, BookOpen, CalendarDays, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Download, GraduationCap, Info, LayoutDashboard, LogOut, Plus, RefreshCw, Settings2, ShieldCheck, Sun, Sunrise, Sunset, Trash2, X } from "lucide-react";
import { type Bootstrap, type Course, type Period, type Quiz, type QuizResult, type StudentState, type StudyTask } from "@/lib/types";
import { addDays, api, blankCourse, CourseEditor, dateLabel, duration, errorText, examLabel, pacificDay, pacificInput, QuizDialog, Rhythm, Sources, Spinner, Steps, TaskCard } from "./components";

type View = "today" | "calendar" | "courses";
const PERIODS: { name: Period; Icon: typeof Sun }[] = [
  { name: "Morning", Icon: Sunrise },
  { name: "Afternoon", Icon: Sun },
  { name: "Evening", Icon: Sunset },
];

export default function Home() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [toast, setToast] = useState("");
  const [email, setEmail] = useState("");
  const [view, setView] = useState<View>("today");
  const [busy, setBusy] = useState("");
  const [draft, setDraft] = useState<Course | null>(null);
  const [rhythm, setRhythm] = useState(false);
  const [today, setToday] = useState(pacificDay);
  const [selectedDate, setSelectedDate] = useState(pacificDay);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [quizResult, setQuizResult] = useState<QuizResult | null>(null);
  const [quizError, setQuizError] = useState("");
  const operation = useRef(false);
  const globalError = useRef<HTMLDivElement>(null);
  const epoch = useRef(0);
  const shownNotifications = useRef<Record<string, Set<string>>>({});
  const profileEmail = boot?.profile?.email;
  const state = boot?.state;
  const plan = state?.plan;

  const acceptBootstrap = useCallback((data: Bootstrap) => {
    setBoot((old) => old?.profile?.email === data.profile?.email && old?.state && data.state && old.state.version > data.state.version ? { ...data, state: old.state } : data);
  }, []);
  const acceptState = useCallback((next: StudentState) => {
    setBoot((old) => old?.profile ? { ...old, state: old.state && old.state.version > next.version ? old.state : next } : old);
  }, []);

  const loadSession = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError("");
    try {
      const data = await api<Bootstrap>("/api/session", undefined, undefined, signal);
      if (signal?.aborted) return;
      acceptBootstrap(data); setView(data.state?.plan ? "today" : "courses");
      if (data.profile && !data.state?.courses.length) setDraft(blankCourse());
    } catch (err) { if (!signal?.aborted) setError(errorText(err)); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [acceptBootstrap]);

  useEffect(() => { const controller = new AbortController(); void loadSession(controller.signal); return () => controller.abort(); }, [loadSession]);
  useEffect(() => { if (error && !loading) globalError.current?.focus(); }, [error, loading]);
  useEffect(() => {
    const syncPermission = () => setPermission("Notification" in window ? Notification.permission : "unsupported");
    syncPermission(); window.addEventListener("focus", syncPermission);
    return () => window.removeEventListener("focus", syncPermission);
  }, []);
  useEffect(() => {
    if (!profileEmail) return;
    const controller = new AbortController();
    let inFlight = false;
    async function refresh() {
      setToday(pacificDay());
      if (inFlight || operation.current) return;
      inFlight = true;
      const currentEpoch = epoch.current;
      try {
        const data = await api<Bootstrap>("/api/state", undefined, undefined, controller.signal);
        if (!controller.signal.aborted && currentEpoch === epoch.current) { acceptBootstrap(data); setPollError(""); }
      } catch (err) { if (!controller.signal.aborted) setPollError(`The workspace could not refresh. ${errorText(err)}`); }
      finally { inFlight = false; }
    }
    const timer = window.setInterval(() => { void refresh(); }, 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [profileEmail, acceptBootstrap]);
  useEffect(() => {
    if (!profileEmail || permission !== "granted" || !("Notification" in window) || Notification.permission !== "granted") return;
    const key = `bearplan:notices:${profileEmail}`;
    let seen = shownNotifications.current[profileEmail];
    if (!seen) {
      try { const stored: unknown = JSON.parse(localStorage.getItem(key) || "[]"); seen = new Set(Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : []); }
      catch { seen = new Set<string>(); }
      shownNotifications.current[profileEmail] = seen;
    }
    for (const notice of boot?.notices ?? []) {
      if (seen.has(notice.id)) continue;
      try {
        const notification = new Notification(notice.title, { body: notice.message, tag: `bearplan-${notice.id}` });
        notification.onclick = () => { window.focus(); notification.close(); };
        seen.add(notice.id);
      } catch { /* In-app notices remain available when browser notifications are unsupported. */ }
    }
    try { localStorage.setItem(key, JSON.stringify([...seen])); } catch { /* The in-memory set still avoids repeated notifications this session. */ }
  }, [boot?.notices, profileEmail, permission]);

  async function perform(name: string, job: () => Promise<void>, rethrow = false) {
    if (operation.current) { if (rethrow) throw new Error("Please wait for the current action to finish."); return; }
    operation.current = true; setBusy(name); setError("");
    try { await job(); }
    catch (err) { if (rethrow) throw err; setError(errorText(err)); }
    finally { operation.current = false; setBusy(""); }
  }
  async function openProfile(event: FormEvent) {
    event.preventDefault();
    await perform("profile", async () => {
      const data = await api<Bootstrap>("/api/session", { email: email.trim() });
      epoch.current += 1; acceptBootstrap(data); setView(data.state?.plan ? "today" : "courses");
      setDraft(data.state?.courses.length ? null : blankCourse()); setRhythm(false); setSelectedDate(pacificDay()); setToast(""); setPollError("");
    });
  }
  async function signOut() {
    await perform("signout", async () => {
      await api<{ ok: true }>("/api/session", undefined, "DELETE");
      epoch.current += 1; setBoot((old) => ({ profile: null, geminiConfigured: old?.geminiConfigured ?? false, state: null, notices: [] }));
      setEmail(""); setDraft(null); setRhythm(false); setQuiz(null); setQuizResult(null); setQuizError(""); setToast(""); setPollError(""); setNoticesOpen(false); setSelectedDate(pacificDay());
    });
  }
  function navigate(next: View) {
    if (next !== "courses" && view === "courses" && draft) {
      if (!window.confirm("Leave the course editor? Unsaved course changes will be discarded.")) return;
      setDraft(null);
    }
    setView(next); setRhythm(false); setError(""); if (next === "today") setSelectedDate(today);
  }
  async function saveCourse(course: Course) {
    await perform("course", async () => {
      const data = await api<{ state: StudentState }>("/api/courses", { course });
      acceptState(data.state); setDraft(null); setToast(`${course.code} is reviewed and saved.`);
    }, true);
  }
  async function removeCourse(course: Course) {
    if (!window.confirm(`Remove ${course.code} from this profile? Its course details and topics will be removed.`)) return;
    await perform(`remove:${course.id}`, async () => {
      const data = await api<{ state: StudentState }>("/api/courses/remove", { courseId: course.id });
      acceptState(data.state); setToast(`${course.code} removed.`); if (draft?.id === course.id) setDraft(null);
    });
  }
  async function generate(hoursPerDay: number, confidenceOrder: string[]) {
    await perform("plan", async () => {
      const data = await api<{ state: StudentState }>("/api/plan", { hoursPerDay, confidenceOrder });
      acceptState(data.state); setRhythm(false); setView("calendar"); setSelectedDate(data.state.plan?.startsOn || today);
      setToast(plan ? "Plan updated. Progress preserved." : "Plan ready. Check the schedule and workload warnings.");
    });
  }
  async function rebalance() {
    await perform("rebalance", async () => {
      const data = await api<{ state: StudentState; message: string }>("/api/rebalance", {}); acceptState(data.state); setToast(data.message);
    });
  }
  async function defer(task: StudyTask) {
    await perform(`defer:${task.id}`, async () => {
      const data = await api<{ state: StudentState; message: string }>("/api/tasks/defer", { taskId: task.id }); acceptState(data.state); setToast(data.message);
    });
  }
  async function beginQuiz(task: StudyTask) {
    await perform(`quiz:${task.id}`, async () => { const data = await api<Quiz>("/api/quiz", { taskId: task.id }); setQuiz(data); setQuizResult(null); setQuizError(""); });
  }
  async function submitQuiz(answers: number[]) {
    if (!quiz || operation.current) return;
    operation.current = true; setBusy("quiz-submit"); setQuizError("");
    const currentEpoch = epoch.current;
    try {
      const result = await api<QuizResult>("/api/quiz/submit", { quizId: quiz.id, answers });
      if (currentEpoch !== epoch.current) return;
      acceptState(result.state); setQuizResult(result); setToast(result.message);
    } catch (err) { setQuizError(errorText(err)); }
    finally { operation.current = false; setBusy(""); }
  }
  async function enableNotifications() {
    if (!("Notification" in window)) { setPermission("unsupported"); return; }
    try { const value = await Notification.requestPermission(); setPermission(value); setToast(value === "granted" ? "Reminders enabled while the app is open." : "Browser reminders off. In-app notices remain available."); }
    catch { setToast("Browser reminders unavailable. Use in-app notices."); }
  }

  const scheduled = state?.courses.filter((course) => course.examStatus === "scheduled").sort((a, b) => pacificInput(a.examAt).localeCompare(pacificInput(b.examAt))) ?? [];
  const selected = view === "today" ? today : selectedDate;
  const dayTasks = plan?.tasks.filter((task) => task.date === selected) ?? [];
  const doneToday = plan?.tasks.filter((task) => task.date === today && task.status === "completed").length ?? 0;
  const todayTasks = plan?.tasks.filter((task) => task.date === today) ?? [];
  const completed = plan?.tasks.filter((task) => task.status === "completed").length ?? 0;
  const pendingAttention = plan?.tasks.filter((task) => task.status !== "completed" && (!task.date || task.status === "overdue" || task.date < today)) ?? [];
  const dayMinutes = dayTasks.reduce((total, task) => total + task.minutes, 0);
  const selectedComplete = dayTasks.length > 0 && dayTasks.every((task) => task.status === "completed");
  const nextFinal = scheduled.find((course) => pacificInput(course.examAt).slice(0, 10) >= today);
  const weekDay = new Date(`${selected}T12:00:00Z`).getUTCDay();
  const weekStart = addDays(selected, -((weekDay + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const coursesReady = Boolean(state?.courses.length && state.courses.every((course) => course.confirmed && course.examStatus !== "unknown") && state.courses.some((course) => course.examStatus === "scheduled"));

  function renderTask(task: StudyTask) { return <TaskCard key={task.id} task={task} course={state?.courses.find((course) => course.id === task.courseId)} busy={busy} today={today} onQuiz={beginQuiz} onDefer={defer} />; }

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to main content</a>
    <aside className="sidebar" aria-label="Workspace navigation"><div className="brand"><span className="brand-mark" aria-hidden="true">b<span>.</span></span><div><span className="brand-name">BearPlan</span></div></div><div className="semester-label"><span className="semester-dot" />BERKELEY · FALL 2026</div><nav className="main-nav" aria-label="Main">{([{ id: "today", label: "Today", Icon: LayoutDashboard }, { id: "calendar", label: "Calendar", Icon: CalendarDays }, { id: "courses", label: "Courses", Icon: BookOpen }] as const).map(({ id, label, Icon }) => <button type="button" key={id} className={`nav-item ${view === id ? "active" : ""}`} onClick={() => navigate(id)} aria-current={view === id ? "page" : undefined} disabled={!profileEmail || loading}><Icon size={19} /><span>{label}</span>{id === "courses" && Boolean(state?.courses.length) && <span className="nav-count">{state?.courses.length}</span>}</button>)}</nav><div className="sidebar-bottom"><div className="timezone"><span className="status-dot" />All times in Pacific</div>{profileEmail ? <div className="profile-block"><div className="avatar" aria-hidden="true">{profileEmail.slice(0, 1).toUpperCase()}</div><div className="profile-label"><strong>Local workspace</strong><span title={profileEmail}>{profileEmail}</span></div><button className="icon-button" aria-label="Close local profile" title="Close local profile" onClick={signOut} disabled={Boolean(busy)}><LogOut size={17} /></button></div> : <div className="profile-placeholder"><ShieldCheck size={17} />Email-only local profile</div>}<p className="local-warning">Not authentication: anyone with your email can access this profile. No sensitive data.</p></div></aside>
    <div className="workspace"><header className="topbar"><div className="breadcrumb"><span>My workspace</span><span>/</span><strong>{!profileEmail ? "Welcome" : rhythm ? "Study preferences" : view === "today" ? "Today" : view === "calendar" ? "Calendar" : "Courses"}</strong></div><div className="topbar-right"><span className="term-tag">FALL ’26</span>{profileEmail && <button type="button" className={`notification-button ${noticesOpen ? "selected" : ""}`} onClick={() => setNoticesOpen((open) => !open)} aria-label={`Notices, ${boot?.notices.length ?? 0} available`} aria-expanded={noticesOpen} aria-controls="notice-center"><Bell size={18} />{Boolean(boot?.notices.length) && <span className="notification-dot" />}</button>}</div></header>
      <main id="main-content" className="main-content" tabIndex={-1}>
        {loading ? <div className="loading-workspace" role="status"><span className="brand-mark" aria-hidden="true">b<span>.</span></span><h1>BearPlan</h1><Spinner label="Opening workspace…" /></div> : <>
          {error && <div ref={globalError} tabIndex={-1} className="global-alert error" role="alert"><Info size={18} /><p>{error}</p><button className="icon-button" onClick={() => setError("")} aria-label="Dismiss error"><X size={16} /></button></div>}
          {toast && <div className="global-alert success" role="status"><CheckCircle2 size={18} /><p>{toast}</p><button className="icon-button" onClick={() => setToast("")} aria-label="Dismiss message"><X size={16} /></button></div>}
          {pollError && <div className="global-alert warning" role="status"><Info size={18} /><p>{pollError} We’ll retry automatically in 30 seconds.</p></div>}
          {profileEmail && noticesOpen && <section className="panel notice-center" id="notice-center" aria-labelledby="notices-title"><div className="panel-heading"><h2 id="notices-title">Notices</h2><button className="icon-button" aria-label="Close notices" onClick={() => setNoticesOpen(false)}><X size={18} /></button></div><div className="notice-settings"><div><p>Browser reminders require the app to stay open. No email reminders.</p></div><button className="button secondary small" onClick={enableNotifications} disabled={permission === "granted" || permission === "unsupported" || permission === "denied"}><Bell size={15} />{permission === "granted" ? "Browser reminders enabled" : permission === "denied" ? "Blocked in browser settings" : permission === "unsupported" ? "Browser not supported" : "Enable browser reminders"}</button></div>{permission === "denied" && <p className="field-hint notification-help">To enable notifications, change this site’s permission in your browser settings.</p>}{boot?.notices.length ? <ul className="notice-list">{boot.notices.map((notice) => <li key={notice.id}><span className={`notice-symbol ${notice.kind}`}><Bell size={16} /></span><div><h3>{notice.title}</h3><p>{notice.message}</p></div></li>)}</ul> : <div className="empty-inline"><CheckCircle2 size={19} /><p>No notices.</p></div>}</section>}
          {!boot ? <div className="panel empty-state"><Info size={28} /><h1>Workspace unavailable</h1><p>Check that the app server is running.</p><button className="button primary" onClick={() => void loadSession()}>Retry connection<RefreshCw size={16} /></button></div> : !profileEmail ? <div className="welcome-screen"><Steps step={1} /><div className="welcome-heading"><h1>Welcome</h1></div><div className="welcome-grid"><section className="panel profile-card"><h2>Open workspace</h2><p>Create or reopen a local profile with your email.</p><form onSubmit={openProfile}><div className="field"><label htmlFor="profile-email">Berkeley email address</label><input id="profile-email" type="email" autoComplete="email" placeholder="you@berkeley.edu" value={email} onChange={(event) => setEmail(event.target.value)} required disabled={Boolean(busy)} aria-describedby="profile-privacy" /></div><button type="submit" className="button primary full-width" disabled={Boolean(busy) || !email.trim()}>{busy === "profile" ? <Spinner label="Opening profile…" /> : <>Open my workspace<ArrowRight size={17} /></>}</button></form><div className="privacy-note" id="profile-privacy"><ShieldCheck size={17} /><p><strong>Email-only profile, not authentication.</strong> Anyone with your email can access this host-stored data. No sensitive information.</p></div></section></div><p className="independence-note">An independent study tool. Not affiliated with or endorsed by UC Berkeley.</p></div> : !state ? <div className="panel empty-state"><Info size={28} /><h1>Workspace unavailable</h1><p>Close and reopen this profile to retry.</p><button className="button primary" disabled={Boolean(busy)} onClick={signOut}>Close profile</button></div> : <>
            {!plan && <Steps step={rhythm ? 2 : 1} />}
            {rhythm ? <><div className="page-heading"><h1>Study preferences</h1></div><Rhythm key={`${profileEmail}-${plan?.id ?? "new"}`} state={state} busy={Boolean(busy)} onBack={() => setRhythm(false)} onGenerate={generate} /></> : view === "courses" ? <>
              <div className="page-heading"><h1>Courses</h1>{!draft && !plan && <button className="button primary" onClick={() => setDraft(blankCourse())} disabled={Boolean(busy)}><Plus size={17} />Add course</button>}</div>
              {plan && <div className="callout"><Info size={18} /><p>Courses are locked for this plan. Adjust hours in <button className="inline-link" onClick={() => setRhythm(true)}>Study preferences</button>.</p></div>}
              <div className="courses-layout"><div className="courses-primary">{state.courses.length > 0 && <section className="panel course-list" aria-label="Saved courses"><div className="list-heading"><h2>Reviewed courses</h2><span className="count">{state.courses.length}</span></div>{state.courses.map((course) => <article className="course-row" key={course.id}><div className="course-row-heading"><div className="course-emblem"><BookOpen size={19} /></div><div className="course-row-title"><h3>{course.code}</h3><p>{course.name || course.instructor}</p>{course.name && <span>{course.instructor}</span>}</div><span className={`badge ${course.confirmed ? "success" : "warning"}`}>{course.confirmed ? <><Check size={12} />Reviewed</> : "Needs review"}</span></div><div className="course-detail-line"><CalendarDays size={14} /><span>{course.examStatus === "scheduled" ? examLabel(course.examAt) : course.examStatus === "none" ? "No final exam · excluded from plan" : "Final not confirmed"}</span></div><div className="course-row-footer"><span>{course.topics.length} study topics · {duration(course.topics.reduce((sum, topic) => sum + topic.minutes, 0))} estimated</span>{!plan && <div className="button-row"><button className="text-button" onClick={() => setDraft(course)} disabled={Boolean(busy) || Boolean(draft)}>Review & edit</button><button className="icon-button danger" aria-label={`Remove ${course.code}`} disabled={Boolean(busy) || Boolean(draft)} onClick={() => void removeCourse(course)}><Trash2 size={15} /></button></div>}</div><details className="course-source-details"><summary>Sources & reviewed topics<ChevronRight size={14} /></summary><Sources sources={course.examSources} title="Exam sources" /><Sources sources={course.syllabusSources} title="Syllabus sources" />{!course.examSources.length && !course.syllabusSources.length && <p className="field-hint">Manually reviewed; no source links saved.</p>}<ul className="reviewed-topics">{course.topics.map((topic) => <li key={topic.id}><span>{topic.title}</span><span>{duration(topic.minutes)}</span></li>)}</ul>{course.syllabusText && <details className="syllabus-preview"><summary>View saved syllabus text</summary><p>{course.syllabusText}</p></details>}</details></article>)}</section>}
                {draft && !plan ? <CourseEditor key={draft.id} initial={draft} configured={boot.geminiConfigured} locked={Boolean(busy)} onSave={saveCourse} onCancel={() => setDraft(null)} /> : !state.courses.length && <section className="panel empty-state"><BookOpen size={32} /><h2>No courses</h2><button className="button primary" onClick={() => setDraft(blankCourse())}><Plus size={16} />Add course</button></section>}
                {!plan && state.courses.length > 0 && !draft && <div className="continue-panel"><div>{coursesReady ? <strong>Ready for study preferences</strong> : <p>Confirm every course and at least one scheduled final to continue.</p>}</div><button className="button primary" disabled={!coursesReady || Boolean(busy)} onClick={() => setRhythm(true)}>Continue<ArrowRight size={16} /></button></div>}
              </div></div>
            </> : !plan ? <><div className="page-heading"><h1>{view === "calendar" ? "Calendar" : "Today"}</h1></div><section className="panel empty-state"><CalendarDays size={34} /><h2>No study plan</h2><button className="button primary" onClick={() => coursesReady ? setRhythm(true) : navigate("courses")}>{coursesReady ? "Study preferences" : "Review courses"}<ArrowRight size={16} /></button></section></> : <>
              <div className="page-heading dashboard-heading"><h1>{view === "today" ? "Today" : "Calendar"}</h1><div className="button-row"><button className="button secondary" disabled={Boolean(busy)} onClick={() => setRhythm(true)}><Settings2 size={16} />Study preferences</button><a className="button secondary icon-on-mobile" href="/api/calendar" download="bearplan-fall-2026.ics"><Download size={16} /><span>Export .ics</span></a></div></div>
              <div className="stats-strip"><div><span className="micro-label">DAILY STUDY BUDGET</span><strong>{state.hoursPerDay}<small>hours / day</small></strong></div><div><span className="micro-label">YOUR PROGRESS</span><strong>{completed}<small>of {plan.tasks.length} sessions</small></strong><div className="progress-track" role="progressbar" aria-label="Completed study sessions" aria-valuenow={completed} aria-valuemin={0} aria-valuemax={Math.max(plan.tasks.length, 1)}><span style={{ width: `${plan.tasks.length ? completed / plan.tasks.length * 100 : 0}%` }} /></div></div><div><span className="micro-label">{nextFinal ? "NEXT FINAL" : "TODAY’S CHECK-IN"}</span><strong className="stat-course">{nextFinal ? nextFinal.code : `${doneToday} / ${todayTasks.length}`}<small>{nextFinal ? examLabel(nextFinal.examAt) : "sessions completed"}</small></strong></div></div>
              {plan.warnings.length > 0 && <section className="callout warning plan-warnings" aria-label="Workload warnings"><Info size={19} /><div><h3>Workload warnings</h3><ul>{plan.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul></div></section>}
              <div className="dashboard-layout"><div className="schedule-primary">{view === "calendar" && <section className="panel week-calendar" aria-label="Weekly study calendar"><div className="calendar-toolbar"><div><span className="micro-label">WEEK OF</span><h2>{dateLabel(weekStart, { month: "long", day: "numeric" })} – {dateLabel(days[6], { month: "short", day: "numeric", year: "numeric" })}</h2></div><div className="calendar-controls"><button className="icon-button" aria-label="Previous week" onClick={() => setSelectedDate(addDays(selectedDate, -7))}><ChevronLeft size={18} /></button><button className="button ghost small" onClick={() => setSelectedDate(today)}>Today</button><button className="icon-button" aria-label="Next week" onClick={() => setSelectedDate(addDays(selectedDate, 7))}><ChevronRight size={18} /></button></div></div><div className="week-grid">{days.map((day) => { const tasks = plan.tasks.filter((task) => task.date === day); const minutes = tasks.reduce((total, task) => total + task.minutes, 0); const done = tasks.filter((task) => task.status === "completed").length; const hasFinal = scheduled.some((course) => pacificInput(course.examAt).slice(0, 10) === day); return <button key={day} className={`day-cell ${day === selectedDate ? "selected" : ""} ${day === today ? "is-today" : ""}`} onClick={() => setSelectedDate(day)} aria-pressed={day === selectedDate} aria-label={`${dateLabel(day, { weekday: "long", month: "long", day: "numeric" })}${day === today ? ", today" : ""}, ${tasks.length} sessions, ${duration(minutes)}${hasFinal ? ", final exam" : ""}`}><span className="day-name">{dateLabel(day, { weekday: "short" })}</span><span className="day-number">{Number(day.slice(8))}</span><span className="day-workload">{tasks.length ? duration(minutes) : "—"}</span><span className="day-status">{hasFinal ? "Final exam" : tasks.length ? `${done}/${tasks.length} done` : "Open day"}</span><span className="day-load-bar"><span style={{ width: `${Math.min(100, minutes / (state.hoursPerDay * 60) * 100)}%` }} /></span></button>; })}</div><div className="calendar-footer"><span><span className="legend-dot" />Selected day · All times Pacific</span><label>Jump to date<input type="date" value={selectedDate} onChange={(event) => { if (event.target.value) setSelectedDate(event.target.value); }} /></label></div></section>}
                <section className="daily-schedule" aria-labelledby="daily-title"><div className="daily-heading"><div><h2 id="daily-title">{dateLabel(selected, { weekday: "long", month: "long", day: "numeric" })}</h2></div><div className="daily-summary"><Clock3 size={15} /><span>{duration(dayMinutes)} planned · {dayTasks.length} {dayTasks.length === 1 ? "session" : "sessions"}</span></div></div>
                  {selectedComplete && <div className="day-complete" role="status"><CheckCircle2 size={25} /><div><h3>Sessions complete</h3>{dayTasks.some((task) => task.quizPassed === false) && <p>Some checks need revision. See the updated plan.</p>}</div></div>}
                  {dayMinutes > state.hoursPerDay * 60 && <div className="callout warning"><Info size={17} /><p>Over the {state.hoursPerDay}-hour budget. Review unscheduled work or adjust study hours.</p></div>}
                  {!dayTasks.length ? <div className="panel empty-day"><Sun size={28} /><h3>No sessions</h3>{selected < plan.startsOn && <p>Plan starts {dateLabel(plan.startsOn, { month: "long", day: "numeric" })}, Pacific time.</p>}{selected < plan.startsOn && <button className="text-button" onClick={() => { setSelectedDate(plan.startsOn); setView("calendar"); }}>See my first study day<ArrowRight size={15} /></button>}</div> : <div className="period-list">{PERIODS.map(({ name, Icon }) => <section className="period-section" key={name} aria-label={`${name} study sessions`}><div className="period-heading"><span className="period-icon"><Icon size={18} /></span><h3>{name}</h3><span>{duration(dayTasks.filter((task) => task.period === name).reduce((sum, task) => sum + task.minutes, 0))}</span></div><div className="period-tasks">{dayTasks.some((task) => task.period === name) ? dayTasks.filter((task) => task.period === name).sort((a, b) => a.startTime.localeCompare(b.startTime)).map(renderTask) : <p className="open-period">No sessions</p>}</div></section>)}</div>}
                </section>
                {pendingAttention.length > 0 && <section className="attention-section" aria-labelledby="attention-heading"><div className="daily-heading"><div><h2 id="attention-heading">Needs attention <span className="count">{pendingAttention.length}</span></h2></div></div><div className="attention-tasks">{pendingAttention.map(renderTask)}</div></section>}
              </div><aside className="dashboard-aside"><section className="panel finals-panel"><div className="aside-heading"><GraduationCap size={20} /><h2>Finals</h2></div>{scheduled.length ? <ol className="finals-list">{scheduled.map((course) => <li key={course.id}><div className="final-date"><span>{dateLabel(pacificInput(course.examAt).slice(0, 10), { month: "short" })}</span><strong>{Number(pacificInput(course.examAt).slice(8, 10))}</strong></div><div className="final-info"><h3>{course.code}</h3><p>{dateLabel(pacificInput(course.examAt).slice(0, 10), { weekday: "short" })} · {pacificInput(course.examAt).slice(11, 16)} PT</p>{course.examSources.length > 0 ? <Sources sources={course.examSources} title="Exam sources" /> : <span className="field-hint">Manually reviewed</span>}</div></li>)}</ol> : <p className="empty-inline">No scheduled finals in this profile.</p>}</section><section className="panel plan-tools"><h2>Rebalance</h2><p>Reschedule pending work; keep completed sessions.</p><button className="button secondary full-width" disabled={Boolean(busy)} onClick={rebalance}>{busy === "rebalance" ? <Spinner label="Rebalancing…" /> : <><RefreshCw size={15} />Rebalance pending work</>}</button><div className="plan-meta"><span>Plan begins</span><strong>{dateLabel(plan.startsOn, { month: "short", day: "numeric" })}</strong><span>Plan ends</span><strong>{dateLabel(plan.endsOn, { month: "short", day: "numeric" })}</strong></div></section><section className="reminder-card"><Bell size={19} /><h3>Reminders</h3><p>Browser notifications require the app to stay open.</p><button className="text-button" onClick={() => setNoticesOpen(true)}>Manage reminders<ArrowRight size={14} /></button></section></aside></div>
            </>}
            <footer className="workspace-footer"><span>BearPlan</span><span>Berkeley Fall 2026 · America/Los_Angeles</span></footer>
          </>}
        </>}
      </main>
    </div>
    {quiz && <QuizDialog key={quiz.id} quiz={quiz} result={quizResult} error={quizError} busy={busy === "quiz-submit"} onSubmit={submitQuiz} onClose={() => { setQuiz(null); setQuizResult(null); setQuizError(""); }} />}
  </div>;
}
