import type { ComponentProps } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockAttempt } from "../../lib/mockTestContent";
import { formatReminderDate } from "../../lib/mockReminders";

const now = new Date(2026, 9, 1, 12, 0, 0).getTime();

function attempt(moduleId: string, overrides: Partial<MockAttempt>): MockAttempt {
  return {
    id: `student-1_${moduleId}`, uid: "student-1", moduleId, testVersion: "1", attemptNumber: 1, status: "submitted",
    startedAtMs: now - 3_600_000, lastSeenAtMs: now, answers: [], flags: [], incidents: [], keystrokes: [],
    submittedAtMs: now - 3_000_000, finishReason: "submitted", score: 7, correct: null, reviewReleased: false,
    ...overrides,
  } as MockAttempt;
}

const cloud = vi.hoisted(() => ({
  published: new Set<string>(),
  drafts: new Set<string>(),
  attempts: new Map<string, unknown>(),
  deadlines: new Map<string, string>(),
  practiceModuleIds: [] as string[],
}));

// The student's assigned practice sets (one question per practice module is enough here).
vi.mock("../../hooks/usePracticeSnapshot", () => ({
  usePracticeSnapshot: () => ({
    status: "ready",
    studentUid: "student-1",
    questions: cloud.practiceModuleIds.map((moduleId) => ({ id: `${moduleId}-q1`, moduleId })),
    states: {},
    runs: [],
  }),
}));

vi.mock("../../lib/cloudMockTests", () => ({
  getMockTestMeta: vi.fn(async (moduleId: string) => {
    if (cloud.published.has(moduleId)) return { moduleId, status: "published" };
    return cloud.drafts.has(moduleId) ? { moduleId, status: "draft" } : null;
  }),
  getMockAttempt: vi.fn(async (_uid: string, moduleId: string) => cloud.attempts.get(moduleId) ?? null),
  listMockAttempts: vi.fn(async () => [...cloud.attempts.values()]),
  finalizeExpiredMockAttempt: vi.fn(), finishMockAttempt: vi.fn(), getMockQuestions: vi.fn(), gradeMockAttempt: vi.fn(async (value: unknown) => value),
  loadMockTestPackage: vi.fn(), resumeMockAttempt: vi.fn(), saveMockWork: vi.fn(), startMockAttempt: vi.fn(),
  startFinalMockAttempt: vi.fn(async () => { throw new Error("offline in this test"); }),
}));
vi.mock("../../lib/cloud", () => ({
  getCloudErrorMessage: () => "error",
  listActiveStudentMembers: vi.fn(async () => [{ uid: "student-1" }]),
}));
vi.mock("../../lib/cloudMockReminders", () => ({
  loadMyReminderDeadlines: vi.fn(async () => cloud.deadlines),
  listMockReminders: vi.fn(async () => [...cloud.deadlines.entries()].map(([moduleId, deadline]) => ({
    studentUid: "student-1", status: "active", deadline, moduleIds: [moduleId],
  }))),
}));
vi.mock("./MockTestRunner", () => ({ MockTestRunner: () => null, requestExamFullscreen: vi.fn() }));
vi.mock("./MockResults", () => ({ MockResults: () => null }));
vi.mock("./useExamLock", () => ({ exitFullscreen: vi.fn() }));

import { startFinalMockAttempt } from "../../lib/cloudMockTests";
import { ModuleMockScores } from "./ModuleMockScores";
import { ModuleMockTests } from "./ModuleMockTests";

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

let tree: ReactTestRenderer | undefined;

async function render(role: "student" | "tutor", handlers: Partial<ComponentProps<typeof ModuleMockTests>> = {}) {
  await act(async () => {
    tree = create(<ModuleMockTests uid={role === "tutor" ? "tutor-1" : "student-1"} role={role} notify={vi.fn()} {...handlers} />);
  });
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
  return tree!;
}

function cardTitles(root: ReactTestInstance): string[] {
  return root.findAll((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-card"))
    .map((card) => textOf(card.findByType("h4")));
}

function doneRow(root: ReactTestInstance, title: string): ReactTestInstance {
  return root.find((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-done__row")
    && textOf(node).includes(title));
}

function topicSection(root: ReactTestInstance, topic: string): ReactTestInstance {
  return root.find((node) => node.type === "section" && String(node.props.className ?? "").startsWith("mock-topic")
    && textOf(node.findByType("h3")) === topic);
}

function topicNames(root: ReactTestInstance): string[] {
  return root.findAll((node) => node.type === "section" && String(node.props.className ?? "").startsWith("mock-topic"))
    .map((section) => textOf(section.findByType("h3")));
}

const storage = new Map<string, string>();

describe("Module Tests priority board", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    cloud.published = new Set(["m01-rates-and-returns", "m02-time-value-of-money", "m03-statistical-measures", "m04-probability-trees"]);
    cloud.drafts.clear();
    cloud.attempts = new Map<string, unknown>([
      // A first try below 6/8, its final attempt still to take.
      ["m01-rates-and-returns", attempt("m01-rates-and-returns", { score: 4 })],
      // A final attempt: 6/8 first try, 8/8 final.
      ["m02-time-value-of-money", attempt("m02-time-value-of-money", { attemptNumber: 2, score: 8, firstTryScore: 6 })],
    ]);
    cloud.deadlines = new Map([["m04-probability-trees", "2026-10-03"]]);
    cloud.practiceModuleIds = [];
  });
  afterEach(async () => {
    if (tree) await act(async () => tree!.unmount());
    tree = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("orders the student's tests by what needs doing and summarizes progress", async () => {
    const root = (await render("student")).root;
    expect(cardTitles(root)).toEqual([
      "Probability Trees and Conditional Expectations", // due
      "Statistical Measures of Asset Returns", // available
      "Rates and Returns", // done below 6/8: stays in view for repair
    ]);
    // A finished test with nothing left to do folds into the Done list.
    expect(textOf(doneRow(root, "The Time Value of Money in Finance"))).toContain("QM2");
    // Unpublished tests appear to the student only as a count.
    expect(textOf(root.findByProps({ className: "mock-topic__upcoming" }))).toBe("7 more tests not published yet.");
    const summary = textOf(root.findByProps({ className: "mock-hub__summary" }));
    // The date follows the device locale, so compare against the app's own formatter.
    expect(summary).toContain(`0 of 1 due by ${formatReminderDate("2026-10-03")}`);
    expect(summary).toContain("2 of 4 done overall");
  });

  it("offers repair after a weak result: one line on the card, the shared buttons once in the topic's to-do strip", async () => {
    const onOpenMistakes = vi.fn();
    const onOpenRepair = vi.fn();
    const root = (await render("student", { onOpenMistakes, onOpenRepair })).root;
    const repairs = root.findAll((node) => node.props.className === "mock-card__repair");
    expect(repairs).toHaveLength(1);
    expect(textOf(repairs[0])).toBe("First try below 6/8: repair before moving on.");
    expect(repairs[0].findAllByType("button")).toHaveLength(0);
    const next = root.findByProps({ className: "mock-next" });
    expect(next.props["aria-label"]).toBe("What to do next");
    const repairItem = next.findByProps({ className: "mock-next__item mock-next__item--repair" });
    expect(textOf(repairItem)).toContain("1 to repair. First try below 6/8: repair before moving on.");
    const buttons = repairItem.findAllByType("button");
    expect(buttons.map(textOf)).toEqual(["Mistake Review", "Repair queue"]);
    await act(async () => buttons[0].props.onClick());
    await act(async () => buttons[1].props.onClick());
    expect(onOpenMistakes).toHaveBeenCalledTimes(1);
    expect(onOpenRepair).toHaveBeenCalledTimes(1);
    // Mistake Review and Repair queue appear once on the page, not on every weak card.
    expect(root.findAll((node) => node.type === "button" && textOf(node) === "Mistake Review")).toHaveLength(1);
  });

  it("lists the open final attempts in the to-do strip and the summary", async () => {
    const root = (await render("student")).root;
    const next = root.findByProps({ className: "mock-next" });
    expect(textOf(next.findAllByProps({ className: "mock-next__item" })[0])).toBe("1 final attempt to take: QM1");
    expect(textOf(root.findByProps({ className: "mock-hub__summary" }))).toContain("1 final attempt to take");
  });

  it("puts every card action in one row at the foot of the card", async () => {
    cloud.practiceModuleIds = ["m002-return-types"];
    const root = (await render("student", { onPracticeModule: vi.fn() })).root;
    const card = root.find((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-card")
      && textOf(node.findByType("h4")) === "Rates and Returns");
    expect(card.props.className).toBe("mock-card mock-card--done is-weak");
    const row = card.findByProps({ className: "mock-card__action" });
    expect(row.findAllByType("button").map(textOf)).toEqual(["Practise this module", "Final attempt", "Review"]);
    // Status and the answers note share one line under the title; nothing else sits beside the text.
    expect(textOf(card.findByProps({ className: "mock-card__meta" }))).toBe("First try 4/8Answers open · final attempt to take");
  });

  it("offers the final attempt after a first try, and the review on every finished test", async () => {
    const root = (await render("student")).root;
    const card = (title: string) => root.find((node) => node.type === "li"
      && String(node.props.className ?? "").startsWith("mock-card")
      && textOf(node.findByType("h4")) === title);
    // A final attempt is finished: it folds away, showing both scores.
    const final = doneRow(root, "The Time Value of Money in Finance");
    expect(textOf(final)).toContain("Final 8/8 · first try 6/8");
    expect(final.findAllByType("button").map(textOf)).toEqual(["Review"]);
    // A first try opens its answers at once and offers the final attempt.
    const first = card("Rates and Returns");
    expect(textOf(first)).toContain("First try 4/8");
    expect(textOf(first)).toContain("Answers open · final attempt to take");
    const actions = first.findByProps({ className: "mock-card__actions" }).findAllByType("button");
    expect(actions.map(textOf)).toEqual(["Final attempt", "Review"]);
    expect(root.findByProps({ "aria-label": "Module test rules" }).findAllByType("li").map(textOf)).toContain("Two attempts: learn, then final");
  });

  it("starts the final attempt from its own start screen", async () => {
    const root = (await render("student")).root;
    const first = root.find((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-card")
      && textOf(node.findByType("h4")) === "Rates and Returns");
    await act(async () => first.find((node) => node.type === "button" && textOf(node) === "Final attempt").props.onClick());
    const start = root.findByProps({ className: "mock-start" });
    expect(textOf(start)).toContain("Final attempt.");
    expect(textOf(start)).toContain("This score counts as your final score");
    const begin = start.find((node) => node.type === "button" && textOf(node).includes("Start final attempt"));
    expect(begin.props.disabled).toBe(true);
    await act(async () => start.findByType("input").props.onChange({ target: { checked: true } }));
    await act(async () => start.find((node) => node.type === "button" && textOf(node).includes("Start final attempt")).props.onClick());
    for (let i = 0; i < 3; i += 1) await act(async () => { await Promise.resolve(); });
    expect(startFinalMockAttempt).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startFinalMockAttempt).mock.calls[0]![0]).toMatchObject({ moduleId: "m01-rates-and-returns", score: 4 });
  });

  it("explains a first attempt's two-attempt rule on its start screen", async () => {
    const root = (await render("student")).root;
    const available = root.find((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-card")
      && textOf(node.findByType("h4")) === "Statistical Measures of Asset Returns");
    await act(async () => available.find((node) => node.type === "button" && textOf(node) === "Start").props.onClick());
    const start = textOf(root.findByProps({ className: "mock-start" }));
    expect(start).toContain("Two attempts: learn, then final.");
    expect(start).toContain("Start Test");
  });

  it("shows the tutor the student's first try and final, and a reminder shortcut", async () => {
    const onOpenReminders = vi.fn();
    const root = (await render("tutor", { onOpenReminders })).root;
    const text = textOf(root);
    expect(text).toContain("Hamad: first try 4/8 · final not taken yet");
    expect(text).toContain("Hamad: 6/8 → final 8/8");
    expect(text).not.toContain("not released");
    expect(textOf(root.findByProps({ className: "mock-hub__summary" }))).toContain("Hamad: 0 of 1 due by");
    const remind = root.find((node) => node.type === "button" && textOf(node).includes("Send a reminder"));
    await act(async () => remind.props.onClick());
    expect(onOpenReminders).toHaveBeenCalledTimes(1);
    expect(root.findAll((node) => node.props.className === "mock-card__repair")).toHaveLength(0);
    expect(root.findAll((node) => node.props.className === "mock-next")).toHaveLength(0);
  });

  it.each([
    ["Corporate Issuers", "ci01-organizational-forms-and-ownership", "Organizational Forms, Corporate Issuer Features, and Ownership"],
    ["Financial Statement Analysis", "fsa01-intro-financial-statement-analysis", "Introduction to Financial Statement Analysis"],
  ])("hides %s from the student until its first test is published", async (topic, moduleId, title) => {
    cloud.drafts.add(moduleId);
    const student = (await render("student")).root;
    expect(topicNames(student)).toEqual(["Quantitative Methods"]);
    // With a single topic there is nothing to switch between.
    expect(student.findAll((node) => node.props.className === "mock-switch")).toHaveLength(0);
    await act(async () => tree!.unmount());
    const tutor = (await render("tutor")).root;
    expect(topicNames(tutor)).toEqual(["Quantitative Methods", "Economics", "Corporate Issuers", "Financial Statement Analysis"]);
    expect(cardTitles(topicSection(tutor, topic))).toContain(title);
    await act(async () => tree!.unmount());

    cloud.drafts.delete(moduleId);
    cloud.published.add(moduleId);
    const published = (await render("student")).root;
    expect(topicNames(published)).toEqual(["Quantitative Methods", topic]);
    expect(cardTitles(topicSection(published, topic))).toEqual([title]);
  });

  it("shows a published Economics test in its own group, labelled by topic", async () => {
    cloud.published.add("e08-exchange-rate-calculations");
    const root = (await render("student")).root;
    expect(topicSection(root, "Economics").findAll((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-card"))
      .map((card) => textOf(card.findByType("h4")))[0]).toBe("Exchange Rate Calculations");
    expect(textOf(root.findByProps({ className: "mock-hub__summary" }))).toContain("2 of 5 done overall");
  });

  it("heads each topic with its progress, average and what needs attention", async () => {
    const quant = topicSection((await render("student")).root, "Quantitative Methods");
    expect(textOf(quant.findByProps({ className: "mock-topic__stats" }))).toBe("2 of 4 done · avg 6.0/8");
    const badges = quant.findByProps({ className: "mock-topic__badges" }).findAllByType("li").map(textOf);
    expect(badges).toEqual(["1 due", "1 to repair"]);
  });

  it.each([
    ["Economics", "e08-exchange-rate-calculations"],
    ["Financial Statement Analysis", "fsa12-financial-statement-modeling"],
  ])("switches to %s and remembers the choice on this device", async (topic, moduleId) => {
    cloud.published.add(moduleId);
    const root = (await render("student")).root;
    const option = (label: string) => root.find((node) => node.type === "button"
      && node.props.className === "mock-switch__option" && textOf(node).startsWith(label));
    expect(option("All topics").props["aria-pressed"]).toBe(true);
    expect(textOf(option(topic))).toBe(topic + "1 to do");
    await act(async () => option(topic).props.onClick());
    expect(topicNames(root)).toEqual([topic]);
    expect(JSON.parse(storage.get("hamad-mock-hub-view")!)).toMatchObject({ topic, open: { [topic]: true } });
    await act(async () => tree!.unmount());
    expect(topicNames((await render("student")).root)).toEqual([topic]);
  });

  it("shows FSA scores and trends with first try and final interpreted separately", async () => {
    const moduleId = "fsa12-financial-statement-modeling";
    cloud.attempts.set(moduleId, attempt(moduleId, { attemptNumber: 2, firstTryScore: 6, score: 8 }));
    await act(async () => { tree = create(<ModuleMockScores uid="student-1" role="student" />); });
    const root = tree!.root;

    const trend = root.findByProps({ "aria-labelledby": "mock-trend-financial-statement-analysis" });
    expect(textOf(trend)).toContain("avg first try 6.0/8 · 1 graded");
    expect(textOf(trend.findByType("li"))).toBe("6/8FSA12");
    const row = root.find((node) => node.type === "li" && String(node.props.className).startsWith("mock-scores__row")
      && textOf(node).includes("FSA12"));
    expect(textOf(row.findByProps({ className: "mock-scores__value" }))).toBe("6/8 → final 8/8");
  });

  it("folds a topic and its Done list open and closed", async () => {
    const root = (await render("student")).root;
    const quant = () => topicSection(root, "Quantitative Methods");
    const toggle = () => quant().find((node) => node.type === "button" && node.props.className === "mock-topic__toggle");
    const body = () => quant().findByProps({ className: "mock-topic__body" });
    const doneToggle = () => quant().find((node) => node.type === "button" && node.props.className === "mock-done__toggle");
    // Open by default while the topic has tests to take; the Done list starts folded.
    expect(toggle().props["aria-expanded"]).toBe(true);
    expect(body().props.hidden).toBe(false);
    expect(textOf(doneToggle())).toBe("Done (1)");
    expect(doneToggle().props["aria-expanded"]).toBe(false);
    await act(async () => doneToggle().props.onClick());
    expect(doneToggle().props["aria-expanded"]).toBe(true);
    await act(async () => toggle().props.onClick());
    expect(toggle().props["aria-expanded"]).toBe(false);
    expect(body().props.hidden).toBe(true);
  });

  it("starts a topic folded once every test in it is finished", async () => {
    cloud.published = new Set(["m02-time-value-of-money"]);
    const quant = topicSection((await render("student")).root, "Quantitative Methods");
    expect(quant.find((node) => node.type === "button" && node.props.className === "mock-topic__toggle").props["aria-expanded"]).toBe(false);
  });

  it("lists this week's tests and tags them, linking each to its test", async () => {
    cloud.published.add("e07-capital-flows-fx-market");
    const root = (await render("student", {
      thisWeek: { week: 5, moduleIds: ["e06-international-trade", "e07-capital-flows-fx-market", "e08-exchange-rate-calculations"] },
    })).root;
    const strip = root.findByProps({ className: "mock-week" });
    expect(textOf(strip)).toContain("Week 5 of the plan");
    expect(textOf(strip.findByProps({ className: "mock-week__count" }))).toBe("0 of 1 done");
    const items = strip.findAll((node) => String(node.props.className ?? "") === "mock-week__item");
    expect(items.map((item) => item.type)).toEqual(["div", "button", "div"]);
    expect(textOf(items[0])).toContain("Not published yet");
    expect(textOf(items[1])).toBe("EC7Capital Flows and the FX MarketNot started");
    const card = root.find((node) => node.type === "li" && String(node.props.className ?? "").startsWith("mock-card")
      && textOf(node.findByType("h4")) === "Capital Flows and the FX Market");
    expect(textOf(card)).toContain("This week");
    await act(async () => items[1].props.onClick());
    expect(root.findAll((node) => node.props.id === "mock-start-title")).toHaveLength(1);
  });

  it("offers the practice set for a weak test's curriculum module", async () => {
    cloud.practiceModuleIds = ["m014-fiscal-tools", "m002-return-types"];
    const onPracticeModule = vi.fn();
    const root = (await render("student", { onPracticeModule })).root;
    const card = root.find((node) => node.type === "li" && String(node.props.className ?? "").includes("is-weak"));
    const practise = card.findByProps({ className: "mock-card__action" }).find((node) => node.type === "button" && textOf(node).includes("Practise"));
    expect(textOf(practise)).toBe("Practise this module");
    await act(async () => practise.props.onClick());
    // QM1 covers curriculum Modules 001 and 002; the assigned set for 002 is the target.
    expect(onPracticeModule).toHaveBeenCalledWith("m002-return-types");
  });

  it("keeps the repair line without a practice button when no set covers the module", async () => {
    cloud.practiceModuleIds = ["m014-fiscal-tools"];
    const root = (await render("student", { onPracticeModule: vi.fn(), onOpenMistakes: vi.fn(), onOpenRepair: vi.fn() })).root;
    const card = root.find((node) => node.type === "li" && String(node.props.className ?? "").includes("is-weak"));
    expect(textOf(card.findByProps({ className: "mock-card__repair" }))).toBe("First try below 6/8: repair before moving on.");
    expect(card.findAll((node) => node.type === "button" && textOf(node).includes("Practise"))).toHaveLength(0);
    const repairItem = root.findByProps({ className: "mock-next__item mock-next__item--repair" });
    expect(repairItem.findAllByType("button").map(textOf)).toEqual(["Mistake Review", "Repair queue"]);
  });
});
