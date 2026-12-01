import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupRetiredGuidedStorage } from "./retiredGuidedStorage";

const guidedKeys = [
  "hamad-session-workspace:session-01:core",
  "hamad-session-workspace:session-02:standard",
  "hamad-session-density",
  "hamad-session-high-contrast",
  "hamad-session-hide-coaching",
  "hamad-session-equal-columns",
  "hamad-session-reader-size",
];
const otherKeys = [
  "hamad-teaching-host:tutor:session-01",
  "hamad-pdf-topics:tutor",
  "hamad-session-theme",
  "hamad-mastery-theme",
  "hamad-session-reader-size:other",
  "hamad-practice-coach",
];

function setup() {
  const items = new Map([...guidedKeys, ...otherKeys].map(key => [key, "retained data"]));
  const request = { onsuccess: () => {}, onerror: () => {}, onblocked: () => {} };
  const deleteDatabase = vi.fn(() => request);
  vi.stubGlobal("window", {
    localStorage: {
      get length() { return items.size; },
      key: (index: number) => [...items.keys()][index] ?? null,
      removeItem: (key: string) => { items.delete(key); },
    },
    indexedDB: { deleteDatabase },
  });
  return { items, deleteDatabase, request };
}

afterEach(() => vi.unstubAllGlobals());

describe("retired Guided device storage", () => {
  it("cleans only the retired database and preference keys, even when called twice", async () => {
    const { items, deleteDatabase, request } = setup();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = cleanupRetiredGuidedStorage();
      request.onsuccess();
      await expect(result).resolves.toBe("deleted");
    }
    expect(deleteDatabase.mock.calls).toEqual([
      ["hamad-cfa-tutor-workspace-v1"], ["hamad-cfa-tutor-workspace-v1"],
    ]);
    expect([...items.keys()]).toEqual(otherKeys);
  });

  it("returns immediately when an old tab blocks deletion and allows a later attempt", async () => {
    const { deleteDatabase, request } = setup();
    const blocked = cleanupRetiredGuidedStorage();
    request.onblocked();
    await expect(blocked).resolves.toBe("blocked");
    const retry = cleanupRetiredGuidedStorage();
    request.onsuccess();
    await expect(retry).resolves.toBe("deleted");
    expect(deleteDatabase).toHaveBeenCalledTimes(2);
  });

  it("tolerates denied local storage and an IndexedDB error independently", async () => {
    const { deleteDatabase, request } = setup();
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Storage disabled", "SecurityError"); },
    });
    const result = cleanupRetiredGuidedStorage();
    request.onerror();
    await expect(result).resolves.toBe("error");
    expect(deleteDatabase).toHaveBeenCalledOnce();
  });

  it("can run when IndexedDB is missing", async () => {
    vi.stubGlobal("window", {});
    await expect(cleanupRetiredGuidedStorage()).resolves.toBe("unavailable");
  });
});
