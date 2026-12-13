import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackerState } from "../types";
import { createDefaultState, loadPendingSync, loadState, saveState, TRACKER_SCHEDULE_VERSION } from "../lib/storage";
import { useTrackerSync, type TrackerSyncController } from "./useTrackerSync";

const cloud = vi.hoisted(() => ({
  getCloudConfigurationStatus: vi.fn(),
  observeAuth: vi.fn(),
  observeCurrentProjectMember: vi.fn(),
  subscribeToCloudTracker: vi.fn(),
  subscribeToPrivateTutorNotes: vi.fn(),
  initializeCloudTracker: vi.fn(),
  saveCloudTracker: vi.fn(),
  replaceCloudTracker: vi.fn(),
  signOutCloud: vi.fn(),
  mapCloudError: (error: Error) => error,
}));
vi.mock("../lib/cloud", () => cloud);
vi.mock("../lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/storage")>();
  return { ...actual, loadPendingSync: vi.fn(actual.loadPendingSync), loadState: vi.fn(actual.loadState) };
});

let sync: TrackerSyncController;
let tree: ReactTestRenderer | undefined;

function Probe({ tick }: { tick: number }) {
  sync = useTrackerSync();
  return <span>{tick}</span>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function state(...tasks: string[]): TrackerState {
  return { ...createDefaultState(), taskCompletions: Object.fromEntries(tasks.map(id => [id, true])) };
}

function snapshot(data: TrackerState | null) {
  cloud.subscribeToCloudTracker.mock.lastCall![0](
    data && { revision: 1, state: data }, TRACKER_SCHEDULE_VERSION,
  );
}

async function connect(initial?: TrackerState) {
  cloud.getCloudConfigurationStatus.mockReturnValue({ configured: true });
  cloud.observeAuth.mockImplementation(listener => {
    listener({ uid: "synthetic" });
    return vi.fn();
  });
  cloud.observeCurrentProjectMember.mockImplementation(listener => {
    listener({ active: true, role: "tutor" });
    return vi.fn();
  });
  await act(async () => { tree = create(<Probe tick={0} />); });
  if (initial) await act(async () => snapshot(initial));
}

function edit(task: string) {
  sync.updateTracker(current => ({
    ...current, taskCompletions: { ...current.taskCompletions, [task]: true },
  }));
}

function advance(ms: number) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe("useTrackerSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    cloud.getCloudConfigurationStatus.mockReturnValue({ configured: false });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("navigator", { onLine: true });
    const store = new Map<string, string>();
    vi.stubGlobal("window", Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => store.delete(key),
      },
      setTimeout,
      clearTimeout,
    }));
  });
  afterEach(async () => {
    if (tree) await act(async () => tree!.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reads the stored tracker and the queued change once, not on every render", async () => {
    await act(async () => { tree = create(<Probe tick={0} />); });
    for (let tick = 1; tick <= 3; tick += 1) {
      await act(async () => tree!.update(<Probe tick={tick} />));
    }
    expect(loadPendingSync).toHaveBeenCalledTimes(1);
    expect(loadState).toHaveBeenCalledTimes(1);
  });

  it("rebases only pre-snapshot edits from the saved tracker", async () => {
    saveState(state("stale"));
    await connect();
    expect(sync.trackerReady).toBe(true);
    await act(async () => edit("local"));
    expect(loadPendingSync()?.baseState.taskCompletions).toEqual({ stale: true });
    await act(async () => snapshot(state("remote")));
    expect(sync.tracker.taskCompletions).toEqual({ remote: true, local: true });
  });

  it("waits for the first snapshot on a fresh online device", async () => {
    await connect();
    expect(sync.trackerReady).toBe(false);
    await act(async () => snapshot(state("remote")));
    expect(sync.trackerReady).toBe(true);
    expect(sync.tracker.taskCompletions).toEqual({ remote: true });
  });

  it.each([
    { received: false, expected: "loading" },
    { received: true, expected: "synced" },
  ])("reconnects with an empty queue as $expected (snapshot received: $received)", async ({ received, expected }) => {
    await connect(received ? state("remote") : undefined);
    if (!received) {
      // A missing document enables flushing, but failed creation leaves no baseline.
      cloud.initializeCloudTracker.mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "network-unavailable" }));
      await act(async () => snapshot(null));
    }
    vi.stubGlobal("navigator", { onLine: false });
    await act(async () => { window.dispatchEvent(new Event("offline")); });
    expect(sync.syncStatus).toBe("offline");
    vi.stubGlobal("navigator", { onLine: true });
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await advance(0);
    expect(sync.syncStatus).toBe(expected);
    expect(cloud.saveCloudTracker).not.toHaveBeenCalled();
  });

  it("rebases a newer edit on creation and flushes it against the created revision", async () => {
    const init = deferred<{ created: boolean; envelope: { revision: number; state: TrackerState } }>();
    cloud.initializeCloudTracker.mockReturnValueOnce(init.promise);
    saveState(state("initial"));
    await connect();
    await act(async () => { edit("first"); snapshot(null); });
    await act(async () => edit("second"));
    await advance(500);
    expect(cloud.saveCloudTracker).not.toHaveBeenCalled();
    const envelope = { revision: 1, state: state("initial", "first", "server") };
    await act(async () => init.resolve({ created: true, envelope }));
    const expected = state("initial", "first", "server", "second").taskCompletions;
    expect(sync.tracker.taskCompletions).toEqual(expected);
    expect(loadPendingSync()?.baseRevision).toBe(1);
    cloud.saveCloudTracker.mockResolvedValueOnce({ envelope: { revision: 2, state: sync.tracker } });
    await advance(0);
    expect(cloud.saveCloudTracker).toHaveBeenCalledWith(expect.objectContaining({ taskCompletions: expected }), envelope);
    expect(loadPendingSync()).toBeNull();
  });

  it("preserves the first edit made after initialization starts with no queue", async () => {
    const init = deferred<unknown>();
    cloud.initializeCloudTracker.mockReturnValueOnce(init.promise);
    saveState(state("cached"));
    await connect();
    await act(async () => snapshot(null));
    await act(async () => edit("new"));
    await act(async () => init.resolve({ created: true, envelope: { revision: 1, state: state("cached") } }));
    expect(sync.tracker.taskCompletions).toEqual({ cached: true, new: true });
    expect(loadPendingSync()?.localState).toEqual(sync.tracker);
  });

  it("waits for a save and retains edits from both phases of replacement", async () => {
    const save = deferred<unknown>();
    const replace = deferred<unknown>();
    cloud.saveCloudTracker.mockReturnValueOnce(save.promise);
    cloud.replaceCloudTracker.mockReturnValueOnce(replace.promise);
    await connect(state());
    await act(async () => edit("old"));
    await advance(450);
    const target = state("reset");
    let done!: Promise<void>;
    await act(async () => {
      done = sync.replaceTrackerAuthoritatively(target);
      edit("waiting");
    });
    expect(cloud.replaceCloudTracker).not.toHaveBeenCalled();
    await act(async () => save.resolve({ envelope: { revision: 2, state: state("old", "remote") } }));
    expect(cloud.replaceCloudTracker).toHaveBeenCalledTimes(1);
    await act(async () => edit("during"));
    await advance(500);
    expect(cloud.saveCloudTracker).toHaveBeenCalledTimes(1);
    await act(async () => { replace.resolve({ revision: 3, state: target }); await done; });
    expect(sync.tracker.taskCompletions).toEqual({ reset: true, waiting: true, during: true });
    expect(loadPendingSync()).toMatchObject({ baseRevision: 3, baseState: target, localState: sync.tracker });
    cloud.saveCloudTracker.mockResolvedValueOnce({ envelope: { revision: 4, state: sync.tracker } });
    await advance(0);
    expect(loadPendingSync()).toBeNull();
    expect(sync.syncStatus).toBe("synced");
  });

  it("keeps both earlier and intervening edits when replacement fails", async () => {
    const replace = deferred<unknown>();
    cloud.replaceCloudTracker.mockReturnValueOnce(replace.promise);
    await connect(state());
    let done!: Promise<void>;
    await act(async () => {
      edit("earlier");
      done = sync.replaceTrackerAuthoritatively(state("reset"));
      edit("during");
    });
    await act(async () => {
      replace.reject(new Error("failed"));
      await expect(done).rejects.toThrow("failed");
    });
    expect(sync.tracker.taskCompletions).toEqual({ earlier: true, during: true });
    expect(loadPendingSync()?.localState).toEqual(sync.tracker);
    expect(sync.authoritativeReplaceBusy).toBe(false);
  });

  it("waits for the active save before signing out", async () => {
    const save = deferred<unknown>();
    cloud.saveCloudTracker.mockReturnValueOnce(save.promise);
    await connect(state());
    await act(async () => edit("task"));
    await advance(450);
    let done!: Promise<void>;
    await act(async () => { done = sync.signOut(); });
    expect(cloud.signOutCloud).not.toHaveBeenCalled();
    await act(async () => {
      save.resolve({ envelope: { revision: 2, state: sync.tracker } });
      await done;
    });
    expect(cloud.signOutCloud).toHaveBeenCalledTimes(1);
    expect(loadPendingSync()).toBeNull();
  });

  it("ignores a late save after an external sign-out", async () => {
    const save = deferred<unknown>();
    cloud.saveCloudTracker.mockReturnValueOnce(save.promise);
    await connect(state());
    await act(async () => edit("local"));
    await advance(450);
    await act(async () => { cloud.observeAuth.mock.lastCall![0](null); });
    await act(async () => save.resolve({ envelope: { revision: 2, state: state("late") } }));
    expect(sync.syncStatus).toBe("loading");
    expect(sync.tracker.taskCompletions).toEqual({ local: true });
    expect(loadPendingSync()?.localState).toEqual(sync.tracker);
  });

  it("ignores a late replacement when a different user signs in", async () => {
    const replace = deferred<unknown>();
    cloud.replaceCloudTracker.mockReturnValueOnce(replace.promise);
    await connect(state("original"));
    let done!: Promise<void>;
    await act(async () => { done = sync.replaceTrackerAuthoritatively(state("reset")); });
    await act(async () => { cloud.observeAuth.mock.lastCall![0]({ uid: "other" }); });
    await act(async () => snapshot(state("current")));
    await act(async () => { replace.resolve({ revision: 2, state: state("reset") }); await done; });
    expect(sync.tracker.taskCompletions).toEqual({ current: true });
    expect(sync.authoritativeReplaceBusy).toBe(false);
    expect(loadState()).toEqual(sync.tracker);
  });

  it("ignores initialization after unmount without rewriting storage or scheduling work", async () => {
    const init = deferred<unknown>();
    cloud.initializeCloudTracker.mockReturnValueOnce(init.promise);
    await connect();
    await act(async () => { snapshot(null); edit("local"); });
    await act(async () => tree!.unmount());
    tree = undefined;
    init.resolve({ created: true, envelope: { revision: 1, state: state("late") } });
    await advance(500);
    expect(loadState().taskCompletions).toEqual({ local: true });
    expect(loadPendingSync()?.localState).toEqual(loadState());
    expect(cloud.saveCloudTracker).not.toHaveBeenCalled();
  });
});
