import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeTaskQuestions } from "../src/tasks/questions.js";

describe("normalizeTaskQuestions", () => {
  it("keeps valid structured questions and fills missing ids", () => {
    const questions = normalizeTaskQuestions({
      questions: [
        {
          type: "single",
          prompt: "Pick a format",
          options: ["Markdown", "JSON"],
          required: true,
        },
        { id: "details", type: "text", prompt: "Add context", placeholder: "Notes" },
      ],
      notice: "Pick a format",
    });

    assert.deepEqual(questions, [
      {
        id: "q1",
        type: "single",
        prompt: "Pick a format",
        options: ["Markdown", "JSON"],
        required: true,
      },
      {
        id: "details",
        type: "text",
        prompt: "Add context",
        placeholder: "Notes",
      },
    ]);
  });

  it("downgrades choices without enough options to free text", () => {
    const [question] = normalizeTaskQuestions({
      questions: [
        { id: "q1", type: "multi", prompt: "Pick some", options: ["Only one"] },
      ],
      notice: "Pick some",
    });

    assert.equal(question?.type, "text");
    assert.equal(question?.options, undefined);
  });

  it("falls back to a required text question for notice-only tasks", () => {
    assert.deepEqual(
      normalizeTaskQuestions({
        notice: "What should the output include?",
        summary: "Clarify the output",
      }),
      [
        {
          id: "q1",
          type: "text",
          prompt: "What should the output include?",
          required: true,
        },
      ],
    );
  });

  it("infers conservative single and multi choice options", () => {
    const single = normalizeTaskQuestions({
      notice: "Choose one: A. Markdown B. JSON",
    });
    assert.equal(single[0]?.type, "single");
    assert.deepEqual(single[0]?.options, ["Markdown", "JSON"]);

    const multi = normalizeTaskQuestions({
      notice: "Select all that apply: 1) Alpha 2) Beta 3) Gamma",
    });
    assert.equal(multi[0]?.type, "multi");
    assert.deepEqual(multi[0]?.options, ["Alpha", "Beta", "Gamma"]);

    const chinese = normalizeTaskQuestions({
      notice: "请选择：A、Markdown；B、JSON",
    });
    assert.deepEqual(chinese[0]?.options, ["Markdown", "JSON"]);
  });

  it("caps the number of persisted questions", () => {
    const questions = Array.from({ length: 25 }, (_, index) => ({
      id: `q${index}`,
      type: "text" as const,
      prompt: `Question ${index}`,
    }));
    assert.equal(normalizeTaskQuestions({ questions, notice: "Answer" }).length, 20);
  });
});
