/**
 * Claude Code style `WebFetch` tool.
 *
 * Mirrors Claude Code's `WebFetchTool` schema and behavior (URL + prompt,
 * HTML -> Markdown conversion, cross-host redirect reporting, 15-minute cache,
 * authenticated/private URL warning). Claude Code summarizes the page with an
 * internal Haiku call; here the summary uses the session's current model via
 * `ctx.modelRegistry.complete()` in an isolated request (no tools, no cache),
 * and falls back to returning the truncated Markdown if no model is available.
 */

import { Type } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import {
  binaryFetchNote,
  getURLMarkdownContent,
  isPreapprovedUrl,
  MAX_MARKDOWN_LENGTH,
  redirectStatusText,
  validateURL,
  type FetchedContent,
  type RedirectInfo,
} from "./fetch.ts";
import {
  makeSecondaryModelPrompt,
  WEB_FETCH_AUTH_WARNING,
  WEB_FETCH_DESCRIPTION,
  WEB_FETCH_PROMPT_GUIDELINES,
  WEB_FETCH_PROMPT_SNIPPET,
  WEB_FETCH_TOOL_NAME,
} from "./prompt.ts";
import { renderWebFetchCall, renderWebFetchResult } from "./rendering.ts";

const webFetchSchema = Type.Object({
  url: Type.String({ description: "The URL to fetch content from" }),
  prompt: Type.String({ description: "The prompt to run on the fetched content" }),
});

export interface WebFetchDetails {
  url: string;
  bytes: number;
  code: number;
  codeText: string;
  durationMs: number;
  contentType?: string;
  cached?: boolean;
  modelApplied?: boolean;
}

function errorResult(message: string): AgentToolResult<WebFetchDetails> {
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    details: {
      url: "",
      bytes: 0,
      code: 0,
      codeText: "",
      durationMs: 0,
    },
    isError: true,
  };
}

function redirectResult(
  redirect: RedirectInfo,
  prompt: string,
  durationMs: number,
): AgentToolResult<WebFetchDetails> {
  const statusText = redirectStatusText(redirect.statusCode);
  const message = `REDIRECT DETECTED: The URL redirects to a different host.

Original URL: ${redirect.originalUrl}
Redirect URL: ${redirect.redirectUrl}
Status: ${redirect.statusCode} ${statusText}

To complete your request, I need to fetch content from the redirected URL. Please use WebFetch again with these parameters:
- url: "${redirect.redirectUrl}"
- prompt: "${prompt}"`;
  return {
    content: [{ type: "text", text: message }],
    details: {
      url: redirect.originalUrl,
      bytes: Buffer.byteLength(message),
      code: redirect.statusCode,
      codeText: statusText,
      durationMs,
    },
  };
}

function truncateContent(content: string): string {
  if (content.length <= MAX_MARKDOWN_LENGTH) return content;
  return `${content.slice(0, MAX_MARKDOWN_LENGTH)}\n\n[Content truncated due to length...]`;
}

/**
 * Apply the tool prompt to fetched Markdown with an isolated completion call.
 * Returns undefined when no model is available or the call fails, so the tool
 * can fall back to returning the raw (truncated) Markdown.
 */
async function applyPromptToMarkdown(
  ctx: ExtensionToolContext,
  prompt: string,
  content: string,
  isPreapproved: boolean,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const model = ctx.model;
  if (!model) return undefined;

  const modelPrompt = makeSecondaryModelPrompt(truncateContent(content), prompt, isPreapproved);
  try {
    const response = await ctx.modelRegistry.complete(
      model,
      {
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: modelPrompt }],
            timestamp: Date.now(),
          },
        ],
      },
      { signal, cacheRetention: "none" },
    );
    if (signal?.aborted) return undefined;
    if (response.stopReason === "error" || response.stopReason === "aborted") return undefined;
    const text = response.content
      .filter((block): block is { type: "text"; text: string } => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

function buildResult(
  url: string,
  fetched: FetchedContent,
  result: string,
  startedAt: number,
  modelApplied: boolean,
): AgentToolResult<WebFetchDetails> {
  return {
    content: [{ type: "text", text: result }],
    details: {
      url,
      bytes: fetched.bytes,
      code: fetched.code,
      codeText: fetched.codeText,
      durationMs: Date.now() - startedAt,
      contentType: fetched.contentType,
      ...(fetched.cached ? { cached: true } : {}),
      modelApplied,
    },
  };
}

export function registerWebFetchTool(pi: ExtensionAPI): void {
  pi.registerTool<typeof webFetchSchema, WebFetchDetails>({
    name: WEB_FETCH_TOOL_NAME,
    label: "WebFetch",
    description: `${WEB_FETCH_AUTH_WARNING}\n${WEB_FETCH_DESCRIPTION}`,
    promptSnippet: WEB_FETCH_PROMPT_SNIPPET,
    promptGuidelines: WEB_FETCH_PROMPT_GUIDELINES,
    parameters: webFetchSchema,
    renderShell: "self",
    executionMode: "parallel",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const startedAt = Date.now();
      const url = typeof params.url === "string" ? params.url.trim() : "";
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      if (!url) return errorResult("Missing URL");
      if (!validateURL(url)) {
        return errorResult(`Invalid URL "${url}". The URL provided could not be parsed or is not allowed.`);
      }

      let fetched: FetchedContent | RedirectInfo;
      try {
        fetched = await getURLMarkdownContent(url, signal);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return errorResult(`WebFetch failed: ${message}`);
      }

      if ("type" in fetched && fetched.type === "redirect") {
        return redirectResult(fetched, prompt, Date.now() - startedAt);
      }

      const content = fetched as FetchedContent;
      const isPreapproved = isPreapprovedUrl(url);
      let result: string;
      let modelApplied = false;

      if (
        isPreapproved &&
        content.contentType.toLowerCase().includes("text/markdown") &&
        content.content.length < MAX_MARKDOWN_LENGTH
      ) {
        result = content.content;
      } else {
        const summarized = await applyPromptToMarkdown(
          ctx,
          prompt,
          content.content,
          isPreapproved,
          signal,
        );
        if (signal?.aborted) {
          return errorResult("Request aborted");
        }
        if (summarized !== undefined) {
          result = summarized;
          modelApplied = true;
        } else {
          result = truncateContent(content.content);
        }
      }

      if (content.persistedPath) {
        result += `\n\n${binaryFetchNote(
          content.contentType,
          content.persistedSize ?? content.bytes,
          content.persistedPath,
        )}`;
      }

      return buildResult(url, content, result, startedAt, modelApplied);
    },

    renderCall(args, theme, context) {
      return renderWebFetchCall(args, theme, context);
    },

    renderResult(result, options, theme, context) {
      return renderWebFetchResult(result, options, theme, context);
    },
  });
}
