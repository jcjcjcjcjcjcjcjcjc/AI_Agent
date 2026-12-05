# BearPlan — Berkeley Finals Study Agent

A locally runnable web app for UC Berkeley Fall 2026 finals. Next.js/React hosts the interface and agent workflow; Google's hosted Gemini API performs research and generates topic activities and understanding checks. Scheduling, permissions, grading, and persistence run in server-side TypeScript.

## Run locally

Requires Node.js 22.13+ and npm. Node's built-in SQLite may emit an experimental warning.

```bash
npm install
cp .env.example .env.local
# Add your GEMINI_API_KEY to .env.local, then:
npm run dev
```

Open http://127.0.0.1:3000. The server binds to loopback intentionally. Never put the key in a `NEXT_PUBLIC_*` variable or commit it. `GEMINI_MODEL` defaults to `gemini-3.8-flash`; choose a model supporting Google Search, JSON schema output, and the LOW thinking level. Google Search requires eligible paid API access and may incur query charges in addition to token charges.

Without a key, the app supports manual course/topic entry, scheduling, calendar export, profiles, and reminders. AI research, topic extraction, and quizzes show a configuration error rather than fabricated results. No synthetic course or exam records are included in the app.

## Workflow

1. Select a local profile using an `@berkeley.edu` email address.
2. Enter course codes using suggestions, look up the Fall 2026 instructor, and research each course. The static course-code suggestions are common identifiers, not a verified Fall 2026 catalog.
3. Review source links and conflicts; supply anything missing. Upload a text-based PDF/TXT syllabus (5 MB maximum, 60,000 extracted characters), paste text, or enter topics manually. Scanned PDFs need pasted text. Confirm the exact exam start and syllabus coverage before scheduling. A missing search result never means there is no final.
4. Choose 0.5–9 study hours per day and rank courses from least to most confident. Plans start tomorrow in `America/Los_Angeles`, include breaks between sessions, and stop study one hour before that day's first exam. Morning/afternoon/evening sessions start around 09:00/14:00/19:00; short daily budgets may use only one or two periods.
5. Complete study sessions through three-question AI understanding checks (2/3 to pass). Failed checks add revision; early completion of a day's work redistributes flexible sessions. Questions are generated practice, not official exam questions, and may require checking against your materials.
6. Defer each task at most three times. Tasks with exhausted adjustments stay fixed during rebalancing. Overdue and unscheduled work remains visible; insufficient hours trigger a warning instead of dropping topics or scheduling past a final.
7. Export an `.ics` calendar without Google account integration. Enable optional browser notifications using the on-screen button.

Workload estimates are not guarantees. Weakest courses receive up to 50% extra topic time relative to the strongest. Course definitions and confidence ordering are locked after creating a plan to protect completed work and workload estimates; daily hours can still be adjusted. Courses explicitly confirmed to have no final are excluded from the exam-driven plan.

## Privacy and limitations

**Email-only profile selection is not authentication.** Anyone with access to this local app who knows an email can select that profile. Separate SQLite records and session cookies prevent accidental mixing, but do not verify Berkeley affiliation. Do not expose or deploy this prototype publicly without real authentication and authorization. Browser cookies are HTTP-only and same-site; API mutations reject cross-origin requests.

Data is stored locally in `data/study.sqlite`, ignored by Git. Set `AI_AGENT_DATA_DIR` to use another directory. API keys remain on the server. Course queries, supplied syllabus text, and topic details are sent to Google when you request AI features; profile email addresses are not included in Gemini prompts. Do not upload restricted materials unless you have permission to send them to the provider. Review Google's data-use terms and eligibility before use.

Instructor lookup uses one focused Google Search request and at most one structured extraction within 30 seconds. Course research has a shared three-minute deadline and up to two deeper searches, each followed by schema-validated extraction only when cited evidence is available. A focused follow-up runs when fewer than four distinct supported subjects are found. Four is a research target, not a guarantee or a reason to invent topics: all supported topics are kept, and shortfalls ask for a syllabus or manual input. If the optional follow-up fails, the first draft is retained with a warning. Calls use low thinking without extra planning calls or automatic retries. Only surfaced HTTPS URLs and source IDs attached to cited claims are accepted for extracted facts; student confirmation remains essential. There is no arbitrary code execution, browsing of private bCourses pages, or automatic account access. One AI action per profile runs at a time, with a 60-action daily limit. These application limits do not guarantee a fixed bill or enforce Google's internal query count: a grounded request can contain multiple Google Search queries.

In-app/browser reminders are checked approximately every 30 seconds **while the app is open**: unfinished work, exams within 24 hours, and exams within one hour. Browser permission, operating-system settings, sleeping tabs, and closing the app can delay or prevent delivery. Reopening catches currently relevant reminders; it cannot deliver missed notifications retroactively. Exported calendar alarms depend on your calendar application's support.

## Checks

```bash
npm test
npm run typecheck
npm run build
npm start
```

Tests use explicitly synthetic data and do not call a live model. Real Gemini behavior additionally needs an API key and Search-enabled billing.

## Layout

- `app/` — UI and same-origin API routes
- `lib/gemini.ts` — bounded deep research, evidence handling, and structured AI output
- `lib/planner.ts` — deterministic scheduling, revisions, deferrals, and reminders
- `lib/store.ts` — local SQLite profiles, sessions, and server-only quiz answers
- `lib/calendar.ts` — calendar export
- `tests/` — deterministic regression tests
- `agent/` — original independent Python CLI, retained unchanged (`python -m agent --help`)

## Provider references

- https://aistudio.google.com/docs/models/gemini-3.8-flash
- https://aistudio.google.com/docs/google-search?generate-content=true
- https://aistudio.google.com/docs/terms
