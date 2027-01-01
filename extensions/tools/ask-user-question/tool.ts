/**
 * Claude Code style `AskUserQuestion` tool.
 *
 * Mirrors Claude Code's `AskUserQuestionTool` schema and semantics (1-4
 * questions, 2-4 options each, optional multiSelect, optional Markdown
 * previews), collecting answers in an interactive dialog and returning
 * `User has answered your questions: ...` to the model.
 */

import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../shared/text.ts";
import {
  ASK_USER_QUESTION_DESCRIPTION,
  ASK_USER_QUESTION_PROMPT,
  ASK_USER_QUESTION_PROMPT_GUIDELINES,
  ASK_USER_QUESTION_PROMPT_SNIPPET,
  ASK_USER_QUESTION_TOOL_NAME,
} from "./prompt.ts";
import {
  renderAskUserQuestionCall,
  renderAskUserQuestionResult,
} from "./rendering.ts";
import type {
  AskAnswersResult,
  AskUserQuestionDetails,
  Question,
  QuestionAnnotation,
  QuestionOption,
} from "./types.ts";
import { askUserQuestionsFallback, askUserQuestionsTui } from "./ui.ts";

const questionOptionSchema = Type.Object({
  label: Type.String({
    minLength: 1,
    description:
      "The display text for this option that the user will see and select. Should be concise (1-5 words) and clearly describe the choice.",
  }),
  description: Type.String({
    description:
      "Explanation of what this option means or what will happen if chosen. Useful for providing context about trade-offs or implications.",
  }),
  preview: Type.Optional(
    Type.String({
      description:
        "Optional preview content rendered when this option is focused. Use for mockups, code snippets, or visual comparisons that help users compare options. See the tool description for the expected content format.",
    }),
  ),
});

const questionSchema = Type.Object({
  question: Type.String({
    minLength: 1,
    description:
      'The complete question to ask the user. Should be clear, specific, and end with a question mark. Example: "Which library should we use for date formatting?" If multiSelect is true, phrase it accordingly, e.g. "Which features do you want to enable?"',
  }),
  header: Type.String({
    description:
      'Very short label displayed as a chip/tag (max 12 chars). Examples: "Auth method", "Library", "Approach".',
  }),
  options: Type.Array(questionOptionSchema, {
    minItems: 2,
    maxItems: 4,
    description:
      "The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). There should be no 'Other' option, that will be provided automatically.",
  }),
  multiSelect: Type.Optional(
    Type.Boolean({
      description:
        "Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive.",
    }),
  ),
});

const askUserQuestionSchema = Type.Object({
  questions: Type.Array(questionSchema, {
    minItems: 1,
    maxItems: 4,
    description: "Questions to ask the user (1-4 questions)",
  }),
});

function errorResult(
  message: string,
  questions: Question[] = [],
): { content: { type: "text"; text: string }[]; details: AskUserQuestionDetails; isError: true } {
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    details: { questions, answers: {} },
    isError: true,
  };
}

function cancelledResult(questions: Question[]): {
  content: { type: "text"; text: string }[];
  details: AskUserQuestionDetails;
} {
  return {
    content: [{ type: "text", text: "User declined to answer questions" }],
    details: { questions, answers: {}, cancelled: true },
  };
}

function normalizeQuestions(raw: unknown): Question[] | string {
  if (!Array.isArray(raw)) return "questions must be an array";
  if (raw.length < 1 || raw.length > 4) return "questions must contain 1-4 items";

  const questions: Question[] = [];
  const questionTexts = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") return `questions[${i}] must be an object`;
    const item = entry as Record<string, unknown>;
    if (typeof item.question !== "string" || !item.question.trim()) {
      return `questions[${i}].question must be a non-empty string`;
    }
    if (typeof item.header !== "string") {
      return `questions[${i}].header must be a string`;
    }
    if (item.multiSelect !== undefined && typeof item.multiSelect !== "boolean") {
      return `questions[${i}].multiSelect must be a boolean`;
    }
    if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 4) {
      return `questions[${i}].options must contain 2-4 options`;
    }
    const options: QuestionOption[] = [];
    const labels = new Set<string>();
    for (let j = 0; j < item.options.length; j++) {
      const rawOption = item.options[j];
      if (!rawOption || typeof rawOption !== "object") {
        return `questions[${i}].options[${j}] must be an object`;
      }
      const option = rawOption as Record<string, unknown>;
      if (typeof option.label !== "string" || !option.label.trim()) {
        return `questions[${i}].options[${j}].label must be a non-empty string`;
      }
      if (typeof option.description !== "string") {
        return `questions[${i}].options[${j}].description must be a string`;
      }
      if (option.preview !== undefined && typeof option.preview !== "string") {
        return `questions[${i}].options[${j}].preview must be a string`;
      }
      if (labels.has(option.label)) {
        return "Question texts must be unique, option labels must be unique within each question";
      }
      labels.add(option.label);
      options.push({
        label: option.label,
        description: option.description,
        ...(option.preview !== undefined ? { preview: option.preview } : {}),
      });
    }
    if (questionTexts.has(item.question)) {
      return "Question texts must be unique, option labels must be unique within each question";
    }
    questionTexts.add(item.question);
    questions.push({
      question: item.question,
      header: item.header,
      options,
      multiSelect: item.multiSelect === true,
    });
  }
  return questions;
}

function buildModelResultText(
  answers: Record<string, string>,
  annotations: Record<string, QuestionAnnotation> | undefined,
): string {
  const answersText = Object.entries(answers)
    .map(([questionText, answer]) => {
      const annotation = annotations?.[questionText];
      const parts = [`"${questionText}"="${answer}"`];
      if (annotation?.preview) parts.push(`selected preview:\n${annotation.preview}`);
      if (annotation?.notes) parts.push(`user notes: ${annotation.notes}`);
      return parts.join(" ");
    })
    .join(", ");
  return `User has answered your questions: ${answersText}. You can now continue with the user's answers in mind.`;
}

export function registerAskUserQuestionTool(pi: ExtensionAPI): void {
  pi.registerTool<typeof askUserQuestionSchema, AskUserQuestionDetails>({
    name: ASK_USER_QUESTION_TOOL_NAME,
    label: "AskUserQuestion",
    description: `${ASK_USER_QUESTION_DESCRIPTION}\n\n${ASK_USER_QUESTION_PROMPT}`,
    promptSnippet: ASK_USER_QUESTION_PROMPT_SNIPPET,
    promptGuidelines: ASK_USER_QUESTION_PROMPT_GUIDELINES,
    parameters: askUserQuestionSchema,
    renderShell: "self",
    executionMode: "sequential",
    constrainedSampling: { type: "json_schema", strict: "prefer" },

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const rawQuestions = (params as { questions?: unknown } | undefined)?.questions;
      const normalized = normalizeQuestions(rawQuestions);
      if (typeof normalized === "string") return errorResult(normalized);
      const questions = normalized;

      if (signal?.aborted) return cancelledResult(questions);

      let result: AskAnswersResult;
      try {
        if (ctx.mode === "tui") {
          result = await askUserQuestionsTui(ctx, questions, signal);
        } else if (ctx.hasUI) {
          result = await askUserQuestionsFallback(ctx.ui, questions, signal);
        } else {
          return errorResult(
            `AskUserQuestion requires an interactive UI (${ctx.mode} mode has no dialog UI)`,
            questions,
          );
        }
      } catch (error) {
        return errorResult(`AskUserQuestion failed: ${errorMessage(error)}`, questions);
      }

      if (result.cancelled) return cancelledResult(questions);

      const annotations =
        result.annotations && Object.keys(result.annotations).length > 0
          ? result.annotations
          : undefined;
      const details: AskUserQuestionDetails = {
        questions,
        answers: result.answers,
        ...(annotations ? { annotations } : {}),
      };
      return {
        content: [{ type: "text", text: buildModelResultText(result.answers, annotations) }],
        details,
      };
    },

    renderCall(args, theme, context) {
      return renderAskUserQuestionCall(args, theme, context);
    },

    renderResult(result, options, theme, context) {
      return renderAskUserQuestionResult(result, options, theme, context);
    },
  });
}
