import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertIndependentPracticeQuestions,
  parsePracticeBankDraft,
  questionSimilarity,
} from "../src/lib/practiceContent.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(root, "..", "output", "json");
const playbookFile = path.join(
  output,
  "Hamad_CFA_Level_I_Session_04_Private_Playbook.json",
);
const practiceDir = path.join(output, "practice-session-04-expanded");

// Use the archived private prompts only as the practice originality corpus.
const playbook = JSON.parse(fs.readFileSync(playbookFile, "utf8"));
if (playbook.manifest?.id !== "hamad-cfa-mastery-session-04") {
  throw new Error("Expected the archived Session 04 playbook.");
}
const sessionPrompts = playbook.chunks
  .flatMap((chunk) => chunk.stages)
  .flatMap((stage) => stage.cards)
  .flatMap((card) => [card.prompt, ...card.ask])
  .filter(prompt => typeof prompt === "string" && prompt.trim());
if (!sessionPrompts.length) throw new Error("The Session 04 originality corpus is empty.");
const files = fs
  .readdirSync(practiceDir)
  .filter((name) => /_M0(17|18|19|20|21|22|23|24|25|26)_Expanded_Practice\.json$/.test(name))
  .sort();
if (files.length !== 10) throw new Error(`Expected 10 practice banks; found ${files.length}.`);
const allQuestions = [];
const bankReports = [];
for (const file of files) {
  const bank = parsePracticeBankDraft(
    JSON.parse(fs.readFileSync(path.join(practiceDir, file), "utf8")),
  );
  if (bank.questions.length !== 50) {
    throw new Error(`${file} has ${bank.questions.length} questions; expected 50.`);
  }
  assertIndependentPracticeQuestions(bank, sessionPrompts);
  const maximumSessionSimilarity = Math.max(
    ...bank.questions.flatMap((question) =>
      sessionPrompts.map((prompt) => questionSimilarity(question.prompt, prompt)),
    ),
  );
  bankReports.push({ file, questions: bank.questions.length, maximumSessionSimilarity });
  allQuestions.push(...bank.questions);
}
if (allQuestions.length !== 500) throw new Error("Expected 500 practice questions.");
if (new Set(allQuestions.map((question) => question.id)).size !== 500) {
  throw new Error("Practice question IDs are not globally unique.");
}
if (new Set(allQuestions.map((question) => question.prompt)).size !== 500) {
  throw new Error("Practice prompts are not globally unique.");
}
let maximumCrossBankSimilarity = 0;
for (let left = 0; left < allQuestions.length; left += 1) {
  for (let right = left + 1; right < allQuestions.length; right += 1) {
    maximumCrossBankSimilarity = Math.max(
      maximumCrossBankSimilarity,
      questionSimilarity(allQuestions[left].prompt, allQuestions[right].prompt),
    );
  }
}
if (maximumCrossBankSimilarity >= 0.88) {
  throw new Error(
    `Practice near-duplicate threshold exceeded (${maximumCrossBankSimilarity.toFixed(3)}).`,
  );
}

const maximumPracticeToSessionSimilarity = Math.max(
  ...bankReports.map((item) => item.maximumSessionSimilarity),
);
console.log(
  JSON.stringify(
    {
      practiceBanks: files.length,
      practiceQuestions: allQuestions.length,
      maximumPracticeToSessionSimilarity,
      maximumCrossBankSimilarity,
    },
    null,
    2,
  ),
);
