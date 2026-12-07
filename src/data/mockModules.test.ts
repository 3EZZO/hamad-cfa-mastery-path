import { describe, expect, it } from "vitest";
import {
  MOCK_MODULES,
  MOCK_TOPICS,
  mockModuleById,
  mockModuleCode,
  mockModulesForCatalog,
  mockModuleLabel,
  mockModuleOrder,
  mockModulesInTopic,
} from "./mockModules";
import { READING_CATALOG } from "./readings";

describe("MOCK_MODULES", () => {
  it("covers Quantitative Methods modules 1 to 11 in order", () => {
    expect(mockModulesInTopic("Quantitative Methods").map(module => module.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("covers Economics modules 1 to 8 in order", () => {
    expect(mockModulesInTopic("Economics").map(module => module.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("lists topics in curriculum order, each module once", () => {
    expect(MOCK_TOPICS).toEqual(["Quantitative Methods", "Economics", "Corporate Issuers", "Financial Statement Analysis"]);
    expect(MOCK_TOPICS.flatMap(topic => mockModulesInTopic(topic))).toEqual([...MOCK_MODULES]);
  });

  it("uses unique ids that the mock test upload accepts", () => {
    const ids = MOCK_MODULES.map(module => module.id);
    expect(new Set(ids).size).toBe(ids.length);
    const prefixes = { "Quantitative Methods": "m", Economics: "e", "Corporate Issuers": "ci", "Financial Statement Analysis": "fsa" };
    for (const module of MOCK_MODULES) {
      const prefix = prefixes[module.topic];
      expect(module.id).toMatch(new RegExp(`^${prefix}\\d{2}-[a-z0-9-]+$`));
      expect(Number(module.id.slice(prefix.length, prefix.length + 2))).toBe(module.number);
    }
  });

  it("keeps the ids of published tests unchanged", () => {
    expect(MOCK_MODULES.slice(0, 4).map(module => module.id)).toEqual([
      "m01-rates-and-returns",
      "m02-time-value-of-money",
      "m03-statistical-measures",
      "m04-probability-trees",
    ]);
    expect(mockModulesInTopic("Economics").map(module => module.id)).toEqual([
      "e01-firm-and-market-structures",
      "e02-understanding-business-cycles",
      "e03-fiscal-policy",
      "e04-monetary-policy",
      "e05-introduction-to-geopolitics",
      "e06-international-trade",
      "e07-capital-flows-fx-market",
      "e08-exchange-rate-calculations",
    ]);
  });

  it("registers the seven permanent Corporate Issuers ids in curriculum order", () => {
    expect(mockModulesInTopic("Corporate Issuers").map(module => module.id)).toEqual([
      "ci01-organizational-forms-and-ownership",
      "ci02-investors-and-other-stakeholders",
      "ci03-corporate-governance",
      "ci04-working-capital-and-liquidity",
      "ci05-capital-investments-and-allocation",
      "ci06-capital-structure",
      "ci07-business-models",
    ]);
  });

  it("registers the twelve permanent FSA tests and their curriculum mappings", () => {
    const modules = mockModulesInTopic("Financial Statement Analysis");
    expect(modules.map(module => module.id)).toEqual([
      "fsa01-intro-financial-statement-analysis",
      "fsa02-analyzing-income-statements",
      "fsa03-analyzing-balance-sheets",
      "fsa04-analyzing-cash-flows-i",
      "fsa05-analyzing-cash-flows-ii",
      "fsa06-analysis-of-inventories",
      "fsa07-analysis-of-long-term-assets",
      "fsa08-long-term-liabilities-and-equity",
      "fsa09-analysis-of-income-taxes",
      "fsa10-financial-reporting-quality",
      "fsa11-financial-analysis-techniques",
      "fsa12-financial-statement-modeling",
    ]);
    const readings = READING_CATALOG.readings.filter(reading => reading.topic === "Financial Statement Analysis");
    expect(modules.map(({ catalogIds, title }) => ({ catalogIds, title }))).toEqual(
      readings.map(({ id, title }) => ({ catalogIds: [id], title })),
    );
    expect(mockModuleLabel(modules[0]!)).toBe("FSA · Module 1");
    expect(mockModuleCode(modules[0]!)).toBe("FSA1");
    expect(mockModuleCode(modules[11]!)).toBe("FSA12");
  });

  it("finds a module by id", () => {
    expect(mockModuleById("m11-big-data-techniques")?.number).toBe(11);
    expect(mockModuleById("e03-fiscal-policy")?.topic).toBe("Economics");
    expect(mockModuleById("m99-unknown")).toBeUndefined();
  });

  it("labels modules unambiguously across topics", () => {
    const quant1 = mockModuleById("m01-rates-and-returns")!;
    const econ1 = mockModuleById("e01-firm-and-market-structures")!;
    expect(mockModuleLabel(quant1)).toBe("Quant · Module 1");
    expect(mockModuleLabel(econ1)).toBe("Economics · Module 1");
    expect(mockModuleCode(quant1)).toBe("QM1");
    expect(mockModuleCode(econ1)).toBe("EC1");
    const ci1 = mockModuleById("ci01-organizational-forms-and-ownership")!;
    expect(mockModuleLabel(ci1)).toBe("Corporate Issuers · Module 1");
    expect(mockModuleCode(ci1)).toBe("CI1");
  });

  it("maps every test to curriculum modules that exist", () => {
    const catalog = new Set(READING_CATALOG.readings.map(reading => reading.id));
    for (const module of MOCK_MODULES) {
      expect(module.catalogIds.length).toBeGreaterThan(0);
      for (const id of module.catalogIds) expect(catalog.has(id)).toBe(true);
    }
    // Economics follows the 2027 outline one to one: EC1 = Module 012 … EC8 = Module 019.
    expect(mockModulesInTopic("Economics").map(module => module.catalogIds)).toEqual(
      [12, 13, 14, 15, 16, 17, 18, 19].map(number => [`cfa-2027-outline-m0${number}`]),
    );
    expect(mockModulesInTopic("Corporate Issuers").map(module => module.catalogIds)).toEqual(
      [20, 21, 22, 23, 24, 25, 26].map(number => [`cfa-2027-outline-m0${number}`]),
    );
    // Each catalog module stays within its own topic.
    for (const module of MOCK_MODULES) {
      for (const id of module.catalogIds) {
        expect(READING_CATALOG.readings.find(reading => reading.id === id)?.topic).toBe(module.topic);
      }
    }
  });

  it("finds the tests for a set of curriculum modules", () => {
    expect(mockModulesForCatalog(["cfa-2027-outline-m007"]).map(module => mockModuleCode(module))).toEqual(["QM7", "QM8", "QM9"]);
    expect(mockModulesForCatalog(["cfa-2027-outline-m018", "cfa-2027-outline-m020"]).map(module => module.id)).toEqual([
      "e07-capital-flows-fx-market",
      "ci01-organizational-forms-and-ownership",
    ]);
  });

  it("orders ids by topic, then number, with unknown ids last", () => {
    expect(mockModuleOrder("m11-big-data-techniques")).toBeLessThan(mockModuleOrder("e01-firm-and-market-structures"));
    expect(mockModuleOrder("m99-unknown")).toBe(MOCK_MODULES.length);
  });
});
