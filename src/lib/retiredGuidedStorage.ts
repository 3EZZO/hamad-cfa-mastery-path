const GUIDED_DATABASE = "hamad-cfa-tutor-workspace-v1";
const GUIDED_WORKSPACE_PREFIX = "hamad-session-workspace:";
const GUIDED_PREFERENCES = new Set([
  "hamad-session-density",
  "hamad-session-high-contrast",
  "hamad-session-hide-coaching",
  "hamad-session-equal-columns",
  "hamad-session-reader-size",
]);

type CleanupResult = "deleted" | "blocked" | "unavailable" | "error";

/** Retire the legacy Guided cache on tutor startup, independently of PDF storage. */
export async function cleanupRetiredGuidedStorage(): Promise<CleanupResult> {
  if (typeof window === "undefined") return "unavailable";

  try {
    const storage = window.localStorage;
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key && (key.startsWith(GUIDED_WORKSPACE_PREFIX) || GUIDED_PREFERENCES.has(key))) {
        storage.removeItem(key);
      }
    }
  } catch {
    // Storage can be restricted by the browser. Still try IndexedDB.
  }

  try {
    const request = window.indexedDB?.deleteDatabase(GUIDED_DATABASE);
    if (!request) return "unavailable";
    return await new Promise<CleanupResult>(resolve => {
      request.onsuccess = () => resolve("deleted");
      request.onerror = () => resolve("error");
      // The deletion may complete after an old tab closes. A later startup can retry.
      request.onblocked = () => resolve("blocked");
    });
  } catch {
    return "error";
  }
}
