import { describe, expect, it } from "vitest";
import { PLAN } from "../data/plan";
import { mockModuleCode } from "../data/mockModules";
import { testsForWeek, weekCatalogIds } from "./weekTests";

describe("testsForWeek", () => {
  it("finds the tests for the modules a week teaches", () => {
    // Week 5 teaches Modules 017-026: International Trade to Exchange Rate Calculations, then Corporate Issuers.
    expect(weekCatalogIds(5)).toContain("cfa-2027-outline-m017");
    expect(testsForWeek(5).map(module => module.id)).toEqual([
      "e06-international-trade",
      "e07-capital-flows-fx-market",
      "e08-exchange-rate-calculations",
      "ci01-organizational-forms-and-ownership",
      "ci02-investors-and-other-stakeholders",
      "ci03-corporate-governance",
      "ci04-working-capital-and-liquidity",
      "ci05-capital-investments-and-allocation",
      "ci06-capital-structure",
      "ci07-business-models",
    ]);
  });

  it.each([
    [6, ["FSA1", "FSA2", "FSA3", "FSA4", "FSA5"]],
    [7, ["FSA6", "FSA7", "FSA8", "FSA9", "FSA10"]],
    [8, ["FSA11", "FSA12"]],
  ] as const)("finds the FSA tests assigned to Week %i", (week, codes) => {
    expect(testsForWeek(week).map(mockModuleCode)).toEqual(codes);
  });

  it("has no tests outside the plan", () => {
    expect(testsForWeek(0)).toEqual([]);
    expect(testsForWeek(PLAN.length + 1)).toEqual([]);
  });
});
