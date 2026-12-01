import {
  FirebaseError,
  getApps,
  initializeApp,
  type FirebaseOptions,
} from "firebase/app";
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  runTransaction,
  setDoc,
  type Firestore,
} from "firebase/firestore";
import type { PrivateTutorNote, TrackerState } from "../types";
import { mergeTrackerStates } from "./stateMerge";
import { normalizePrivateTutorNotes, normalizeState } from "./storage";
import { preservePreRescheduleBackup } from "./scheduleMigration";
import type { ProjectRole } from "./permissions";
import {
  parsePracticeAssignment,
  parsePracticeBankDraft,
  parsePracticeQuestionState,
  parsePracticeRun,
  parsePublishedPracticeBank,
  practiceBankStorageId,
  PracticeContentError,
  type PracticeAssignment,
  type PracticeBankDraft,
  type PracticeQuestionState,
  type PracticeRun,
  type PublishedPracticeBank,
} from "./practiceContent";

const FIREBASE_APP_NAME = "project-202-cloud";
const PROGRAM_ID = "project-202";

export const CLOUD_TRACKER_DOCUMENT_PATH =
  "programs/project-202/tracker/current" as const;
export const PRIVATE_TUTOR_NOTES_DOCUMENT_PATH =
  "programs/project-202/tutorPrivate/notes" as const;
export const PRACTICE_BANK_COLLECTION_PATH =
  "programs/project-202/practiceBanks" as const;
export const PRACTICE_ASSIGNMENT_DOCUMENT_PATH =
  "programs/project-202/practiceAssignments/current" as const;

export const REQUIRED_FIREBASE_ENV_KEYS = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_APP_ID",
] as const;

export const OPTIONAL_FIREBASE_ENV_KEYS = [
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_MEASUREMENT_ID",
] as const;

export type FirebaseEnvironmentKey =
  | (typeof REQUIRED_FIREBASE_ENV_KEYS)[number]
  | (typeof OPTIONAL_FIREBASE_ENV_KEYS)[number];

export interface CloudConfigurationStatus {
  configured: boolean;
  missingKeys: Array<(typeof REQUIRED_FIREBASE_ENV_KEYS)[number]>;
  missingOptionalKeys: Array<(typeof OPTIONAL_FIREBASE_ENV_KEYS)[number]>;
}

export interface CloudUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  emailVerified: boolean;
  providerIds: string[];
}

export interface ProjectMember {
  uid: string;
  role: ProjectRole;
  active: boolean;
}

export interface CloudEnvelope {
  state: TrackerState;
  revision: number;
  updatedBy: string;
  updatedAtClient: string;
}

export interface CloudRevisionBase {
  state: TrackerState;
  revision: number;
}

export interface CloudInitializationResult {
  envelope: CloudEnvelope;
  created: boolean;
}

export interface CloudSaveResult {
  envelope: CloudEnvelope;
  merged: boolean;
  initialized: boolean;
  previousRevision: number;
}

export type CloudUnsubscribe = () => void;

export type CloudErrorCode =
  | "configuration-missing"
  | "browser-required"
  | "authentication-required"
  | "invalid-cloud-data"
  | "invalid-practice-content"
  | "invalid-membership"
  | "invalid-tutor-content"
  | "conflict-base-missing"
  | "permission-denied"
  | "popup-blocked"
  | "popup-cancelled"
  | "invalid-credentials"
  | "provider-disabled"
  | "user-disabled"
  | "too-many-requests"
  | "unauthorized-domain"
  | "network-unavailable"
  | "service-unavailable"
  | "unknown";

const FRIENDLY_ERROR_MESSAGES: Record<CloudErrorCode, string> = {
  "configuration-missing":
    "Cloud sync has not been configured for this deployment.",
  "browser-required": "Cloud sync is available only in the browser.",
  "authentication-required": "Sign in before using cloud sync.",
  "invalid-cloud-data":
    "The saved cloud record is not a valid Hamad CFA Mastery tracker.",
  "invalid-practice-content":
    "The practice bank or practice record is invalid and was not saved.",
  "invalid-membership":
    "This account's Hamad CFA Mastery membership record is invalid. Ask the tutor to check Firebase.",
  "invalid-tutor-content":
    "The imported mock test content is invalid and was not saved.",
  "conflict-base-missing":
    "The cloud tracker changed before this device finished loading it. Refresh and try again.",
  "permission-denied":
    "Firebase denied this cloud operation. Verify the account membership and deployed Firestore rules.",
  "popup-blocked":
    "The sign-in popup was blocked. Allow popups for this site and try again.",
  "popup-cancelled": "Google sign-in was cancelled.",
  "invalid-credentials": "The email or password is incorrect.",
  "provider-disabled":
    "This sign-in method is not enabled in the Firebase project.",
  "user-disabled": "This account has been disabled.",
  "too-many-requests":
    "Too many sign-in attempts were made. Wait a moment and try again.",
  "unauthorized-domain":
    "This website address is not authorized for Firebase sign-in.",
  "network-unavailable":
    "Cloud sync could not reach the network. Check the connection and try again.",
  "service-unavailable":
    "Cloud sync is temporarily unavailable. Your browser copy is still available.",
  unknown: "Cloud sync could not complete the request. Please try again.",
};

export class CloudClientError extends Error {
  readonly code: CloudErrorCode;

  constructor(code: CloudErrorCode, cause?: unknown) {
    super(FRIENDLY_ERROR_MESSAGES[code], { cause });
    this.name = "CloudClientError";
    this.code = code;
  }
}

interface FirebaseServices {
  auth: Auth;
  firestore: Firestore;
}

/** Fixed local emulator ports; they match `emulators` in firebase.json. */
export const CLOUD_EMULATOR_PORTS = { auth: 9099, firestore: 8080 } as const;

export interface CloudEmulatorTarget {
  host: string;
  ports: typeof CLOUD_EMULATOR_PORTS;
}

/**
 * Local-only redirection to the Firebase emulators. It is honoured only for a
 * `demo-` project (which has no live backend) on a loopback host, and fails
 * closed otherwise, so a misconfigured build can never send emulator-test
 * traffic to — or mistake test data for — the live project.
 */
export function getCloudEmulatorTarget(): CloudEmulatorTarget | null {
  const raw = import.meta.env.VITE_FIREBASE_EMULATOR_HOST;
  const host = typeof raw === "string" ? raw.trim() : "";
  if (!host) return null;
  if (
    !readEnvironmentValue("VITE_FIREBASE_PROJECT_ID").startsWith("demo-") ||
    !/^(127\.0\.0\.1|localhost)$/.test(host)
  ) {
    throw new CloudClientError("configuration-missing");
  }
  return { host, ports: CLOUD_EMULATOR_PORTS };
}

let cachedServices: FirebaseServices | null = null;

function readEnvironmentValue(key: FirebaseEnvironmentKey): string {
  const value = import.meta.env[key];
  return typeof value === "string" ? value.trim() : "";
}

export function getCloudConfigurationStatus(): CloudConfigurationStatus {
  const missingKeys = REQUIRED_FIREBASE_ENV_KEYS.filter(
    key => !readEnvironmentValue(key)
  );
  const missingOptionalKeys = OPTIONAL_FIREBASE_ENV_KEYS.filter(
    key => !readEnvironmentValue(key)
  );

  return {
    configured: missingKeys.length === 0,
    missingKeys: [...missingKeys],
    missingOptionalKeys: [...missingOptionalKeys],
  };
}

export function isCloudConfigured(): boolean {
  return getCloudConfigurationStatus().configured;
}

function buildFirebaseOptions(): FirebaseOptions {
  const status = getCloudConfigurationStatus();
  if (!status.configured) {
    throw new CloudClientError("configuration-missing");
  }

  return {
    apiKey: readEnvironmentValue("VITE_FIREBASE_API_KEY"),
    authDomain: readEnvironmentValue("VITE_FIREBASE_AUTH_DOMAIN"),
    projectId: readEnvironmentValue("VITE_FIREBASE_PROJECT_ID"),
    appId: readEnvironmentValue("VITE_FIREBASE_APP_ID"),
    storageBucket:
      readEnvironmentValue("VITE_FIREBASE_STORAGE_BUCKET") || undefined,
    messagingSenderId:
      readEnvironmentValue("VITE_FIREBASE_MESSAGING_SENDER_ID") || undefined,
    measurementId:
      readEnvironmentValue("VITE_FIREBASE_MEASUREMENT_ID") || undefined,
  };
}

function getFirebaseServices(): FirebaseServices {
  if (typeof window === "undefined") {
    throw new CloudClientError("browser-required");
  }
  if (cachedServices) return cachedServices;

  const existingApp = getApps().find(app => app.name === FIREBASE_APP_NAME);
  const emulator = getCloudEmulatorTarget();
  const app =
    existingApp ?? initializeApp(buildFirebaseOptions(), FIREBASE_APP_NAME);
  const auth = getAuth(app);
  const firestore = getFirestore(app);
  if (emulator && !existingApp) {
    connectAuthEmulator(auth, `http://${emulator.host}:${emulator.ports.auth}`, {
      disableWarnings: true,
    });
    connectFirestoreEmulator(firestore, emulator.host, emulator.ports.firestore);
  }
  cachedServices = { auth, firestore };
  return cachedServices;
}

export function getCloudFirestore(): Firestore {
  return getFirebaseServices().firestore;
}

export function getCloudAuth(): Auth {
  return getFirebaseServices().auth;
}

function toCloudUser(user: User): CloudUser {
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    photoURL: user.photoURL,
    emailVerified: user.emailVerified,
    providerIds: user.providerData.map(provider => provider.providerId),
  };
}

function requireAuthenticatedUser(auth: Auth): User {
  if (!auth.currentUser) {
    throw new CloudClientError("authentication-required");
  }
  return auth.currentUser;
}

export function getCurrentCloudUser(): CloudUser | null {
  const { auth } = getFirebaseServices();
  return auth.currentUser ? toCloudUser(auth.currentUser) : null;
}

export function observeAuth(
  onUser: (user: CloudUser | null) => void,
  onError?: (error: CloudClientError) => void
): CloudUnsubscribe {
  const { auth } = getFirebaseServices();
  return onAuthStateChanged(
    auth,
    user => onUser(user ? toCloudUser(user) : null),
    error => onError?.(mapCloudError(error))
  );
}

export async function signInWithGoogle(): Promise<CloudUser> {
  try {
    const { auth } = getFirebaseServices();
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const credential = await signInWithPopup(auth, provider);
    return toCloudUser(credential.user);
  } catch (error) {
    throw mapCloudError(error);
  }
}

export async function signInWithEmailPassword(
  email: string,
  password: string
): Promise<CloudUser> {
  try {
    const { auth } = getFirebaseServices();
    const credential = await signInWithEmailAndPassword(
      auth,
      email.trim(),
      password
    );
    return toCloudUser(credential.user);
  } catch (error) {
    throw mapCloudError(error);
  }
}

export async function signOutCloud(): Promise<void> {
  try {
    const { auth } = getFirebaseServices();
    await signOut(auth);
  } catch (error) {
    throw mapCloudError(error);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface PrivateTutorNotesEnvelope {
  notes: PrivateTutorNote[];
  revision: number;
  updatedBy: string;
  updatedAtClient: string;
}

export function parseProjectMember(uid: string, value: unknown): ProjectMember {
  if (!isRecord(value)) {
    throw new CloudClientError("invalid-membership");
  }
  if (
    typeof value.active !== "boolean" ||
    (value.role !== "tutor" && value.role !== "student")
  ) {
    throw new CloudClientError("invalid-membership");
  }
  return { uid, active: value.active, role: value.role };
}

export function parseCloudEnvelope(value: unknown): CloudEnvelope {
  if (!isRecord(value)) {
    throw new CloudClientError("invalid-cloud-data");
  }

  const revision = Number(value.revision);
  const updatedBy = value.updatedBy;
  const updatedAtClient = value.updatedAtClient;
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof updatedBy !== "string" ||
    !updatedBy.trim() ||
    typeof updatedAtClient !== "string" ||
    !updatedAtClient.trim() ||
    Number.isNaN(Date.parse(updatedAtClient))
  ) {
    throw new CloudClientError("invalid-cloud-data");
  }

  try {
    return {
      state: normalizeState(value.state),
      revision,
      updatedBy,
      updatedAtClient,
    };
  } catch (error) {
    throw new CloudClientError("invalid-cloud-data", error);
  }
}

function trackerDocument(firestore: Firestore) {
  return doc(firestore, "programs", PROGRAM_ID, "tracker", "current");
}

export function parsePrivateTutorNotesEnvelope(
  value: unknown
): PrivateTutorNotesEnvelope {
  if (!isRecord(value)) throw new CloudClientError("invalid-cloud-data");
  const revision = Number(value.revision);
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof value.updatedBy !== "string" ||
    typeof value.updatedAtClient !== "string" ||
    Number.isNaN(Date.parse(value.updatedAtClient))
  ) {
    throw new CloudClientError("invalid-cloud-data");
  }
  return {
    notes: normalizePrivateTutorNotes(value.notes),
    revision,
    updatedBy: value.updatedBy,
    updatedAtClient: value.updatedAtClient,
  };
}

function memberDocument(firestore: Firestore, uid: string) {
  return doc(firestore, "programs", PROGRAM_ID, "members", uid);
}

function privateTutorNotesDocument(firestore: Firestore) {
  return doc(firestore, "programs", PROGRAM_ID, "tutorPrivate", "notes");
}

function practiceBankDocument(firestore: Firestore, storageId: string) {
  return doc(firestore, "programs", PROGRAM_ID, "practiceBanks", storageId);
}

function practiceAssignmentDocument(firestore: Firestore) {
  return doc(firestore, "programs", PROGRAM_ID, "practiceAssignments", "current");
}

function practiceQuestionStateDocument(
  firestore: Firestore,
  uid: string,
  questionId: string
) {
  return doc(
    firestore,
    "programs",
    PROGRAM_ID,
    "practiceUsers",
    uid,
    "questionState",
    questionId
  );
}

function practiceRunDocument(firestore: Firestore, uid: string, runId: string) {
  return doc(
    firestore,
    "programs",
    PROGRAM_ID,
    "practiceUsers",
    uid,
    "runs",
    runId
  );
}

export function subscribeToPrivateTutorNotes(
  onEnvelope: (envelope: PrivateTutorNotesEnvelope | null) => void,
  onError?: (error: CloudClientError) => void
): CloudUnsubscribe {
  const { auth, firestore } = getFirebaseServices();
  requireAuthenticatedUser(auth);
  return onSnapshot(
    privateTutorNotesDocument(firestore),
    snapshot => {
      if (!snapshot.exists()) return onEnvelope(null);
      try {
        onEnvelope(parsePrivateTutorNotesEnvelope(snapshot.data()));
      } catch (error) {
        onError?.(mapCloudError(error));
      }
    },
    error => onError?.(mapCloudError(error))
  );
}

export async function mutatePrivateTutorNotes(
  recipe: (notes: PrivateTutorNote[]) => PrivateTutorNote[]
): Promise<PrivateTutorNotesEnvelope> {
  try {
    const { auth, firestore } = getFirebaseServices();
    const user = requireAuthenticatedUser(auth);
    const reference = privateTutorNotesDocument(firestore);
    return await runTransaction(firestore, async transaction => {
      const snapshot = await transaction.get(reference);
      const current = snapshot.exists()
        ? parsePrivateTutorNotesEnvelope(snapshot.data())
        : null;
      const updatedAtClient = new Date().toISOString();
      const envelope: PrivateTutorNotesEnvelope = {
        notes: normalizePrivateTutorNotes(recipe(current?.notes ?? [])),
        revision: (current?.revision ?? 0) + 1,
        updatedBy: user.uid,
        updatedAtClient,
      };
      transaction.set(reference, envelope);
      return envelope;
    });
  } catch (error) {
    throw mapCloudError(error);
  }
}

export function observeCurrentProjectMember(
  onMember: (member: ProjectMember | null) => void,
  onError?: (error: CloudClientError) => void
): CloudUnsubscribe {
  const { auth, firestore } = getFirebaseServices();
  const user = requireAuthenticatedUser(auth);

  return onSnapshot(
    memberDocument(firestore, user.uid),
    snapshot => {
      if (!snapshot.exists()) {
        onMember(null);
        return;
      }
      try {
        onMember(parseProjectMember(user.uid, snapshot.data()));
      } catch (error) {
        onError?.(mapCloudError(error));
      }
    },
    error => onError?.(mapCloudError(error))
  );
}

export async function listActiveStudentMembers(): Promise<ProjectMember[]> {
  try {
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    const snapshot = await getDocs(
      collection(firestore, "programs", PROGRAM_ID, "members")
    );
    return snapshot.docs
      .map(item => parseProjectMember(item.id, item.data()))
      .filter(member => member.active && member.role === "student");
  } catch (error) {
    throw mapCloudError(error);
  }
}

function createEnvelope(
  state: TrackerState,
  revision: number,
  updatedBy: string
): CloudEnvelope {
  const updatedAtClient = new Date().toISOString();
  return {
    state: normalizeState({ ...state, updatedAt: updatedAtClient }),
    revision,
    updatedBy,
    updatedAtClient,
  };
}

export function subscribeToCloudTracker(
  onEnvelope: (envelope: CloudEnvelope | null, sourceScheduleVersion?: unknown) => void,
  onError?: (error: CloudClientError) => void
): CloudUnsubscribe {
  const { auth, firestore } = getFirebaseServices();
  requireAuthenticatedUser(auth);

  return onSnapshot(
    trackerDocument(firestore),
    snapshot => {
      if (!snapshot.exists()) {
        onEnvelope(null);
        return;
      }
      try {
        const raw = snapshot.data();
        if (["weekly-saturday-v2", "weekly-saturday-v3"].includes(raw.state?.scheduleVersion)) preservePreRescheduleBackup("cloud", raw);
        onEnvelope(parseCloudEnvelope(raw), raw.state?.scheduleVersion);
      } catch (error) {
        onError?.(mapCloudError(error));
      }
    },
    error => onError?.(mapCloudError(error))
  );
}

export async function initializeCloudTracker(
  initialState: TrackerState
): Promise<CloudInitializationResult> {
  try {
    const { auth, firestore } = getFirebaseServices();
    const user = requireAuthenticatedUser(auth);
    const reference = trackerDocument(firestore);
    const safeInitialState = normalizeState(initialState);

    return await runTransaction(firestore, async transaction => {
      const snapshot = await transaction.get(reference);
      if (snapshot.exists()) {
        return {
          envelope: parseCloudEnvelope(snapshot.data()),
          created: false,
        };
      }

      const envelope = createEnvelope(safeInitialState, 1, user.uid);
      transaction.set(reference, envelope);
      return { envelope, created: true };
    });
  } catch (error) {
    throw mapCloudError(error);
  }
}

export async function saveCloudTracker(
  localState: TrackerState,
  base: CloudRevisionBase | null
): Promise<CloudSaveResult> {
  try {
    const { auth, firestore } = getFirebaseServices();
    const user = requireAuthenticatedUser(auth);
    const reference = trackerDocument(firestore);
    const safeLocalState = normalizeState(localState);

    return await runTransaction(firestore, async transaction => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists()) {
        const envelope = createEnvelope(safeLocalState, 1, user.uid);
        transaction.set(reference, envelope);
        return {
          envelope,
          merged: false,
          initialized: true,
          previousRevision: 0,
        };
      }

      const remoteEnvelope = parseCloudEnvelope(snapshot.data());
      if (!base) {
        throw new CloudClientError("conflict-base-missing");
      }

      const safeBaseState = normalizeState(base.state);
      const revisionChanged = remoteEnvelope.revision !== base.revision;
      const nextState = revisionChanged
        ? mergeTrackerStates(
            safeBaseState,
            safeLocalState,
            remoteEnvelope.state
          )
        : safeLocalState;
      const envelope = createEnvelope(
        nextState,
        remoteEnvelope.revision + 1,
        user.uid
      );

      transaction.set(reference, envelope);
      return {
        envelope,
        merged: revisionChanged,
        initialized: false,
        previousRevision: remoteEnvelope.revision,
      };
    });
  } catch (error) {
    throw mapCloudError(error);
  }
}

/**
 * Replaces the synchronized state without applying the normal three-way merge.
 * Firestore Rules restrict this operation to the tutor account. It is intended
 * for an explicitly confirmed import or pre-launch reset.
 */
export async function replaceCloudTracker(
  replacementState: TrackerState
): Promise<CloudEnvelope> {
  try {
    const { auth, firestore } = getFirebaseServices();
    const user = requireAuthenticatedUser(auth);
    const reference = trackerDocument(firestore);
    const safeState = normalizeState(replacementState);

    return await runTransaction(firestore, async transaction => {
      const snapshot = await transaction.get(reference);
      const revision = snapshot.exists()
        ? parseCloudEnvelope(snapshot.data()).revision + 1
        : 1;
      const envelope = createEnvelope(safeState, revision, user.uid);
      transaction.set(reference, envelope);
      return envelope;
    });
  } catch (error) {
    throw mapCloudError(error);
  }
}

function mapPracticeCloudError(error: unknown): CloudClientError {
  if (error instanceof PracticeContentError) {
    return new CloudClientError("invalid-practice-content", error);
  }
  return mapCloudError(error);
}

export async function listPublishedPracticeBanks(): Promise<PublishedPracticeBank[]> {
  try {
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    const snapshot = await getDocs(
      collection(firestore, "programs", PROGRAM_ID, "practiceBanks")
    );
    return snapshot.docs
      .map(item => parsePublishedPracticeBank(item.data()))
      .sort((left, right) => left.title.localeCompare(right.title));
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function publishPracticeBank(
  value: PracticeBankDraft | unknown
): Promise<PublishedPracticeBank> {
  try {
    const draft = parsePracticeBankDraft(value);
    const { auth, firestore } = getFirebaseServices();
    const user = requireAuthenticatedUser(auth);
    const storageId = practiceBankStorageId(draft);
    const reference = practiceBankDocument(firestore, storageId);
    const existing = await getDoc(reference);
    if (existing.exists()) return parsePublishedPracticeBank(existing.data());
    const published = parsePublishedPracticeBank({
      ...draft,
      storageId,
      published: true,
      publishedBy: user.uid,
      publishedAtClient: new Date().toISOString(),
    });
    if (new Blob([JSON.stringify(published)]).size > 850_000) {
      throw new PracticeContentError(
        "This practice bank is too large for one Firestore document. Split it into smaller module banks."
      );
    }
    await setDoc(reference, published);
    return published;
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function loadPracticeAssignment(): Promise<PracticeAssignment | null> {
  try {
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    const snapshot = await getDoc(practiceAssignmentDocument(firestore));
    return snapshot.exists() ? parsePracticeAssignment(snapshot.data()) : null;
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function savePracticeAssignment(
  bankStorageIds: string[]
): Promise<PracticeAssignment> {
  try {
    const { auth, firestore } = getFirebaseServices();
    const user = requireAuthenticatedUser(auth);
    const assignment = parsePracticeAssignment({
      bankStorageIds: [...new Set(bankStorageIds)],
      updatedBy: user.uid,
      updatedAtClient: new Date().toISOString(),
    });
    await setDoc(practiceAssignmentDocument(firestore), assignment);
    return assignment;
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function loadPracticeQuestionStates(
  uid: string
): Promise<PracticeQuestionState[]> {
  try {
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    const snapshot = await getDocs(
      collection(
        firestore,
        "programs",
        PROGRAM_ID,
        "practiceUsers",
        uid,
        "questionState"
      )
    );
    return snapshot.docs.map(item => parsePracticeQuestionState(item.data()));
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function savePracticeQuestionState(
  uid: string,
  stateValue: PracticeQuestionState
): Promise<PracticeQuestionState> {
  try {
    const state = parsePracticeQuestionState(stateValue);
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    await setDoc(
      practiceQuestionStateDocument(firestore, uid, state.questionId),
      state
    );
    return state;
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function listPracticeRuns(uid: string): Promise<PracticeRun[]> {
  try {
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    const snapshot = await getDocs(
      collection(firestore, "programs", PROGRAM_ID, "practiceUsers", uid, "runs")
    );
    return snapshot.docs
      .map(item => parsePracticeRun(item.data()))
      .sort((left, right) => right.updatedAtClient.localeCompare(left.updatedAtClient));
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

export async function savePracticeRun(runValue: PracticeRun): Promise<PracticeRun> {
  try {
    const run = parsePracticeRun(runValue);
    const { auth, firestore } = getFirebaseServices();
    requireAuthenticatedUser(auth);
    await setDoc(practiceRunDocument(firestore, run.uid, run.id), run);
    return run;
  } catch (error) {
    throw mapPracticeCloudError(error);
  }
}

function firebaseErrorCode(error: unknown): string {
  if (error instanceof FirebaseError) return error.code;
  if (isRecord(error) && typeof error.code === "string") return error.code;
  return "";
}

export function mapCloudError(error: unknown): CloudClientError {
  if (error instanceof CloudClientError) return error;

  const code = firebaseErrorCode(error);
  const mappedCode: CloudErrorCode = (() => {
    switch (code) {
      case "auth/popup-blocked":
        return "popup-blocked";
      case "auth/popup-closed-by-user":
      case "auth/cancelled-popup-request":
        return "popup-cancelled";
      case "auth/invalid-credential":
      case "auth/invalid-email":
      case "auth/user-not-found":
      case "auth/wrong-password":
        return "invalid-credentials";
      case "auth/operation-not-allowed":
        return "provider-disabled";
      case "auth/user-disabled":
        return "user-disabled";
      case "auth/too-many-requests":
        return "too-many-requests";
      case "auth/unauthorized-domain":
        return "unauthorized-domain";
      case "auth/network-request-failed":
        return "network-unavailable";
      case "permission-denied":
      case "firestore/permission-denied":
        return "permission-denied";
      case "unavailable":
      case "firestore/unavailable":
        return "service-unavailable";
      default:
        return "unknown";
    }
  })();

  return new CloudClientError(mappedCode, error);
}

export function getCloudErrorMessage(error: unknown): string {
  return mapCloudError(error).message;
}
