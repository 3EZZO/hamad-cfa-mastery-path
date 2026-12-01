import { describe, expect, it } from "vitest";
import {
  getTutorSession,
  isTutorSessionNumber,
  TUTOR_SESSION_NUMBERS,
} from "./tutorSessionCatalog";
import { PLAN, getWeekSessions } from "../data/plan";
describe("scheduled PDF session catalog", () => {
  it("uses the scheduled appointments and approval task IDs", () => {
    expect(getTutorSession(1).session).toMatchObject({
      date: "2026-09-19",
      deliveryDates: ["2026-09-18", "2026-09-19"],
    });
    expect(getTutorSession(2).session.date).toBe("2026-09-26");
    expect(getTutorSession(3).session).toMatchObject({
      date: "2026-10-03",
      durationMinutes: 150,
    });
    expect(getTutorSession(4).session).toMatchObject({
      date: "2026-10-10",
      durationMinutes: 120,
    });
    expect(getTutorSession(2).taskId).not.toBe(getTutorSession(1).taskId);
  });

  it("derives all 23 plan sessions in order, each with a stable task ID and topic", () => {
    expect(TUTOR_SESSION_NUMBERS).toEqual(Array.from({ length: 23 }, (_, index) => index + 1));
    expect(TUTOR_SESSION_NUMBERS).toEqual(PLAN.flatMap(week => getWeekSessions(week).map(session => session.number)));
    expect(isTutorSessionNumber(23)).toBe(true);
    expect(isTutorSessionNumber(24)).toBe(false);
    expect(() => getTutorSession(24)).toThrow(/missing from the study plan/);
    const entries = TUTOR_SESSION_NUMBERS.map(number => getTutorSession(number));
    expect(new Set(entries.map(entry => entry.taskId)).size).toBe(23);
    expect(getTutorSession(5)).toMatchObject({ label: "Session 05", topic: "Financial Statement Analysis" });
    expect(getTutorSession(18).topic).toBe("Mixed Curriculum");
    expect(getTutorSession(23).week.week).toBe(24);
  });

  it("exposes each session's plan-week topic for closeout records", () => {
    expect(getTutorSession(1).topic).toBe("Quantitative Methods");
    expect(getTutorSession(3).topic).toBe("Quantitative Methods");
    expect(getTutorSession(4).topic).toBe("Economics");
  });
});
