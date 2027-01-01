/**
 * Side question ("/btw") support.
 *
 * Mirrors Claude Code's `src/utils/sideQuestion.ts`: the question is wrapped in
 * a system reminder telling the model to answer directly in one response
 * without tools, then asked against the current conversation transcript so the
 * answer shares the main conversation's context (and prompt cache) without
 * adding anything to the transcript.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

/** Wrapper Claude Code puts around a side question. */
const SIDE_QUESTION_PREFIX = `<system-reminder>This is a side question from the user. You must answer this question directly in a single response.

IMPORTANT CONTEXT:
- You are a separate, lightweight agent spawned to answer this one question
- The main agent is NOT interrupted - it continues working independently in the background
- You share the conversation context but are a completely separate instance
- Do NOT reference being interrupted or what you were "previously doing" - that framing is incorrect

CRITICAL CONSTRAINTS:
- You have NO tools available - you cannot read files, run commands, search, or take any actions
- This is a one-off response - there will be no follow-up turns
- You can ONLY provide information based on what you already know from the conversation context
- NEVER say things like "Let me try...", "I'll now...", "Let me check...", or promise to take any action
- If you don't know the answer, say so - do not offer to look it up or investigate

Simply answer the question with the information you have.</system-reminder>

`;

type ChatModel = NonNullable<ExtensionCommandContext["model"]>;

export interface SideQuestionResult {
  /** Answer text, or `null` when nothing usable came back. */
  response: string | null;
  provider: string;
  model: string;
  usage: AssistantMessage["usage"];
}

/** Prefix the question with Claude Code's side-question instructions. */
export function buildSideQuestionPrompt(question: string): string {
  return `${SIDE_QUESTION_PREFIX}${question}`;
}

/** Drop an assistant message that is still streaming (not persisted by pi anyway). */
function stripInProgressAssistantMessage(messages: AgentMessage[]): AgentMessage[] {
  const last = messages[messages.length - 1];
  if (last?.role === "assistant" && last.stopReason === "pending") {
    return messages.slice(0, -1);
  }
  return messages;
}

/**
 * Drop trailing incomplete tool activity.
 *
 * While the main agent is running tools, the assistant message that issued the
 * tool calls is already persisted even though some (or all) results are still
 * missing. Sending an assistant message with unanswered `toolCall` blocks would
 * be an invalid transcript, so trim back to the last complete turn.
 */
function trimIncompleteToolActivity(messages: AgentMessage[]): AgentMessage[] {
  let end = messages.length;
  const resultIds = new Set<string>();
  while (end > 0) {
    const message = messages[end - 1];
    if (message.role !== "toolResult") break;
    resultIds.add(message.toolCallId);
    end--;
  }
  if (end === 0) return messages;

  const previous = messages[end - 1];
  if (previous.role === "assistant") {
    const toolCalls = previous.content.filter((part) => part.type === "toolCall");
    if (toolCalls.length > 0) {
      const complete = toolCalls.every((call) => resultIds.has(call.id));
      return complete ? messages : messages.slice(0, end - 1);
    }
  }

  return end === messages.length ? messages : messages.slice(0, end);
}

/**
 * Build the request context for a side question: the active conversation
 * transcript (honoring compaction and context edits) plus the wrapped question.
 *
 * System messages in the transcript already carry pi's system prompt and tool
 * declarations, so passing the messages as-is reproduces the main request's
 * prefix and gives the provider a chance to reuse its prompt cache.
 */
export function buildSideQuestionContext(
  ctx: ExtensionCommandContext,
  question: string,
): { systemPrompt?: string; messages: ReturnType<typeof convertToLlm> } {
  const projection = ctx.sessionManager.buildSessionProjection();
  const conversation = trimIncompleteToolActivity(
    stripInProgressAssistantMessage(projection.messages),
  );
  const messages = convertToLlm(conversation);
  messages.push({
    role: "user",
    content: [{ type: "text", text: buildSideQuestionPrompt(question) }],
    timestamp: Date.now(),
  });

  // Before the first turn the transcript has no system message yet; rebuild
  // pi's prompt like Claude Code's fallback when no cached prompt is saved.
  if (messages[0]?.role === "system") {
    return { messages };
  }
  return { systemPrompt: ctx.getSystemPrompt(), messages };
}

/**
 * Extract a display string from the response, mirroring Claude Code's
 * `extractSideQuestionResponse`: prefer text, explain a stray tool call, and
 * surface API errors when there is no assistant content.
 */
export function extractSideQuestionResponse(response: AssistantMessage): string | null {
  const textParts: string[] = [];
  for (const block of response.content) {
    if (block.type === "text") {
      textParts.push(block.text);
    }
  }
  const text = textParts.join("\n\n").trim();
  if (text) return text;

  for (const block of response.content) {
    if (block.type === "toolCall") {
      return `(The model tried to call ${block.name} instead of answering directly. Try rephrasing or ask in the main conversation.)`;
    }
  }

  if (response.errorMessage) {
    return `(API error: ${response.errorMessage})`;
  }

  return null;
}

/**
 * Run a side question as a single-turn request on the main model.
 *
 * Shares the session's prompt cache parameters (`sessionId`, thinking level,
 * identical transcript prefix) like Claude Code's forked agent, but never
 * writes the exchange into the main conversation.
 */
export async function runSideQuestion(
  ctx: ExtensionCommandContext,
  model: ChatModel,
  question: string,
  signal: AbortSignal,
): Promise<SideQuestionResult> {
  const context = buildSideQuestionContext(ctx, question);
  const reasoning = ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel;
  const response = await ctx.modelRegistry
    .streamSimple(model, context, {
      reasoning,
      signal,
      sessionId: ctx.sessionManager.getSessionId(),
    })
    .result();

  const aborted = signal.aborted || response.stopReason === "aborted";
  return {
    response: aborted ? null : extractSideQuestionResponse(response),
    provider: response.provider,
    model: response.model,
    usage: response.usage,
  };
}
