import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { discoverInstructors, extractTopics, researchCourse } from "../lib/gemini";
import { AppError } from "../lib/errors";
import type { Course } from "../lib/types";

const syntheticCourse: Course = {
  id: "synthetic", code: "SYNTHETIC 101", name: "Test fixture only", instructor: "Synthetic Instructor",
  examStatus: "unknown", examAt: "", examSources: [], syllabusSources: [],
  syllabusText: "Synthetic test syllabus: logical implications, truth tables.", topics: [], confirmed: false, missing: [], conflicts: [],
};
const supportedUrl = "https://example.test/synthetic-syllabus";
const uncitedUrl = "https://example.test/uncited";
const groundedAnswer = "Synthetic Fall 2026 fixture: Synthetic Instructor teaches truth tables, logical implications, predicates, quantifiers, and proofs; the final is December 16 at 14:00.";
const renderedSuggestions = "<div>Synthetic Google search suggestions</div>";
const unsafeUrls = [
  "http://example.test/insecure", "https://user:password@example.test/private",
  "https://user@example.test/private", "https://:password@example.test/private",
  "javascript:alert('synthetic')", "data:text/plain,synthetic", "file:///synthetic", "/relative", "not a URL",
];
// Unsafe chunks precede safe ones so chunk indices cannot be confused with source IDs.
const groundingChunks = [
  ...unsafeUrls.map((uri) => ({ web: { uri, title: "Unsafe synthetic source" } })),
  { web: { uri: supportedUrl, title: "Synthetic syllabus" } },
  { web: { uri: uncitedUrl, title: "Safe but uncited synthetic source" } },
  { web: { uri: supportedUrl, title: "Duplicate synthetic syllabus" } },
  { web: { title: "Missing URL" } }, {},
];
const validGrounding = {
  groundingChunks,
  groundingSupports: [{
    segment: { text: groundedAnswer },
    groundingChunkIndices: [...unsafeUrls.map((_, index) => index), unsafeUrls.length, unsafeUrls.length + 2, -1, 999, 0.5],
  }],
  searchEntryPoint: { renderedContent: renderedSuggestions },
};
const expectedSources = [
  { id: "s1", title: "Synthetic syllabus", url: supportedUrl },
  { id: "s2", title: "Safe but uncited synthetic source", url: uncitedUrl },
];
const syntheticTopic = {
  title: "Truth tables", description: "Practice synthetic implications.", minutes: 60, sourceIds: ["s1"],
  resources: [
    { sourceId: "s1", title: "Synthetic reading", type: "reading" },
    { sourceId: "s2", title: "Uncited resource", type: "slides" },
    { sourceId: "unknown", title: "Invented resource", type: "video" },
  ],
};
const supportedTopics = ["Truth tables", "Logical implications", "Predicates", "Quantifiers", "Proofs"].map((title) => ({ ...syntheticTopic, title }));
const courseExtraction = {
  name: "Synthetic course", examStatus: "scheduled", examAt: "2026-12-16T14:00",
  examSourceIds: ["s1", "s2", "unknown"], syllabusSourceIds: ["s1", "s2", "unknown"],
  syllabusExcerpt: "Synthetic topics: truth tables, logical implications, predicates, quantifiers, proofs.",
  topics: supportedTopics, missing: [], conflicts: [],
};

function modelResponse(parts: object[], groundingMetadata?: object): Response {
  return new Response(JSON.stringify({ candidates: [{ content: { role: "model", parts }, groundingMetadata, finishReason: "STOP" }] }), {
    headers: { "Content-Type": "application/json" },
  });
}

function searchResponse(groundingMetadata: object = validGrounding): Response {
  return modelResponse([{ text: groundedAnswer }], groundingMetadata);
}

function jsonResponse(value: unknown): Response {
  return modelResponse([{ text: JSON.stringify(value) }]);
}

function useSyntheticKey(t: TestContext) {
  const before = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "synthetic-test-key-never-sent";
  t.after(() => {
    if (before === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = before;
  });
}

type RequestBody = {
  tools?: object[];
  generationConfig?: {
    maxOutputTokens?: number;
    thinkingConfig?: { thinkingLevel?: string };
    responseMimeType?: string;
    responseJsonSchema?: { type?: string; properties?: Record<string, unknown> };
  };
};
type CapturedRequest = { body: RequestBody; init: RequestInit };
type Phase = "search" | "extract";

function mockFetch(t: TestContext, respond: (call: CapturedRequest, index: number) => Response | Promise<Response>) {
  const calls: CapturedRequest[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const call = { body: JSON.parse(String(init.body)) as RequestBody, init };
    calls.push(call);
    return respond(call, calls.length - 1);
  });
  return calls;
}

function mockResponses(t: TestContext, ...responses: Response[]) {
  return mockFetch(t, (_call, index) => {
    assert.ok(index < responses.length, "Unexpected extra Gemini request (controller loop or retry)");
    return responses[index];
  });
}

function mockDeadline(t: TestContext) {
  const deadlines: { milliseconds: number; controller: AbortController }[] = [];
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    const controller = new AbortController();
    deadlines.push({ milliseconds, controller });
    return controller.signal;
  });
  return deadlines;
}

function assertResearchRequests(calls: CapturedRequest[], phases: Phase[], mode: "quick" | "deep" = "deep") {
  assert.equal(calls.length, phases.length);
  for (const [index, call] of calls.entries()) {
    const search = phases[index] === "search";
    const config = call.body.generationConfig;
    assert.doesNotMatch(JSON.stringify(call.body), /functionDeclarations|functionCall|functionResponse/);
    assert.equal(config?.thinkingConfig?.thinkingLevel, "LOW");
    assert.ok(call.init.signal instanceof AbortSignal);
    assert.deepEqual(call.body.tools || [], search ? [{ googleSearch: {} }] : []);
    assert.equal(new Headers(call.init.headers).get("x-server-timeout"), search ? (mode === "deep" ? "60" : "30") : (mode === "deep" ? "45" : "35"));
    assert.equal(config?.maxOutputTokens, mode === "deep" ? 8192 : search ? 4096 : 1024);
    assert.equal(config?.responseMimeType, search ? undefined : "application/json");
    if (!search) {
      assert.equal(config?.responseJsonSchema?.type, "object");
      assert.ok(Object.hasOwn(config?.responseJsonSchema?.properties || {}, mode === "deep" ? "topics" : "instructors"));
      assert.equal(Object.hasOwn(config?.responseJsonSchema?.properties || {}, "examLocation"), false);
    }
  }
}

function assertTimeout(error: unknown): boolean {
  assert.ok(error instanceof AppError);
  assert.equal(error.status, 504);
  assert.match(error.message, /too long/i);
  return true;
}

const researchOperations = [
  { name: "discoverInstructors", run: () => discoverInstructors(syntheticCourse.code), mode: "quick" as const, deadline: 30000 },
  { name: "researchCourse", run: () => researchCourse(syntheticCourse.code, syntheticCourse.instructor), mode: "deep" as const, deadline: 180000 },
];

const runResearch = () => researchCourse(syntheticCourse.code, syntheticCourse.instructor);

test("Gemini fails explicitly when no server API key exists", async (t) => {
  const before = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const calls = mockResponses(t);
  try {
    for (const run of [...researchOperations.map((operation) => operation.run), () => extractTopics(syntheticCourse)]) {
      await assert.rejects(run, (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.status, 503);
        assert.match(error.message, /not configured/);
        return true;
      });
    }
    assert.equal(calls.length, 0);
  } finally {
    if (before === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = before;
  }
});

test("instructor lookup stays quick and accepts only supported IDs", async (t) => {
  useSyntheticKey(t);
  const deadlines = mockDeadline(t);
  const calls = mockResponses(t, searchResponse(), jsonResponse({ instructors: [
    { name: "Synthetic Instructor", sourceIds: ["s1"] },
    { name: "Synthetic Instructor", sourceIds: ["s1", "unknown"] },
    { name: "Uncited instructor", sourceIds: ["s2"] },
    { name: "Invented instructor", sourceIds: ["unknown"] },
    { name: "Unverified instructor", sourceIds: [] },
  ] }));
  const result = await discoverInstructors(syntheticCourse.code);
  assertResearchRequests(calls, ["search", "extract"], "quick");
  assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [30000]);
  assert.deepEqual(result.instructors, ["Synthetic Instructor"]);
  assert.deepEqual(result.sources, expectedSources);
  assert.deepEqual(result.searchSuggestions, [renderedSuggestions]);
  assert.deepEqual(result.groundedAnswers, [groundedAnswer]);
  assert.match(result.notice, /confirm/i);
});

test("deep research stops after sufficient coverage, keeps all five topics, and filters unsupported IDs", async (t) => {
  useSyntheticKey(t);
  const deadlines = mockDeadline(t);
  const calls = mockResponses(t, searchResponse(), jsonResponse({
    ...courseExtraction,
    topics: [...supportedTopics,
      { ...syntheticTopic, title: "Uncited topic", sourceIds: ["s2"] },
      { ...syntheticTopic, title: "Invented topic", sourceIds: ["unknown"] },
      { ...syntheticTopic, title: "Unverified topic", sourceIds: [] },
    ],
  }));
  const result = await runResearch();
  assertResearchRequests(calls, ["search", "extract"]);
  assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [180000]);
  assert.equal(result.course.code, syntheticCourse.code);
  assert.equal(result.course.instructor, syntheticCourse.instructor);
  assert.equal(result.course.examStatus, "scheduled");
  assert.equal(result.course.examAt, courseExtraction.examAt);
  assert.equal(Object.hasOwn(result.course, "examLocation"), false);
  assert.equal(result.course.confirmed, false);
  assert.deepEqual(result.course.examSources, [expectedSources[0]]);
  assert.deepEqual(result.course.syllabusSources, [expectedSources[0]]);
  assert.equal(result.course.syllabusText, courseExtraction.syllabusExcerpt);
  assert.deepEqual(result.course.topics.map((topic) => topic.title), supportedTopics.map((topic) => topic.title));
  assert.deepEqual(result.course.topics[0].resources, [{ title: "Synthetic reading", url: supportedUrl, type: "reading" }]);
  assert.deepEqual(result.sources, expectedSources);
  assert.deepEqual(result.searchSuggestions, [renderedSuggestions]);
  assert.deepEqual(result.groundedAnswers, [groundedAnswer]);
  assert.doesNotMatch(result.course.missing.join(" "), /of 4 target/);
});

test("follow-up research merges evidence IDs and preserves earlier topics without counting duplicates", async (t) => {
  useSyntheticKey(t);
  const deadlines = mockDeadline(t);
  const followupUrl = "https://example.test/synthetic-lectures";
  const followupGrounding = {
    groundingChunks: [
      { web: { uri: followupUrl, title: "Synthetic lectures" } },
      { web: { uri: supportedUrl, title: "Duplicate syllabus" } },
    ],
    groundingSupports: [{ segment: { text: "Synthetic lecture topics: predicates, quantifiers, proofs." }, groundingChunkIndices: [0, 1] }],
    searchEntryPoint: { renderedContent: renderedSuggestions },
  };
  const calls = mockResponses(t,
    searchResponse(), jsonResponse({ ...courseExtraction, topics: [
      syntheticTopic, { ...syntheticTopic, title: "  TRUTH   tables " },
      { ...syntheticTopic, title: "Uncited", sourceIds: ["s2"] },
      { ...syntheticTopic, title: "Invented", sourceIds: ["unknown"] },
    ] }),
    searchResponse(followupGrounding), jsonResponse({ ...courseExtraction, syllabusSourceIds: ["s3"], topics: supportedTopics.slice(2).map((topic) => ({
      ...topic, sourceIds: ["s3"], resources: [{ sourceId: "s3", title: "Lecture notes", type: "slides" }],
    })) }),
  );
  const result = await runResearch();
  assertResearchRequests(calls, ["search", "extract", "search", "extract"]);
  assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [180000]);
  assert.equal(result.course.topics.length, 4);
  assert.deepEqual(result.course.topics.slice(1).map((topic) => topic.title), ["Predicates", "Quantifiers", "Proofs"]);
  assert.deepEqual(result.course.syllabusSources.map((source) => source.id), ["s1", "s3"]);
  assert.deepEqual(result.sources, [...expectedSources, { id: "s3", title: "Synthetic lectures", url: followupUrl }]);
  assert.equal(result.course.topics[1].resources[0].url, followupUrl);
  assert.equal(result.groundedAnswers.length, 2);
  assert.equal(result.searchSuggestions.length, 2);
  assert.match(JSON.stringify(calls[2].body), /Only 1 distinct subjects/);
  assert.match(JSON.stringify(calls[3].body), /Synthetic lecture topics/);
});

test("two searches are the limit and fewer than four topics is an explicit shortfall, never padded", async (t) => {
  useSyntheticKey(t);
  const calls = mockResponses(t,
    searchResponse(), jsonResponse({ ...courseExtraction, topics: [syntheticTopic] }),
    searchResponse(), jsonResponse({ ...courseExtraction, topics: [syntheticTopic] }),
  );
  const { course } = await runResearch();
  assertResearchRequests(calls, ["search", "extract", "search", "extract"]);
  assert.equal(course.topics.length, 1);
  assert.match(course.missing.join(" "), /Found 1 of 4 target subjects/);
  assert.equal(course.confirmed, false);
});

const noEvidenceCases = [
  { name: "no grounding metadata", grounding: undefined, sources: [] },
  { name: "safe chunks but no supports", grounding: { groundingChunks, searchEntryPoint: validGrounding.searchEntryPoint }, sources: expectedSources },
  {
    name: "only invalid, unsafe or textless grounding references",
    grounding: {
      groundingChunks,
      groundingSupports: [
        { segment: { text: "Synthetic unverified no-final claim" }, groundingChunkIndices: [...unsafeUrls.map((_, index) => index), -1, 999, 0.5, null, "9"] },
        { segment: { text: "Synthetic unsupported claim" }, groundingChunkIndices: [] },
        { segment: { text: "Synthetic claim without references" } },
        { segment: { text: "" }, groundingChunkIndices: [unsafeUrls.length] },
        { groundingChunkIndices: [unsafeUrls.length] },
        { segment: { text: "Synthetic missing-URL claim" }, groundingChunkIndices: [unsafeUrls.length + 3, unsafeUrls.length + 4] },
      ],
      searchEntryPoint: validGrounding.searchEntryPoint,
    },
    sources: expectedSources,
  },
];

for (const fixture of noEvidenceCases) {
  for (const operation of researchOperations) {
    test(`${operation.name} skips extraction with ${fixture.name}, retaining safe links and Google content`, async (t) => {
      useSyntheticKey(t);
      const deadlines = mockDeadline(t);
      const count = operation.mode === "deep" ? 2 : 1;
      const calls = mockResponses(t, ...Array.from({ length: count }, () => modelResponse([{ text: "Synthetic unverified answer: no final." }], fixture.grounding)));
      const result = await operation.run();
      assertResearchRequests(calls, Array.from({ length: count }, () => "search"), operation.mode);
      assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [operation.deadline]);
      assert.deepEqual(result.sources, fixture.sources);
      assert.deepEqual(result.groundedAnswers, Array(count).fill("Synthetic unverified answer: no final."));
      assert.deepEqual(result.searchSuggestions, fixture.grounding ? Array(count).fill(renderedSuggestions) : []);
      if ("instructors" in result) {
        assert.deepEqual(result.instructors, []);
        assert.match(result.notice, /manual/i);
      } else {
        assert.equal(result.course.examStatus, "unknown");
        assert.equal(result.course.examAt, "");
        assert.deepEqual(result.course.examSources, []);
        assert.deepEqual(result.course.syllabusSources, []);
        assert.equal(result.course.syllabusText, "");
        assert.deepEqual(result.course.topics, []);
        assert.equal(result.course.confirmed, false);
        assert.match(result.course.missing.join(" "), /Found 0 of 4/);
      }
    });
  }
}

for (const examStatus of ["scheduled", "none"]) {
  for (const sourceIds of [[], ["unknown"], ["s2"]]) {
    test(`unsupported ${examStatus} with source IDs ${JSON.stringify(sourceIds)} leaves exam and syllabus unknown`, async (t) => {
      useSyntheticKey(t);
      const calls = mockResponses(t, searchResponse(), jsonResponse({
        ...courseExtraction, examStatus, examSourceIds: sourceIds, syllabusSourceIds: sourceIds,
      }), modelResponse([{ text: "No further evidence." }]));
      const { course } = await runResearch();
      assertResearchRequests(calls, ["search", "extract", "search"]);
      assert.equal(course.examStatus, "unknown");
      assert.equal(course.examAt, "");
      assert.deepEqual(course.examSources, []);
      assert.deepEqual(course.syllabusSources, []);
      assert.equal(course.syllabusText, "");
      assert.deepEqual(course.topics, []);
      assert.equal(course.confirmed, false);
    });
  }
}

for (const operation of researchOperations) {
  for (const invalidOutput of ["This is not JSON.", JSON.stringify({ instructors: "wrong type", topics: "wrong type" })]) {
    test(`${operation.name} rejects invalid structured extraction: ${invalidOutput}`, async (t) => {
      useSyntheticKey(t);
      const calls = mockResponses(t, searchResponse(), modelResponse([{ text: invalidOutput }]));
      await assert.rejects(operation.run, (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.status, 502);
        assert.match(error.message, /incomplete or invalid/);
        return true;
      });
      assertResearchRequests(calls, ["search", "extract"], operation.mode);
    });
  }
  for (const phase of ["search", "extract"] as const) {
    for (const failure of [429, 504, "TimeoutError"] as const) {
      test(`${operation.name} maps ${failure} during ${phase} without retrying`, async (t) => {
        useSyntheticKey(t);
        const calls = mockFetch(t, (_call, index) => {
          if (phase === "extract" && index === 0) return searchResponse();
          if (failure === "TimeoutError") throw new DOMException("Synthetic timeout", "TimeoutError");
          return new Response(JSON.stringify({ error: {
            code: failure, status: failure === 429 ? "RESOURCE_EXHAUSTED" : "DEADLINE_EXCEEDED", message: "Synthetic API failure",
          } }), { status: failure, headers: { "Content-Type": "application/json" } });
        });
        await assert.rejects(operation.run, failure === 429 ? (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 429);
          assert.match(error.message, /quota|rate limit/i);
          return true;
        } : assertTimeout);
        assertResearchRequests(calls, phase === "extract" ? ["search", "extract"] : ["search"], operation.mode);
      });
    }
    test(`${operation.name} shares its ${operation.deadline}ms deadline through ${phase}`, async (t) => {
      useSyntheticKey(t);
      const deadlines = mockDeadline(t);
      const calls = mockFetch(t, (call, index) => {
        if (phase === "extract" && index === 0) return searchResponse();
        assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [operation.deadline]);
        assert.ok(call.init.signal instanceof AbortSignal);
        assert.equal(call.init.signal.aborted, false);
        // The SDK wraps the caller signal. Check propagation, not signal object identity.
        deadlines[0].controller.abort(new DOMException("Synthetic shared deadline", "TimeoutError"));
        assert.equal(call.init.signal.aborted, true);
        return Promise.reject(call.init.signal.reason);
      });
      await assert.rejects(operation.run, assertTimeout);
      assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [operation.deadline]);
      assertResearchRequests(calls, phase === "extract" ? ["search", "extract"] : ["search"], operation.mode);
    });
  }
}

for (const phase of ["search", "extract"] as const) {
  for (const failure of [429, 502, 504, "invalid JSON", "shared deadline"] as const) {
    test(`optional follow-up ${phase} failure ${failure} retains the supported first draft`, async (t) => {
      useSyntheticKey(t);
      const deadlines = mockDeadline(t);
      const calls = mockFetch(t, (call, index) => {
        if (index === 0 || (index === 2 && phase === "extract")) return searchResponse();
        if (index === 1) return jsonResponse({ ...courseExtraction, topics: [syntheticTopic] });
        if (failure === "invalid JSON") return modelResponse([{ text: "Not JSON." }]);
        if (failure === "shared deadline") {
          assert.deepEqual(deadlines.map((deadline) => deadline.milliseconds), [180000]);
          deadlines[0].controller.abort(new DOMException("Synthetic shared deadline", "TimeoutError"));
          assert.equal(call.init.signal?.aborted, true);
          return Promise.reject(call.init.signal?.reason);
        }
        return new Response(JSON.stringify({ error: { code: failure, message: "Synthetic follow-up failure" } }), {
          status: failure, headers: { "Content-Type": "application/json" },
        });
      });
      const { course } = await runResearch();
      assertResearchRequests(calls, phase === "extract" ? ["search", "extract", "search", "extract"] : ["search", "extract", "search"]);
      assert.equal(course.topics.length, 1);
      assert.equal(course.topics[0].title, syntheticTopic.title);
      assert.equal(course.examStatus, "scheduled");
      assert.equal(course.examAt, courseExtraction.examAt);
      assert.equal(course.syllabusText, courseExtraction.syllabusExcerpt);
      assert.equal(course.confirmed, false);
      assert.match(course.missing.join(" "), /Found 1 of 4/);
      if (failure !== "invalid JSON" || phase === "extract") assert.match(course.missing.join(" "), /Further research stopped/);
    });
  }
}

test("empty follow-up evidence skips extraction without discarding the first draft", async (t) => {
  useSyntheticKey(t);
  const calls = mockResponses(t, searchResponse(), jsonResponse({ ...courseExtraction, topics: [syntheticTopic] }), modelResponse([{ text: "No additional cited evidence." }]));
  const { course } = await runResearch();
  assertResearchRequests(calls, ["search", "extract", "search"]);
  assert.equal(course.topics.length, 1);
  assert.equal(course.examAt, courseExtraction.examAt);
  assert.match(course.missing.join(" "), /Found 1 of 4/);
});

test("invalid structured output never becomes fabricated topic data", async (t) => {
  useSyntheticKey(t);
  mockResponses(t, modelResponse([{ text: "This is not JSON." }]));
  await assert.rejects(() => extractTopics(syntheticCourse), /incomplete or invalid/);
});
