import type { TaskQuestion } from "../types.js";

const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 12;
const MAX_PROMPT_LENGTH = 2000;
const MAX_OPTION_LENGTH = 200;
const MAX_ID_LENGTH = 100;
const DEFAULT_PROMPT = "请补充信息以继续任务。";

const CHOICE_MARKER =
  /(?:choose|select|pick|option|which|prefer|answer|confirm|选择|选项|哪个|哪些|是否|要不要|确认)/i;
const MULTI_MARKER =
  /(?:select all|choose all|all that apply|multiple (?:answers|choices|options)|multi-select|多选|可多选|选择多项|选择所有)/i;

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function trimOption(value: string): string {
  return value.replace(/^[\s\-*•]+|[\s。？?；;，,、：:]+$/g, "").trim();
}

function splitOptions(value: string): string[] {
  return value
    .split(/[|；;，,、]|\s+or\s+|\s+或者\s+/i)
    .map(trimOption)
    .filter(Boolean);
}

function uniqueOptions(values: string[]): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const value of values) {
    const option = cleanText(value, MAX_OPTION_LENGTH);
    if (!option) continue;
    const key = option.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(option);
    if (options.length === MAX_OPTIONS) break;
  }
  return options;
}

function labelledOptions(prompt: string, pattern: RegExp): string[] {
  const options: string[] = [];
  for (const match of prompt.matchAll(pattern)) options.push(match[1] ?? "");
  return options;
}

function inferOptions(prompt: string): string[] {
  if (!CHOICE_MARKER.test(prompt)) return [];

  const lettered = labelledOptions(
    prompt,
    /(?:^|[\s(（:：;；])[A-Za-z][).、:：]\s*([^\n]*?)(?=(?:[\s(（:：;；][A-Za-z][).、:：]\s*)|$)/g,
  );
  if (lettered.length >= 2) {
    const options = uniqueOptions(lettered);
    if (options.length >= 2) return options;
  }

  const numbered = labelledOptions(
    prompt,
    /(?:^|[\s(（])\d{1,2}[).、:：]\s*([^\n]*?)(?=(?:[\s(（]\d{1,2}[).、:：]\s*)|$)/g,
  );
  if (numbered.length >= 2) {
    const options = uniqueOptions(numbered);
    if (options.length >= 2) return options;
  }

  const explicit =
    /(?:options?|choices?|选项|候选答案)\s*[:：]\s*([^\n。？?]+)/i.exec(prompt);
  if (explicit) {
    const options = uniqueOptions(splitOptions(explicit[1] ?? ""));
    if (options.length >= 2) return options;
  }

  if (/\byes\s*(?:\/|or)\s*no\b/i.test(prompt)) return ["Yes", "No"];
  if (/(?:是\s*(?:\/|或|还是)\s*否)|是否继续|要不要/.test(prompt)) return ["是", "否"];

  const parenthesised = /\(([^()]{1,120})\)|（([^（）]{1,120})）/.exec(prompt);
  if (parenthesised) {
    const options = uniqueOptions(splitOptions(parenthesised[1] ?? parenthesised[2] ?? ""));
    if (options.length >= 2) return options;
  }

  return [];
}

function normalizeQuestion(value: unknown, index: number): TaskQuestion | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const prompt = cleanText(record.prompt, MAX_PROMPT_LENGTH);
  if (!prompt) return null;

  const requestedType =
    record.type === "single" || record.type === "multi" || record.type === "text"
      ? record.type
      : "text";
  const options =
    requestedType === "text"
      ? []
      : uniqueOptions(
          Array.isArray(record.options)
            ? record.options.map((option) => String(option))
            : [],
        );
  const type: TaskQuestion["type"] =
    requestedType !== "text" && options.length >= 2 ? requestedType : "text";
  const placeholder = cleanText(record.placeholder, MAX_OPTION_LENGTH);

  return {
    id: cleanText(record.id, MAX_ID_LENGTH) ?? `q${index}`,
    type,
    prompt,
    ...(type !== "text" ? { options } : {}),
    ...(typeof record.required === "boolean" ? { required: record.required } : {}),
    ...(placeholder ? { placeholder } : {}),
  };
}

function fallbackQuestion(input: {
  notice?: string;
  summary?: string;
}): TaskQuestion {
  const prompt =
    cleanText(input.notice, MAX_PROMPT_LENGTH) ??
    cleanText(input.summary, MAX_PROMPT_LENGTH) ??
    DEFAULT_PROMPT;
  const options = inferOptions(prompt);
  const type: TaskQuestion["type"] =
    options.length >= 2 ? (MULTI_MARKER.test(prompt) ? "multi" : "single") : "text";
  return {
    id: "q1",
    type,
    prompt,
    ...(type !== "text" ? { options } : {}),
    required: true,
  };
}

/** Normalize AI-submitted questions and guarantee a usable prompt for every needs_input result. */
export function normalizeTaskQuestions(input: {
  questions?: unknown;
  notice?: string;
  summary?: string;
}): TaskQuestion[] {
  const questions: TaskQuestion[] = [];
  const usedIds = new Set<string>();
  const raw = Array.isArray(input.questions) ? input.questions : [];

  for (const item of raw.slice(0, MAX_QUESTIONS)) {
    const question = normalizeQuestion(item, questions.length + 1);
    if (!question) continue;
    let id = question.id;
    if (usedIds.has(id)) {
      id = `q${questions.length + 1}`;
      while (usedIds.has(id)) id = `q${Number(id.slice(1)) + 1}`;
    }
    usedIds.add(id);
    questions.push({ ...question, id });
  }

  return questions.length ? questions : [fallbackQuestion(input)];
}
