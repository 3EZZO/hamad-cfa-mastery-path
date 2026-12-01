import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const firebaseHarness = vi.hoisted(() => {
  const tutorUser = {
    uid: "tutor-uid",
    email: "tutor@example.com",
    displayName: "Mohamed Ali",
    photoURL: null,
    emailVerified: true,
    providerData: [],
  };
  return {
    tutorUser,
    auth: { currentUser: tutorUser as typeof tutorUser | null },
    documents: new Map<string, unknown>(),
    transactionCommits: 0,
    deletes: 0,
  };
});

vi.mock("firebase/app", () => {
  class FirebaseError extends Error {
    readonly code: string;

    constructor(code: string, message = code) {
      super(message);
      this.code = code;
    }
  }
  return {
    FirebaseError,
    getApps: () => [],
    initializeApp: (_options: unknown, name: string) => ({ name }),
  };
});

vi.mock("firebase/auth", () => ({
  GoogleAuthProvider: class {
    setCustomParameters() {}
  },
  getAuth: () => firebaseHarness.auth,
  onAuthStateChanged: () => () => {},
  signInWithEmailAndPassword: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("firebase/firestore", () => {
  const snapshot = (path: string) => ({
    exists: () => firebaseHarness.documents.has(path),
    data: () => structuredClone(firebaseHarness.documents.get(path)),
  });
  return {
    deleteDoc: async (reference: { path: string }) => {
      firebaseHarness.deletes += 1;
      firebaseHarness.documents.delete(reference.path);
    },
    doc: (_firestore: unknown, ...segments: string[]) => ({
      path: segments.join("/"),
    }),
    getDoc: async (reference: { path: string }) => snapshot(reference.path),
    getFirestore: () => ({ kind: "fake-firestore" }),
    onSnapshot: () => () => {},
    runTransaction: async (
      _firestore: unknown,
      callback: (transaction: {
        get: (reference: {
          path: string;
        }) => Promise<ReturnType<typeof snapshot>>;
        set: (reference: { path: string }, value: unknown) => void;
      }) => Promise<unknown>
    ) => {
      const staged = new Map<string, unknown>();
      const result = await callback({
        get: async reference => snapshot(reference.path),
        set: (reference, value) =>
          staged.set(reference.path, structuredClone(value)),
      });
      staged.forEach((value, path) =>
        firebaseHarness.documents.set(path, value)
      );
      firebaseHarness.transactionCommits += 1;
      return result;
    },
  };
});

import { parseCloudEnvelope, saveCloudTracker } from "./cloud";
import { createDefaultState } from "./storage";

beforeEach(() => {
  vi.stubGlobal("window", {});
  firebaseHarness.documents.clear();
  firebaseHarness.transactionCommits = 0;
  firebaseHarness.deletes = 0;
  firebaseHarness.auth.currentUser = firebaseHarness.tutorUser;
  vi.stubEnv("VITE_FIREBASE_API_KEY", "public-api-key");
  vi.stubEnv("VITE_FIREBASE_AUTH_DOMAIN", "example.firebaseapp.com");
  vi.stubEnv("VITE_FIREBASE_PROJECT_ID", "project-202-test");
  vi.stubEnv("VITE_FIREBASE_APP_ID", "1:123:web:abc");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("September schedule cloud migration", () => {
  it("publishes v4 through the normal transaction while preserving a concurrent v2 edit", async () => {
    const path = "programs/project-202/tracker/current";
    const original = {
      state: {
        ...createDefaultState(),
        scheduleVersion: "weekly-saturday-v2",
        taskCompletions: { "w21-independent-1": true },
      },
      revision: 4,
      updatedBy: "tutor-uid",
      updatedAtClient: "2026-09-08T06:00:00.000Z",
    };
    const base = parseCloudEnvelope(original);
    firebaseHarness.documents.set(path, {
      ...original,
      revision: 5,
      state: {
        ...original.state,
        taskCompletions: {
          ...original.state.taskCompletions,
          "w22-independent-1": true,
        },
      },
    });

    const saved = await saveCloudTracker(base.state, base);
    expect(saved.merged).toBe(true);
    expect(saved.envelope.revision).toBe(6);
    expect(saved.envelope.state.scheduleVersion).toBe("weekly-saturday-v4");
    expect(saved.envelope.state.taskCompletions).toMatchObject({
      "w21-independent-1": true,
      "w22-independent-1": true,
      "legacy-v2-w21-independent-1": true,
      "legacy-v2-w22-independent-1": true,
    });
    expect(firebaseHarness.documents.get(path)).toEqual(saved.envelope);
    expect(firebaseHarness.transactionCommits).toBe(1);
    expect(firebaseHarness.deletes).toBe(0);
  });
});
