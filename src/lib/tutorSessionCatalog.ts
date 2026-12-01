import { getSessionTaskId, getSessionTopic, getWeekSessions, PLAN } from "../data/plan";

/** Checkpoint sessions in the study plan, in delivery order. */
export const TUTOR_SESSION_NUMBERS: readonly number[] = PLAN.flatMap(week =>
  getWeekSessions(week).map(session => session.number)
);
export type TutorSessionNumber = number;

export function isTutorSessionNumber(value: number): value is TutorSessionNumber {
  return TUTOR_SESSION_NUMBERS.includes(value);
}

export function getTutorSession(number: TutorSessionNumber) {
  const week = PLAN.find(item =>
    getWeekSessions(item).some(session => session.number === number)
  );
  const session =
    week && getWeekSessions(week).find(item => item.number === number);
  if (!week || !session)
    throw new Error(`Session ${number} is missing from the study plan.`);
  const label = `Session ${String(number).padStart(2, "0")}`;
  return {
    number,
    label,
    week,
    session,
    topic: getSessionTopic(week),
    taskId: getSessionTaskId(week, session),
  };
}
