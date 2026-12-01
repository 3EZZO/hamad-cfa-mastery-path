import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfTeachingWorkspace } from "../features/teachingMaterials/PdfTeachingWorkspace";
import { pdfSessionLogId } from "../lib/pdfSessionRecord";
import { createDefaultState } from "../lib/storage";
import { getTutorSession, TUTOR_SESSION_NUMBERS } from "../lib/tutorSessionCatalog";
import type { TrackerState } from "../types";
import TutorSessionWorkspace from "./TutorSessionWorkspace";

const service = vi.hoisted(() => ({
  listMaterials: vi.fn(async () => []),
  listVersions: vi.fn(async () => []),
  listDetails: vi.fn(async () => []),
  loadTeachingEnvelope: vi.fn(async () => null),
  loadLessonPath: vi.fn(async () => ({ stops: [], revision: 0 })),
  saveTeachingEnvelope: vi.fn(async (draft: object, revision: number) => ({ ...draft, revision: revision + 1 })),
}));

vi.mock("../lib/cloudTeachingMaterials", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/cloudTeachingMaterials")>()),
  teachingMaterialService: () => service,
}));
vi.mock("../lib/cloud", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/cloud")>()),
  listActiveStudentMembers: async () => [],
}));
vi.mock("./ThemeToggle", () => ({ ThemeToggle: () => null, useSessionThemeScope: vi.fn() }));

let tree: ReactTestRenderer | undefined;
let tracker: TrackerState;
const location = { hash: "" };
const windowEvents = new EventTarget();
const storage = new Map<string, string>();
const updateTracker = (recipe: (current: TrackerState) => TrackerState) => { tracker = recipe(tracker); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-03T06:00:00Z"));
  vi.clearAllMocks();
  tracker = createDefaultState();
  storage.clear();
  location.hash = "#live/session-03";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", {
    location,
    history: { replaceState: (_state: unknown, _title: string, hash: string) => { location.hash = hash; } },
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
    setInterval, clearInterval, setTimeout, clearTimeout,
  });
  vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  });
});

afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openWorkspace() {
  await act(async () => {
    tree = create(<TutorSessionWorkspace
      userUid="tutor" tracker={tracker} updateTracker={updateTracker} notify={vi.fn()} onExit={vi.fn()}
    />);
  });
}

function activePdf() {
  return tree!.root.findAllByType(PdfTeachingWorkspace).find(node => node.props.active)!.props;
}

function sessionButtons() {
  return tree!.root.findByProps({ className: "ls-session-switcher__tabs" }).findAllByType("button");
}

function sessionButton(number: number) {
  return sessionButtons()[TUTOR_SESSION_NUMBERS.indexOf(number)]!;
}

describe("PDF Session Mode", () => {
  it("opens a deep link directly in the empty PDF library and follows hash changes", async () => {
    await openWorkspace();
    expect(activePdf()).toMatchObject({ sessionNumber: 3, runId: "session-03", sessionLabel: "Session 03" });
    expect(sessionButtons()).toHaveLength(TUTOR_SESSION_NUMBERS.length);
    expect(sessionButton(3).props["aria-pressed"]).toBe(true);
    expect(JSON.stringify(tree!.toJSON())).toContain("No PDFs yet.");
    expect(tree!.root.findAllByProps({ "aria-label": "Teaching surface" })).toHaveLength(0);
    expect(tree!.root.findAllByType("input").map(node => node.props.accept)).not.toContain("application/json,.json");
    expect(service.saveTeachingEnvelope).not.toHaveBeenCalled();

    await act(async () => {
      location.hash = "#live/session-04";
      windowEvents.dispatchEvent(new Event("hashchange"));
    });
    expect(activePdf()).toMatchObject({ sessionNumber: 4, runId: "session-04" });
    expect(sessionButton(4).props["aria-pressed"]).toBe(true);
  });

  it("pauses the old clock, retains its elapsed time, and saves it under its own session after a switch", async () => {
    await openWorkspace();
    await act(async () => activePdf().hostClock.timer.start());
    await act(async () => { vi.advanceTimersByTime(3_000); });
    await act(async () => sessionButton(4).props.onClick());
    expect(location.hash).toBe("#live/session-04");
    expect(activePdf().hostClock.timer.current()).toMatchObject({ status: "idle", elapsedBeforeRunMs: 0 });

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(service.saveTeachingEnvelope.mock.calls.at(-1)![0]).toMatchObject({
      runId: "session-03", status: "paused", clock: { elapsedBeforeRunMs: 3_000 },
    });

    await act(async () => sessionButton(3).props.onClick());
    expect(location.hash).toBe("#live/session-03");
    expect(activePdf().hostClock.timer.current()).toMatchObject({ status: "paused", elapsedBeforeRunMs: 3_000 });
  });

  it("keeps rehearsals scoped to the selected session and records only an explicit PDF summary", async () => {
    await openWorkspace();
    await act(async () => activePdf().onRehearsalChange(true));
    expect(activePdf().rehearsal).toBe(true);
    expect(tree!.root.findByProps({ "aria-label": "Finish PDF teaching" }).props.disabled).toBe(true);
    expect(tracker.sessionLogs).toEqual([]);

    await act(async () => sessionButton(4).props.onClick());
    expect(activePdf().rehearsal).toBe(false);
    await act(async () => activePdf().onRecordSession({
      durationMinutes: 35, outcome: "Reviewed the exhibits", nextAction: "Revisit page 3", completeTask: true,
    }));
    expect(tracker.sessionLogs).toMatchObject([{ id: pdfSessionLogId(4), sessionNumber: 4, durationMinutes: 35 }]);
    expect(tracker.taskCompletions[getTutorSession(4).taskId]).toBe(true);
    expect(service.saveTeachingEnvelope).not.toHaveBeenCalled();
  });
});
