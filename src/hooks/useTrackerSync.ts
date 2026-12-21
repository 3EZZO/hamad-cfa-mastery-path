import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PrivateTutorNote, TrackerState } from "../types";
import {
  getCloudConfigurationStatus,
  getCloudErrorMessage,
  initializeCloudTracker,
  mapCloudError,
  mutatePrivateTutorNotes,
  observeCurrentProjectMember,
  observeAuth,
  replaceCloudTracker,
  saveCloudTracker,
  signInWithEmailPassword as cloudSignInWithEmailPassword,
  signInWithGoogle as cloudSignInWithGoogle,
  signOutCloud,
  subscribeToCloudTracker,
  subscribeToPrivateTutorNotes,
  type CloudRevisionBase,
  type CloudUser,
  type ProjectMember,
} from "../lib/cloud";
import {
  capabilitiesForRole,
  type ProjectCapabilities,
  type ProjectRole,
} from "../lib/permissions";
import { mergeTrackerStates } from "../lib/stateMerge";
import {
  clearPendingSync,
  createDefaultState,
  hasSavedState,
  loadPendingSync,
  loadState,
  normalizeState,
  savePendingSync,
  saveState,
  TRACKER_SCHEDULE_VERSION,
  type PendingSync,
} from "../lib/storage";

export type TrackerSyncStatus =
  | "loading"
  | "synced"
  | "saving"
  | "offline"
  | "error";

type TrackerRecipe = (current: TrackerState) => TrackerState;

export interface TrackerSyncController {
  tracker: TrackerState;
  updateTracker: (recipe: TrackerRecipe) => void;
  replaceTracker: (state: TrackerState) => void;
  cloudConfigured: boolean;
  missingConfiguration: string[];
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  user: CloudUser | null;
  member: ProjectMember | null;
  memberReady: boolean;
  role: ProjectRole | null;
  capabilities: ProjectCapabilities;
  accessDenied: boolean;
  trackerReady: boolean;
  syncStatus: TrackerSyncStatus;
  syncError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  replaceTrackerAuthoritatively: (state: TrackerState) => Promise<void>;
  authoritativeReplaceBusy: boolean;
  retrySync: () => void;
  privateTutorNotes: PrivateTutorNote[];
  privateNotesReady: boolean;
  privateNotesBusy: boolean;
  privateNotesError: string | null;
  updatePrivateTutorNotes: (
    recipe: (notes: PrivateTutorNote[]) => PrivateTutorNote[],
  ) => Promise<void>;
}

function pendingBase(pending: PendingSync): CloudRevisionBase | null {
  if (pending.baseRevision < 1) return null;
  return {
    revision: pending.baseRevision,
    state: pending.baseState,
  };
}

function makeMutationId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function onlineNow(): boolean {
  return typeof navigator === "undefined" || navigator.onLine;
}

export function useTrackerSync(): TrackerSyncController {
  const configuration = getCloudConfigurationStatus();
  const [tracker, setTracker] = useState<TrackerState>(() => loadState());
  const [user, setUser] = useState<CloudUser | null>(null);
  const [member, setMember] = useState<ProjectMember | null>(null);
  const [memberReady, setMemberReady] = useState(!configuration.configured);
  const [authReady, setAuthReady] = useState(!configuration.configured);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [trackerReady, setTrackerReady] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [syncStatus, setSyncStatus] =
    useState<TrackerSyncStatus>("loading");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [authoritativeReplaceBusy, setAuthoritativeReplaceBusy] =
    useState(false);
  const [privateTutorNotes, setPrivateTutorNotes] = useState<PrivateTutorNote[]>([]);
  const [privateNotesReady, setPrivateNotesReady] = useState(false);
  const [privateNotesBusy, setPrivateNotesBusy] = useState(false);
  const [privateNotesError, setPrivateNotesError] = useState<string | null>(null);

  const trackerRef = useRef(tracker);
  const userRef = useRef<CloudUser | null>(null);
  const baseRef = useRef<CloudRevisionBase | null>(null);
  // Read the queued change once: an argument to useRef would be re-evaluated
  // (parsing two tracker copies from storage) on every render.
  const [initialPending] = useState<PendingSync | null>(loadPendingSync);
  const pendingRef = useRef<PendingSync | null>(initialPending);
  const sessionRef = useRef(0);
  const activeFlushRef = useRef<Promise<void> | null>(null);
  const initializingRef = useRef<Promise<void> | null>(null);
  const replacementRef = useRef<{ state: TrackerState; edited: boolean } | null>(null);
  const canFlushScheduleRef = useRef(false);
  const scheduleWaitReasonRef = useRef<string | null>(null);
  const flushTimerRef = useRef<number | null>(null);
  const flushRef = useRef<() => Promise<void>>(async () => undefined);

  const setCachedTracker = useCallback((state: TrackerState) => {
    const safeState = normalizeState(state);
    trackerRef.current = safeState;
    saveState(safeState);
    setTracker(safeState);
    return safeState;
  }, []);

  const scheduleFlush = useCallback((delay = 450) => {
    if (typeof window === "undefined") return;
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
    }
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      void flushRef.current();
    }, delay);
  }, []);

  const queueState = useCallback(
    (state: TrackerState) => {
      const before = trackerRef.current;
      const existing = pendingRef.current;
      const base = existing
        ? { revision: existing.baseRevision, state: existing.baseState }
        : baseRef.current ?? {
            revision: 0,
            state: hasSavedState() ? before : createDefaultState(),
          };
      const safeState = setCachedTracker({
        ...state,
        updatedAt: new Date().toISOString(),
      });
      // Keep the ordinary queue intact for rollback. Replay only edits made
      // during the replacement onto its target, never intervening cloud data.
      const replacement = replacementRef.current;
      if (replacement) {
        replacement.state = mergeTrackerStates(before, safeState, replacement.state);
        replacement.edited = true;
      }
      const pending: PendingSync = {
        version: 1,
        baseRevision: base.revision,
        baseState: base.state,
        localState: safeState,
        queuedAt: existing?.queuedAt ?? new Date().toISOString(),
        mutationId: makeMutationId(),
      };
      pendingRef.current = savePendingSync(pending);
      setSyncError(null);
      setSyncStatus(onlineNow() && userRef.current ? "saving" : "offline");
      scheduleFlush();
    },
    [scheduleFlush, setCachedTracker],
  );

  const acceptWrite = useCallback((
    envelope: CloudRevisionBase,
    local: TrackerState | null,
  ) => {
    const { revision, state } = envelope;
    baseRef.current = { revision, state };
    const latest = pendingRef.current;
    if (local && latest) {
      const pending = savePendingSync({
        ...latest,
        baseRevision: revision,
        baseState: state,
        localState: { ...local, updatedAt: latest.localState.updatedAt },
      });
      pendingRef.current = pending;
      setCachedTracker(pending.localState);
      setSyncStatus(onlineNow() ? "saving" : "offline");
      scheduleFlush(0);
    } else {
      pendingRef.current = null;
      clearPendingSync();
      setCachedTracker(state);
      setSyncStatus(onlineNow() ? "synced" : "offline");
    }
  }, [scheduleFlush, setCachedTracker]);

  const acceptSave = useCallback((
    captured: PendingSync | null,
    initial: TrackerState,
    envelope: CloudRevisionBase,
  ) => {
    const latest = pendingRef.current;
    acceptWrite(envelope, latest && latest.mutationId !== captured?.mutationId
      ? mergeTrackerStates(initial, latest.localState, envelope.state)
      : null);
  }, [acceptWrite]);

  const flushPending = useCallback(async () => {
    if (!userRef.current || replacementRef.current || initializingRef.current) return;
    if (!canFlushScheduleRef.current) {
      if (scheduleWaitReasonRef.current) {
        setSyncStatus("loading");
        setSyncError(scheduleWaitReasonRef.current);
      }
      return;
    }
    const captured = pendingRef.current;
    if (!captured) {
      if (onlineNow() && baseRef.current) setSyncStatus("synced");
      return;
    }
    if (!onlineNow()) {
      setSyncStatus("offline");
      return;
    }

    const session = sessionRef.current;
    setSyncStatus("saving");
    setSyncError(null);
    try {
      const result = await saveCloudTracker(
        captured.localState,
        pendingBase(captured),
      );
      if (session !== sessionRef.current) return;
      acceptSave(captured, captured.localState, result.envelope);
    } catch (error) {
      if (session !== sessionRef.current) return;
      const cloudError = mapCloudError(error);
      setSyncError(cloudError.message);
      if (cloudError.code === "permission-denied") {
        setAccessDenied(true);
      }
      setSyncStatus(
        !onlineNow() || cloudError.code === "network-unavailable"
          ? "offline"
          : "error",
      );
      if (
        cloudError.code === "network-unavailable" ||
        cloudError.code === "service-unavailable"
      ) {
        scheduleFlush(5_000);
      }
    }
  }, [acceptSave, scheduleFlush]);

  const flush = useCallback(() => {
    if (activeFlushRef.current) return activeFlushRef.current;
    const task = flushPending().finally(() => {
      if (activeFlushRef.current === task) activeFlushRef.current = null;
    });
    activeFlushRef.current = task;
    return task;
  }, [flushPending]);

  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  // A promise already sent to the cloud cannot be cancelled. Retire its
  // session before another account or a remount can own these refs.
  const retireSession = useCallback(() => {
    sessionRef.current++;
    activeFlushRef.current = null;
    initializingRef.current = null;
    replacementRef.current = null;
    baseRef.current = null;
    canFlushScheduleRef.current = false;
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  useEffect(() => retireSession, [retireSession]);

  useEffect(() => {
    if (!configuration.configured) return;
    const fallbackTimer = window.setTimeout(() => setAuthReady(true), 4_000);
    const unsubscribe = observeAuth(
      (nextUser) => {
        window.clearTimeout(fallbackTimer);
        if (userRef.current?.uid !== nextUser?.uid) {
          retireSession();
          setAuthoritativeReplaceBusy(false);
          setPrivateNotesBusy(false);
        }
        userRef.current = nextUser;
        canFlushScheduleRef.current = false;
        scheduleWaitReasonRef.current = null;
        setUser(nextUser);
        setMember(null);
        setMemberReady(!nextUser);
        setAuthReady(true);
        setAuthError(null);
        setAccessDenied(false);
        if (!nextUser) {
          setTrackerReady(false);
          setSyncStatus("loading");
        }
      },
      (error) => {
        window.clearTimeout(fallbackTimer);
        setAuthReady(true);
        setAuthError(error.message);
      },
    );
    return () => {
      window.clearTimeout(fallbackTimer);
      unsubscribe();
    };
  }, [configuration.configured, retireSession]);

  useEffect(() => {
    if (!configuration.configured || !user) return;
    setMemberReady(false);
    setMember(null);
    canFlushScheduleRef.current = false;

    const session = sessionRef.current;
    return observeCurrentProjectMember(
      (nextMember) => {
        if (session !== sessionRef.current) return;
        setMember(nextMember);
        setMemberReady(true);
        if (!nextMember || !nextMember.active) {
          setAccessDenied(true);
          setTrackerReady(false);
          setSyncError(
            "This account is not an active Hamad CFA Mastery member. Ask the tutor to check Firebase.",
          );
          setSyncStatus("error");
          return;
        }
        setAccessDenied(false);
        setSyncError(null);
      },
      (error) => {
        if (session !== sessionRef.current) return;
        setMember(null);
        setMemberReady(true);
        setAccessDenied(true);
        setTrackerReady(false);
        setSyncError(error.message);
        setSyncStatus("error");
      },
    );
  }, [configuration.configured, user]);

  useEffect(() => {
    setPrivateTutorNotes([]);
    setPrivateNotesError(null);
    if (!configuration.configured || !user || member?.role !== "tutor" || !member.active) {
      setPrivateNotesReady(member?.role !== "tutor");
      return;
    }
    setPrivateNotesReady(false);
    return subscribeToPrivateTutorNotes(
      (envelope) => {
        setPrivateTutorNotes(envelope?.notes ?? []);
        setPrivateNotesReady(true);
      },
      (error) => {
        setPrivateNotesError(error.message);
        setPrivateNotesReady(true);
      },
    );
  }, [configuration.configured, member, user]);

  useEffect(() => {
    if (
      !configuration.configured ||
      !user ||
      !memberReady ||
      !member?.active
    ) {
      return;
    }
    // A device that has synced before paints from its saved tracker at once
    // and shows "loading" in the sidebar until the cloud snapshot merges in;
    // edits made meanwhile are rebased onto it exactly as offline edits are.
    // A first-time device still waits, since it has nothing to show.
    setTrackerReady(!onlineNow() || hasSavedState());
    setSyncStatus(onlineNow() ? "loading" : "offline");
    setSyncError(null);

    const acceptEnvelope = (revision: number, state: TrackerState) => {
      const remoteBase = { revision, state };
      let pending = pendingRef.current;
      if (pending) {
        if (pending.baseRevision < 1) {
          const rebased = mergeTrackerStates(
            pending.baseState,
            pending.localState,
            state,
          );
          pending = savePendingSync({
            ...pending,
            baseRevision: revision,
            baseState: state,
            localState: {
              ...rebased,
              updatedAt: pending.localState.updatedAt,
            },
          });
          pendingRef.current = pending;
        }
        baseRef.current = pendingBase(pending) ?? remoteBase;
        setCachedTracker(pending.localState);
        setTrackerReady(true);
        setSyncStatus(onlineNow() ? "saving" : "offline");
        scheduleFlush(0);
        return;
      }
      baseRef.current = remoteBase;
      setCachedTracker(state);
      setTrackerReady(true);
      setSyncStatus(onlineNow() ? "synced" : "offline");
    };

    const session = sessionRef.current;
    return subscribeToCloudTracker(
      (envelope, sourceScheduleVersion) => {
        if (session !== sessionRef.current) return;
        setAccessDenied(false);
        const needsMigration = Boolean(envelope && sourceScheduleVersion !== TRACKER_SCHEDULE_VERSION);
        canFlushScheduleRef.current = member.role === "tutor" || !needsMigration;
        scheduleWaitReasonRef.current = needsMigration && member.role === "student"
          ? "Mohamed needs to open the tracker once to apply the updated schedule. Your changes remain saved on this device."
          : null;
        if (envelope) {
          if (
            pendingRef.current ||
            !baseRef.current ||
            envelope.revision > baseRef.current.revision
          ) {
            acceptEnvelope(envelope.revision, envelope.state);
          }
          if (needsMigration && member.role === "tutor" && !pendingRef.current) {
            // Publish once through the same revision-aware merge as ordinary
            // edits; never replace or reset the shared tracker baseline.
            queueState(envelope.state);
          } else if (needsMigration && member.role === "student") {
            setSyncStatus("loading");
            setSyncError(scheduleWaitReasonRef.current);
          }
          return;
        }

        if (initializingRef.current || replacementRef.current) return;
        const captured = pendingRef.current;
        const initialState = captured?.localState ?? trackerRef.current;
        const previousBase = baseRef.current;
        initializingRef.current = initializeCloudTracker(initialState)
          .then((result) => {
            if (session !== sessionRef.current) return;
            const { envelope, created } = result;
            const current = baseRef.current;
            if (current && current !== previousBase && current.revision > envelope.revision) {
              if (pendingRef.current) scheduleFlush(0);
              return;
            }
            if (created) {
              acceptSave(captured, initialState, envelope);
              setTrackerReady(true);
            } else {
              acceptEnvelope(envelope.revision, envelope.state);
            }
          })
          .catch((error) => {
            if (session !== sessionRef.current) return;
            const cloudError = mapCloudError(error);
            setSyncError(cloudError.message);
            if (cloudError.code === "permission-denied") {
              setAccessDenied(true);
            }
            if (
              cloudError.code === "network-unavailable" ||
              cloudError.code === "service-unavailable"
            ) {
              setTrackerReady(true);
            }
            setSyncStatus(
              !onlineNow() || cloudError.code === "network-unavailable"
                ? "offline"
                : "error",
            );
            if (
              cloudError.code === "network-unavailable" ||
              cloudError.code === "service-unavailable"
            ) {
              scheduleFlush(5_000);
            }
          })
          .finally(() => {
            if (session === sessionRef.current) initializingRef.current = null;
          });
      },
      (error) => {
        if (session !== sessionRef.current) return;
        setSyncError(error.message);
        if (error.code === "permission-denied") setAccessDenied(true);
        if (
          error.code === "network-unavailable" ||
          error.code === "service-unavailable"
        ) {
          setTrackerReady(true);
        }
        setSyncStatus(
          !onlineNow() || error.code === "network-unavailable"
            ? "offline"
            : "error",
        );
        if (
          error.code === "network-unavailable" ||
          error.code === "service-unavailable"
        ) {
          scheduleFlush(5_000);
        }
      },
    );
  }, [
    acceptSave,
    configuration.configured,
    member,
    memberReady,
    queueState,
    scheduleFlush,
    setCachedTracker,
    user,
  ]);

  useEffect(() => {
    const handleOnline = () => {
      setSyncStatus(pendingRef.current ? "saving" : "loading");
      scheduleFlush(0);
    };
    const handleOffline = () => setSyncStatus("offline");
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [scheduleFlush]);

  const updateTracker = useCallback(
    (recipe: TrackerRecipe) => {
      queueState(recipe(trackerRef.current));
    },
    [queueState],
  );

  const replaceTracker = useCallback(
    (state: TrackerState) => queueState(normalizeState(state)),
    [queueState],
  );

  const replaceTrackerAuthoritatively = useCallback(
    async (state: TrackerState) => {
      if (!member?.active || member.role !== "tutor") {
        throw new Error("Only the Hamad CFA Mastery tutor can replace shared progress.");
      }

      if (replacementRef.current) throw new Error("A replacement is already in progress.");
      const session = sessionRef.current;
      const target = normalizeState(state);
      const replacement = { state: target, edited: false };
      replacementRef.current = replacement;
      setAuthoritativeReplaceBusy(true);
      setSyncError(null);
      setSyncStatus("saving");
      try {
        const active = activeFlushRef.current;
        const initializing = initializingRef.current;
        if (active) await active;
        if (initializing) await initializing;
        if (session !== sessionRef.current) return;
        const envelope = await replaceCloudTracker(target);
        if (session !== sessionRef.current) return;
        acceptWrite(envelope, replacement.edited
          ? mergeTrackerStates(target, replacement.state, envelope.state)
          : null);
      } catch (error) {
        if (session !== sessionRef.current) return;
        const cloudError = mapCloudError(error);
        if (pendingRef.current) scheduleFlush(0);
        setSyncError(cloudError.message);
        if (cloudError.code === "permission-denied") setAccessDenied(true);
        setSyncStatus(
          !onlineNow() || cloudError.code === "network-unavailable"
            ? "offline"
            : "error",
        );
        throw cloudError;
      } finally {
        if (session === sessionRef.current) {
          replacementRef.current = null;
          setAuthoritativeReplaceBusy(false);
        }
      }
    },
    [acceptWrite, member, scheduleFlush],
  );

  const signInWithGoogle = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await cloudSignInWithGoogle();
    } catch (error) {
      setAuthError(getCloudErrorMessage(error));
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signInWithPassword = useCallback(
    async (email: string, password: string) => {
      setAuthBusy(true);
      setAuthError(null);
      try {
        await cloudSignInWithEmailPassword(email, password);
      } catch (error) {
        setAuthError(getCloudErrorMessage(error));
      } finally {
        setAuthBusy(false);
      }
    },
    [],
  );

  const signOut = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const session = sessionRef.current;
      await flush();
      if (session === sessionRef.current) await signOutCloud();
    } catch (error) {
      setAuthError(getCloudErrorMessage(error));
    } finally {
      setAuthBusy(false);
    }
  }, [flush]);

  const retrySync = useCallback(() => {
    setAccessDenied(false);
    setSyncError(null);
    setSyncStatus(onlineNow() ? "saving" : "offline");
    scheduleFlush(0);
  }, [scheduleFlush]);

  const updatePrivateTutorNotes = useCallback(
    async (recipe: (notes: PrivateTutorNote[]) => PrivateTutorNote[]) => {
      if (!member?.active || member.role !== "tutor") {
        throw new Error("Only the Hamad CFA Mastery tutor can access private notes.");
      }
      const session = sessionRef.current;
      setPrivateNotesBusy(true);
      setPrivateNotesError(null);
      try {
        const envelope = await mutatePrivateTutorNotes(recipe);
        if (session === sessionRef.current) setPrivateTutorNotes(envelope.notes);
      } catch (error) {
        const message = getCloudErrorMessage(error);
        if (session === sessionRef.current) setPrivateNotesError(message);
        throw error;
      } finally {
        if (session === sessionRef.current) setPrivateNotesBusy(false);
      }
    },
    [member],
  );

  return {
    tracker,
    updateTracker,
    replaceTracker,
    cloudConfigured: configuration.configured,
    missingConfiguration: configuration.missingKeys,
    authReady,
    authBusy,
    authError,
    user,
    member,
    memberReady,
    role: member?.active ? member.role : null,
    capabilities: capabilitiesForRole(member?.active ? member.role : null),
    accessDenied,
    trackerReady,
    syncStatus,
    syncError,
    signInWithGoogle,
    signInWithPassword,
    signOut,
    replaceTrackerAuthoritatively,
    authoritativeReplaceBusy,
    retrySync,
    privateTutorNotes,
    privateNotesReady,
    privateNotesBusy,
    privateNotesError,
    updatePrivateTutorNotes,
  };
}
