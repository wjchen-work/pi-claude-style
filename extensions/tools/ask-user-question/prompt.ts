/**
 * Tool description and prompt for the Claude Code style `AskUserQuestion`
 * tool, ported from Claude Code's `AskUserQuestionTool/prompt.ts`.
 *
 * The plan-mode note referencing `ExitPlanMode` is omitted because pi does not
 * ship that tool by default; the preview guidance is always included because
 * the pi dialog renders Markdown previews.
 */

export const ASK_USER_QUESTION_TOOL_NAME = "AskUserQuestion";
export const ASK_USER_QUESTION_CHIP_WIDTH = 12;

export const ASK_USER_QUESTION_DESCRIPTION =
  "Asks the user multiple choice questions to gather information, clarify ambiguity, understand preferences, make decisions or offer them choices.";

export const ASK_USER_QUESTION_PROMPT_SNIPPET =
  "Ask the user one or more multiple-choice questions";

export const ASK_USER_QUESTION_PROMPT_GUIDELINES = [
  'Use AskUserQuestion to clarify ambiguous instructions, gather preferences, or offer choices; each question has 2-4 options and users can always select "Other" to type a custom answer.',
];

export const ASK_USER_QUESTION_PROMPT = `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- Users will always be able to select "Other" to provide custom text input
- Use multiSelect: true to allow multiple answers to be selected for a question
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label
- Provide 1-4 questions per call, each with 2-4 options; question texts must be unique and option labels must be unique within each question

Preview feature:
Use the optional \`preview\` field on options when presenting concrete artifacts that users need to visually compare:
- ASCII mockups of UI layouts or components
- Code snippets showing different implementations
- Diagram variations
- Configuration examples

Preview content is rendered as markdown in a monospace box. Multi-line text with newlines is supported. When any option has a preview, the UI switches to a side-by-side layout with a vertical option list on the left and preview on the right, and the user can add notes to the selection. Do not use previews for simple preference questions where labels and descriptions suffice. Note: previews are only supported for single-select questions (not multiSelect).
`;
