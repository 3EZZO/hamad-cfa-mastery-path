import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockAttempt, MockTestMeta } from "../../lib/mockTestContent";

function meta(moduleId: string, status: MockTestMeta["status"]): MockTestMeta {
  return {
    schemaVersion: 1, moduleId, title: `Test ${moduleId}`, version: "2026-10-04.1", status, questionCount: 8,
    durationSeconds: 720, updatedBy: "tutor-1", updatedAtClient: "", publishedAtClient: null,
  };
}

function attempt(moduleId: string, overrides: Partial<MockAttempt> = {}): MockAttempt {
  return {
    id: `student-1_${moduleId}`, uid: "student-1", moduleId, testVersion: "1", attemptNumber: 1, status: "submitted",
    startedAtMs: 0, lastSeenAtMs: 0, answers: [], flags: [], incidents: [], keystrokes: [], submittedAtMs: 300_000,
    finishReason: "submit", score: 7, correct: null, reviewReleased: false, ...overrides,
  } as unknown as MockAttempt;
}

const state = vi.hoisted(() => ({
  metas: [] as unknown[],
  attempts: [] as unknown[],
  lowConfidence: {} as Record<string, number>,
  confirm: true,
  prompt: null as string | null,
  reminders: [] as unknown[],
  reminderProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../lib/cloudMockTests", () => ({
  listMockTestMetas: vi.fn(async () => state.metas),
  listMockAttempts: vi.fn(async () => state.attempts),
  listMockAttemptHistory: vi.fn(async () => []),
  loadMockTestPackage: vi.fn(async (moduleId: string) => {
    const found = (state.metas as MockTestMeta[]).find((entry) => entry.moduleId === moduleId);
    const low = state.lowConfidence[moduleId] ?? 0;
    return found ? {
      meta: found,
      key: { correct: [0, 0, 0, 0, 0, 0, 0, 0] },
      review: { items: Array.from({ length: 8 }, (_, index) => ({ confidence: index < low ? "Medium" : "High" })) },
    } : null;
  }),
  setMockTestPublished: vi.fn(async (value: MockTestMeta, published: boolean) => ({ ...value, status: published ? "published" : "draft" })),
  resetMockAttempt: vi.fn(), tutorGradeMockAttempt: vi.fn(), uploadMockTestDraft: vi.fn(),
}));
vi.mock("../../lib/cloud", () => ({
  getCloudErrorMessage: () => "error",
  listActiveStudentMembers: vi.fn(async () => [{ uid: "student-1" }]),
}));
vi.mock("../../lib/cloudMockReminders", () => ({
  listMockReminders: vi.fn(async () => state.reminders),
  sendMockReminder: vi.fn(async () => undefined),
  editMockReminder: vi.fn(async () => undefined),
  cancelMockReminder: vi.fn(async () => undefined),
}));
const confirm = vi.fn(async () => state.confirm);
const prompt = vi.fn(async () => state.prompt);
vi.mock("../../components/AppDialog", () => ({ useAppDialog: () => ({ confirm, prompt }) }));
vi.mock("./MockReminderAdmin", () => ({
  MockReminderAdmin: (props: Record<string, unknown>) => { state.reminderProps.push(props); return null; },
}));
vi.mock("./MockAnswerKeyReview", () => ({ MockAnswerKeyReview: () => null }));

import { setMockTestPublished } from "../../lib/cloudMockTests";
import { cancelMockReminder, editMockReminder, sendMockReminder } from "../../lib/cloudMockReminders";
import { daysFromNow, yesterday } from "../../lib/reminderComposer";
import { MockTestAdmin } from "./MockTestAdmin";

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

let tree: ReactTestRenderer | undefined;

async function render(element = <MockTestAdmin notify={vi.fn()} />) {
  await act(async () => { tree = create(element); });
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
  return tree!.root;
}

const topicGroup = (root: ReactTestInstance, topic: string) =>
  root.find((node) => node.type === "section" && node.props["data-fold-id"] === `tests:topic-${topic}`);
const topicCounts = (root: ReactTestInstance, topic: string) =>
  textOf(topicGroup(root, topic).find((node) => node.props.className === "coach-fold__meta"));
const button = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.type === "button" && textOf(node).startsWith(label));

describe("Tutor Admin module tests by topic", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    state.metas = [
      meta("m01-rates-and-returns", "published"),
      meta("e01-firm-and-market-structures", "draft"),
      meta("e02-understanding-business-cycles", "draft"),
      meta("e03-fiscal-policy", "published"),
      meta("ci01-organizational-forms-and-ownership", "published"),
      meta("fsa01-intro-financial-statement-analysis", "published"),
      meta("fsa02-analyzing-income-statements", "draft"),
    ];
    state.attempts = [
      attempt("m01-rates-and-returns"),
      attempt("e03-fiscal-policy"),
      attempt("ci01-organizational-forms-and-ownership"),
      attempt("fsa01-intro-financial-statement-analysis", { score: 6 }),
      // A final attempt: 5/8 first try, then the final.
      attempt("m02-time-value-of-money", { attemptNumber: 2, firstTryScore: 5 }),
    ];
    state.lowConfidence = { "e01-firm-and-market-structures": 1 };
    state.confirm = true;
    state.reminders = [];
    confirm.mockClear();
    vi.mocked(setMockTestPublished).mockClear();
  });
  afterEach(async () => {
    if (tree) await act(async () => tree!.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
  });

  it("groups the modules by topic with upload and publish counts", async () => {
    const root = await render();
    expect(topicCounts(root, "Quantitative Methods")).toBe("1 of 11 uploaded · 1 published");
    const econ = topicGroup(root, "Economics");
    expect(topicCounts(root, "Economics")).toBe("3 of 8 uploaded · 1 published · 2 drafts");
    expect(econ.findAll((node) => node.props.className === "mock-admin__module")).toHaveLength(8);
    expect(topicCounts(root, "Corporate Issuers")).toBe("1 of 7 uploaded · 1 published");
    const fsa = topicGroup(root, "Financial Statement Analysis");
    expect(topicCounts(root, "Financial Statement Analysis")).toBe("2 of 12 uploaded · 1 published · 1 draft");
    expect(fsa.findAll((node) => node.props.className === "mock-admin__module")).toHaveLength(12);
  });

  it("publishes every draft in a topic after one confirmation that lists them", async () => {
    const root = await render();
    await act(async () => button(topicGroup(root, "Economics"), "Publish all drafts (2)").props.onClick());
    const message = (confirm.mock.calls[0] as unknown as [string])[0];
    expect(message).toContain("Publish 2 Economics drafts");
    expect(message).toContain("EC1 The Firm and Market Structures (version 2026-10-04.1, 1 answer below High confidence)");
    expect(message).toContain("EC2 Understanding Business Cycles (version 2026-10-04.1)");
    expect(vi.mocked(setMockTestPublished).mock.calls.map(([value, published]) => [value.moduleId, published])).toEqual([
      ["e01-firm-and-market-structures", true],
      ["e02-understanding-business-cycles", true],
    ]);
  });

  it("publishes FSA drafts without publishing other topics' drafts", async () => {
    const root = await render();
    const fsa = topicGroup(root, "Financial Statement Analysis");
    await act(async () => button(fsa, "Publish all drafts (1)").props.onClick());
    const message = (confirm.mock.calls[0] as unknown as [string])[0];
    expect(message).toContain("Publish 1 Financial Statement Analysis draft");
    expect(message).toContain("FSA2 Analyzing Income Statements");
    expect(setMockTestPublished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ moduleId: "fsa02-analyzing-income-statements", status: "draft" }),
      true,
    );
  });

  it("publishes nothing when the confirmation is declined", async () => {
    state.confirm = false;
    const root = await render();
    await act(async () => button(topicGroup(root, "Economics"), "Publish all drafts").props.onClick());
    expect(setMockTestPublished).not.toHaveBeenCalled();
  });

  it("has no review release: reviews open on submit, so only grading and reset remain", async () => {
    const root = await render();
    expect(root.findAll((node) => node.type === "button" && /Release|Hide review/.test(textOf(node)))).toHaveLength(0);
    expect(textOf(root)).not.toContain("not released");
  });

  it("shows a final attempt with its first try, and a first attempt as the first try", async () => {
    const root = await render();
    const cells = root.findByProps({ className: "mock-table mock-admin__results" }).findAll((node) => node.type === "td").map(textOf);
    expect(cells).toContain("5/8 → final 7/8");
    expect(cells).toContain("7/8 first try");
  });

  it("filters the results table by topic under topic headings", async () => {
    const root = await render();
    const table = () => root.findByProps({ className: "mock-table mock-admin__results" });
    const headings = () => table().findAll((node) => node.props.className === "mock-admin__topic-row").map(textOf);
    const filters = root.find((node) => node.props["aria-label"] === "Show results for");
    expect(headings()).toEqual(["Quantitative Methods", "Economics", "Corporate Issuers", "Financial Statement Analysis"]);
    expect(filters.findAllByType("button").map(textOf)).toEqual([
      "All topics", "Quantitative Methods", "Economics", "Corporate Issuers", "Financial Statement Analysis",
    ]);
    await act(async () => button(filters, "Economics").props.onClick());
    expect(headings()).toEqual(["Economics"]);
    const modules = table().findByType("tbody").findAll((node) => node.type === "tr" && node.props.className === undefined)
      .map((row) => textOf(row.findAllByType("td")[0]));
    expect(modules).toEqual(["Economics · Module 1", "Economics · Module 2", "Economics · Module 3"]);

    await act(async () => button(filters, "Corporate Issuers").props.onClick());
    expect(headings()).toEqual(["Corporate Issuers"]);
    const ciRow = table().findByProps({ id: "mock-result-student-1-ci01-organizational-forms-and-ownership" });
    expect(ciRow.findAllByType("td").map(textOf).slice(0, 3)).toEqual([
      "Corporate Issuers · Module 1", "Completed", "7/8 first try",
    ]);

    await act(async () => button(filters, "Financial Statement Analysis").props.onClick());
    expect(headings()).toEqual(["Financial Statement Analysis"]);
    const fsaRow = table().findByProps({ id: "mock-result-student-1-fsa01-intro-financial-statement-analysis" });
    expect(fsaRow.findAllByType("td").map(textOf).slice(0, 3)).toEqual([
      "FSA · Module 1", "Completed", "6/8 first try",
    ]);
  });

  it.each([
    ["ci-paper-01", "Corporate Issuers Paper", "Corporate Issuers"],
    ["fsa-paper-01", "Financial Statement Analysis Paper", "Financial Statement Analysis"],
  ])("opens the %s result with the appropriate topic filter", async (id, title, filter) => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    state.metas.push({ ...meta(id, "published"), schemaVersion: 2, kind: "paper", questionCount: 45, durationSeconds: 4050 });
    state.attempts.push(attempt(id, { score: 38, questionCount: 45 }));
    const root = await render();
    const filters = root.findByProps({ "aria-label": "Show results for" });
    await act(async () => button(filters, "Economics").props.onClick());
    const paper = root.find((node) => node.type === "article" && node.findAllByType("strong").some((label) => textOf(label) === title));
    await act(async () => button(paper, "Result").props.onClick());
    expect(button(filters, filter).props["aria-pressed"]).toBe(true);
    const result = root.findByProps({ id: `mock-result-student-1-${id}` });
    expect(textOf(result.findAllByType("td")[0]!)).toBe(title);
    expect(root.findByProps({ className: "mock-table mock-admin__results" }).findAll(
      node => node.props.className === "mock-admin__topic-row",
    ).map(textOf)).toEqual([filter, "Mock Exams"]);
    expect(textOf(button(result, "Hide"))).toBe("Hide");
  });
});

describe("Tutor Admin test controls", () => {
  const reminder = (id: string, moduleIds: string[], deadline: string) => ({
    id, studentUid: "student-1", message: `msg ${id}`, deadline, moduleIds, status: "active", createdAtMs: 0, createdBy: "t",
    editedAtMs: null, cancelledAtMs: null, seenAtMs: null, acknowledgedAtMs: null,
  });
  const row = (root: ReactTestInstance, moduleId: string) =>
    root.find((node) => node.type === "article" && node.props.id === `coach-test-${moduleId}`);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    state.metas = [
      meta("e03-fiscal-policy", "published"),
      meta("e06-international-trade", "published"),
      meta("e07-capital-flows-fx-market", "published"),
      meta("e08-exchange-rate-calculations", "published"),
    ];
    state.attempts = [attempt("e03-fiscal-policy")];
    state.reminders = [
      reminder("soon", ["e06-international-trade", "e07-capital-flows-fx-market"], daysFromNow(Date.now(), 3)),
      reminder("late", ["e08-exchange-rate-calculations"], "2026-01-02"),
    ];
    state.confirm = true;
    state.prompt = null;
    state.reminderProps = [];
    confirm.mockClear();
    prompt.mockClear();
    vi.mocked(sendMockReminder).mockClear();
    vi.mocked(editMockReminder).mockClear();
    vi.mocked(cancelMockReminder).mockClear();
  });
  afterEach(async () => {
    if (tree) await act(async () => tree!.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
  });

  it("shows each published test's deadline state with its controls", async () => {
    const root = await render();
    const due = (moduleId: string) =>
      textOf(row(root, moduleId).find((node) => String(node.props.className).startsWith("mock-admin__due")));
    // Hamad has not taken the final attempt yet, so this is the first try.
    expect(due("e03-fiscal-policy")).toBe("Done · 7/8 first try");
    expect(due("e06-international-trade")).toMatch(/^Due .+ · 3 days left$/);
    expect(due("e08-exchange-rate-calculations")).toMatch(/^Overdue · was due /);
    const labels = (moduleId: string) => row(root, moduleId).findAllByType("button").map(textOf);
    expect(labels("e03-fiscal-policy")).toEqual(["View key", "Unpublish", "Result"]);
    expect(labels("e06-international-trade")).toEqual(["View key", "Unpublish", "Remind", "Mark overdue", "Clear deadline"]);
    expect(labels("e08-exchange-rate-calculations")).toEqual(["View key", "Unpublish", "Remind", "Clear deadline"]);
  });

  it("marks a test overdue with a reminder dated yesterday", async () => {
    const root = await render();
    await act(async () => button(row(root, "e06-international-trade"), "Mark overdue").props.onClick());
    expect((confirm.mock.calls[0] as unknown as [string])[0]).toContain("Mark EC6 overdue?");
    expect(sendMockReminder).toHaveBeenCalledWith(expect.objectContaining({
      studentUid: "student-1", moduleIds: ["e06-international-trade"], deadline: yesterday(Date.now()),
    }));
  });

  it("clears a deadline by re-saving a shared reminder without the test, or cancelling it", async () => {
    const root = await render();
    await act(async () => button(row(root, "e06-international-trade"), "Clear deadline").props.onClick());
    expect(editMockReminder).toHaveBeenCalledWith("soon", expect.objectContaining({ moduleIds: ["e07-capital-flows-fx-market"], message: "msg soon" }));
    expect(cancelMockReminder).not.toHaveBeenCalled();
    await act(async () => button(row(root, "e08-exchange-rate-calculations"), "Clear deadline").props.onClick());
    expect(cancelMockReminder).toHaveBeenCalledWith("late");
  });

  it("sets one due date for a topic's pending tests", async () => {
    state.prompt = daysFromNow(Date.now(), 5);
    const root = await render();
    await act(async () => button(topicGroup(root, "Economics"), "Set a due date (3)").props.onClick());
    expect(sendMockReminder).toHaveBeenCalledWith(expect.objectContaining({
      moduleIds: ["e06-international-trade", "e07-capital-flows-fx-market", "e08-exchange-rate-calculations"],
      deadline: state.prompt,
    }));
    const sent = (vi.mocked(sendMockReminder).mock.calls[0] as unknown as [{ message: string }])[0];
    expect(sent.message).toContain("please complete the EC6 International Trade, EC7 Capital Flows and the FX Market and EC8 Exchange Rate Calculations tests");
  });

  it("rejects a past due date", async () => {
    state.prompt = "2026-01-01";
    const root = await render();
    await act(async () => button(topicGroup(root, "Economics"), "Set a due date").props.onClick());
    expect(sendMockReminder).not.toHaveBeenCalled();
    expect(textOf(root.find((node) => node.props.role === "alert"))).toContain("Enter a date from today onwards");
  });

  it("prefills the composer from a row or from Tutor Admin", async () => {
    const root = await render(<MockTestAdmin notify={vi.fn()} reminderPreset={{ moduleIds: ["e07-capital-flows-fx-market"], tone: "overdue" }} />);
    expect(state.reminderProps.at(-1)!.preset).toEqual({ moduleIds: ["e07-capital-flows-fx-market"], tone: "overdue" });
    await act(async () => button(row(root, "e06-international-trade"), "Remind").props.onClick());
    expect(state.reminderProps.at(-1)!.preset).toEqual({ moduleIds: ["e06-international-trade"], tone: "firm" });
  });
});
