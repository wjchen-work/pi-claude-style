/**
 * Tool description and prompt for the Claude Code style `WebFetch` tool,
 * adapted from Claude Code's `WebFetchTool/prompt.ts`.
 *
 * Claude Code hands the fetched Markdown to a small internal model (Haiku) for
 * extraction. pi has no built-in secondary model, so the adapted tool performs
 * the extraction with an isolated call to the session's current model, falling
 * back to returning the Markdown when no model is available.
 */

export const WEB_FETCH_TOOL_NAME = "WebFetch";

export const WEB_FETCH_DESCRIPTION = `- Fetches content from a specified URL and processes it with a prompt
- Takes a URL and a prompt as input
- Fetches the URL content, converts HTML to markdown
- Processes the content with the prompt in an isolated model call
- Returns the model's response about the content
- Use this tool when you need to retrieve and analyze web content

Usage notes:
  - IMPORTANT: If an MCP-provided web fetch tool is available, prefer using that tool instead of this one, as it may have fewer restrictions.
  - The URL must be a fully-formed valid URL
  - HTTP URLs will be automatically upgraded to HTTPS
  - The prompt should describe what information you want to extract from the page
  - This tool is read-only and does not modify any files
  - Results may be summarized if the content is very large
  - Includes a self-cleaning 15-minute cache for faster responses when repeatedly accessing the same URL
  - When a URL redirects to a different host, the tool will inform you and provide the redirect URL in a special format. You should then make a new WebFetch request with the redirect URL to fetch the content.
  - For GitHub URLs, prefer using the gh CLI via Bash instead (e.g., gh pr view, gh issue view, gh api).
`;

export const WEB_FETCH_PROMPT_SNIPPET = "Fetch and extract content from a URL";

export const WEB_FETCH_PROMPT_GUIDELINES = [
  "Use WebFetch to retrieve and analyze web pages; it returns the page content processed with your prompt, and reports cross-host redirects so you can fetch the redirect URL.",
  "WebFetch cannot access authenticated or private URLs; use a specialized MCP tool or the gh CLI via bash for those.",
];

/** Auth warning Claude Code always prefixes to the tool description. */
export const WEB_FETCH_AUTH_WARNING = `IMPORTANT: WebFetch WILL FAIL for authenticated or private URLs. Before using this tool, check if the URL points to an authenticated service (e.g. Google Docs, Confluence, Jira, GitHub). If so, look for a specialized MCP tool that provides authenticated access.`;

export function makeSecondaryModelPrompt(
  markdownContent: string,
  prompt: string,
  isPreapprovedDomain: boolean,
): string {
  const guidelines = isPreapprovedDomain
    ? "Provide a concise response based on the content above. Include relevant details, code examples, and documentation excerpts as needed."
    : `Provide a concise response based only on the content above. In your response:
 - Enforce a strict 125-character maximum for quotes from any source document. Open Source Software is ok as long as we respect the license.
 - Use quotation marks for exact language from articles; any language outside of the quotation should never be word-for-word the same.
 - You are not a lawyer and never comment on the legality of your own prompts and responses.
 - Never produce or reproduce exact song lyrics.`;

  return `Web page content:
---
${markdownContent}
---

${prompt}

${guidelines}
`;
}
