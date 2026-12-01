import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ThemeToggle, useSessionThemeScope } from "./ThemeToggle";
import { useHashSegment } from "../hooks/useHashTab";
import { parseSessionSegment, sessionSegment } from "../lib/hashRoute";
import {
  getTutorSession, isTutorSessionNumber, TUTOR_SESSION_NUMBERS, type TutorSessionNumber,
} from "../lib/tutorSessionCatalog";
import { effectiveSessionDate } from "../lib/schedule";
import { PdfTeachingWorkspace } from "../features/teachingMaterials/PdfTeachingWorkspace";
import type { SessionRecordInput } from "../features/teachingMaterials/SessionSummaryDialog";
import { useTeachingHostClock } from "../features/teachingMaterials/teachingHost";
import { useTeachingSessionRecord } from "../features/teachingMaterials/useTeachingSessionRecord";
import { applyPdfSessionRecord, pdfSessionLogId } from "../lib/pdfSessionRecord";
import type { TrackerState } from "../types";
import type { Notify } from "../views/shared";

interface TutorSessionWorkspaceProps {
  userUid: string;
  tracker: TrackerState;
  updateTracker: (recipe: (current: TrackerState) => TrackerState) => void;
  notify: Notify;
  onExit: () => void;
}

function compactSessionDate(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(value + "T12:00:00Z"));
}

function sessionFromSegment(segment: string): TutorSessionNumber | null {
  const number = parseSessionSegment(segment);
  return number !== null && isTutorSessionNumber(number) ? number : null;
}

export default function TutorSessionWorkspace(props: TutorSessionWorkspaceProps) {
  useSessionThemeScope();
  const [segment, setSegment] = useHashSegment("live", "live");
  const linkedSession = sessionFromSegment(segment);
  const [selected, setSelected] = useState(() => linkedSession ?? TUTOR_SESSION_NUMBERS[0]!);
  const [visited, setVisited] = useState<TutorSessionNumber[]>(() => [selected]);
  const tabStrip = useRef<HTMLDivElement>(null);

  const openSession = useCallback((number: TutorSessionNumber) => {
    setVisited(current => current.includes(number) ? current : [...current, number]);
    setSelected(number);
  }, []);

  useEffect(() => {
    if (linkedSession !== null) openSession(linkedSession);
  }, [linkedSession, openSession]);

  useEffect(() => {
    tabStrip.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected]);

  const scrollTabs = (direction: 1 | -1) =>
    tabStrip.current?.scrollBy({ left: direction * 280, behavior: "smooth" });

  return (
    <div className="ls-session-hub">
      <nav className="ls-session-switcher" aria-label="Choose tutoring session">
        <span>Session Mode</span>
        <button type="button" className="ls-session-switcher__arrow" aria-label="Earlier sessions" onClick={() => scrollTabs(-1)}>
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <div className="ls-session-switcher__tabs" ref={tabStrip}>
          {TUTOR_SESSION_NUMBERS.map(number => {
            const { label, session } = getTutorSession(number);
            const dates = session.deliveryDates ?? [effectiveSessionDate(session, props.tracker.sessionOverrides)];
            return (
              <button key={number} type="button" aria-pressed={selected === number} onClick={() => {
                openSession(number);
                setSegment(sessionSegment(number));
              }}>
                {label}
                <small>{dates.map(compactSessionDate).join(" + ")}</small>
              </button>
            );
          })}
        </div>
        <button type="button" className="ls-session-switcher__arrow" aria-label="Later sessions" onClick={() => scrollTabs(1)}>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        <small title="Switching pauses the timer. Each session keeps its own progress.">Switching pauses the timer. Each session keeps its own progress.</small>
        <ThemeToggle />
      </nav>
      {visited.map(number => (
        <section key={props.userUid + ":" + number} hidden={selected !== number}>
          <SessionWorkspace {...props} sessionNumber={number} active={selected === number} />
        </section>
      ))}
    </div>
  );
}

function SessionWorkspace({
  sessionNumber, active, userUid, tracker, updateTracker, notify, onExit,
}: TutorSessionWorkspaceProps & { sessionNumber: TutorSessionNumber; active: boolean }) {
  const { label, session, topic, taskId, week } = getTutorSession(sessionNumber);
  const sessionDate = effectiveSessionDate(session, tracker.sessionOverrides);
  const hostClock = useTeachingHostClock({ durationMinutes: 150, active });
  const [rehearsal, setRehearsal] = useState(false);
  const record = useTeachingSessionRecord({ tutorUid: userUid, sessionNumber, hostClock, rehearsal });

  const recordPdfSession = useCallback(async (input: SessionRecordInput) => {
    updateTracker(current => applyPdfSessionRecord({
      tracker: current,
      sessionNumber,
      week: week.week,
      date: sessionDate,
      title: session.title,
      taskId,
      durationMinutes: input.durationMinutes,
      outcome: input.outcome,
      nextAction: input.nextAction,
      completeTask: input.completeTask,
      recordedAt: new Date().toISOString(),
    }));
    notify(label + " is recorded in the session log on this device. It syncs in the background.");
  }, [label, notify, session.title, sessionDate, sessionNumber, taskId, updateTracker, week.week]);

  return (
    <PdfTeachingWorkspace
      active={active}
      tutorUid={userUid}
      runId={record.runId}
      sessionNumber={sessionNumber}
      sessionLabel={label}
      sessionTitle={session.title}
      sessionTopic={topic}
      hostClock={hostClock}
      clockReady={record.ready}
      selectedVersionId={record.selectedVersionId}
      onSelectVersion={record.selectVersion}
      onOpenedForTeaching={record.recordOpened}
      rehearsal={rehearsal}
      onRehearsalChange={setRehearsal}
      finished={record.finished}
      onFinish={record.finish}
      onExit={onExit}
      coverage={record.coverage}
      onPageTaught={record.markPageTaught}
      onTeachingSeconds={record.addTeachingSeconds}
      onRecordSession={recordPdfSession}
      sessionRecorded={tracker.sessionLogs.some(log => log.id === pdfSessionLogId(sessionNumber))}
    />
  );
}
