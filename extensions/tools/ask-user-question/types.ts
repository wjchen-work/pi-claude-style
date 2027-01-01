/**
 * Types shared by the `AskUserQuestion` tool, its TUI dialog and renderers.
 * Mirrors Claude Code's `AskUserQuestionTool` question / answer shape.
 */

export interface QuestionOption {
  /** Display text for the option the user sees and selects. */
  label: string;
  /** Explanation shown under the label (context / trade-offs). */
  description: string;
  /** Optional Markdown preview shown beside the options. */
  preview?: string;
}

export interface Question {
  /** Complete question text; also the key for answers and annotations. */
  question: string;
  /** Short chip/tag shown in the navigation bar (max 12 chars). */
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export interface QuestionAnnotation {
  /** Preview content of the selected option, if the question used previews. */
  preview?: string;
  /** Free-text notes the user added to their selection. */
  notes?: string;
}

export interface AskUserQuestionDetails {
  questions: Question[];
  /** Question text -> answer string; multi-select answers are comma-separated. */
  answers: Record<string, string>;
  annotations?: Record<string, QuestionAnnotation>;
  cancelled?: boolean;
}

export interface AskAnswersResult {
  answers: Record<string, string>;
  annotations?: Record<string, QuestionAnnotation>;
  cancelled: boolean;
}
