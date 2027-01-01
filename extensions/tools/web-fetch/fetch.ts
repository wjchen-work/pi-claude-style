/**
 * URL fetching, redirect policy, caching and HTML->Markdown conversion for
 * `WebFetch`, adapted from Claude Code's `WebFetchTool/utils.ts`.
 *
 * Differences from Claude Code:
 * - uses the platform `fetch` instead of axios (no runtime dependency);
 * - drops the Anthropic `api.anthropic.com` domain blocklist preflight — the
 *   permission guard confirms non-preapproved domains instead;
 * - adds SSRF guards for loopback/private hosts, since there is no Claude
 *   service sandbox in front of the request;
 * - converts HTML with the dependency-free `html.ts` instead of turndown.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSize } from "@earendil-works/pi-coding-agent";
import { htmlToMarkdown } from "./html.ts";
import { isPreapprovedHost } from "./preapproved.ts";

/** Maximum accepted URL length. */
const MAX_URL_LENGTH = 2000;
/** Maximum response body size (10MB). */
const MAX_HTTP_CONTENT_LENGTH = 10 * 1024 * 1024;
/** Timeout for the whole fetch chain (including permitted redirects). */
const FETCH_TIMEOUT_MS = 60_000;
/** Cap same-host redirect hops to prevent redirect loops. */
const MAX_REDIRECTS = 10;
/** Truncate content sent to the summarization model. */
export const MAX_MARKDOWN_LENGTH = 100_000;

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_SIZE_BYTES = 50 * 1024 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);

const USER_AGENT =
  "Mozilla/5.0 (compatible; pi-claude-style/0.1; +https://github.com/wjchen-work/pi-claude-style)";

export function isPreapprovedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return isPreapprovedHost(parsed.hostname, parsed.pathname);
  } catch {
    return false;
  }
}

const PRIVATE_IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;

  // IPv6 literals: only allow public-looking global unicast. Loopback, ULA
  // (fc00::/7), link-local (fe80::/10) and unspecified are rejected.
  if (host.includes(":")) {
    const first = host.split(":")[0] ?? "";
    if (host === "::1" || host === "::") return true;
    if (/^f[cd][0-9a-f]{0,2}$/i.test(first)) return true;
    if (/^fe[89ab][0-9a-f]?$/i.test(first)) return true;
    return false;
  }

  const match = PRIVATE_IPV4_PATTERN.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map((part) => Number.parseInt(part, 10));
  if (octets.some((octet) => !Number.isFinite(octet) || octet > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** Whether a URL is acceptable for WebFetch (protocol, credentials, public host). */
export function validateURL(url: string): boolean {
  if (!url || url.length > MAX_URL_LENGTH) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  // URLs with embedded credentials are rejected (data exfiltration / phishing).
  if (parsed.username || parsed.password) return false;

  // Public hosts must be multi-label (this rejects localhost and bare names).
  const hostname = parsed.hostname;
  const parts = hostname.split(".");
  if (parts.length < 2) return false;
  if (isPrivateHost(hostname)) return false;

  return true;
}

/**
 * Whether a redirect is safe to follow automatically: same protocol, port and
 * host (after adding/removing a leading "www."), no credentials. Cross-host
 * redirects are reported to the model instead of being followed.
 */
export function isPermittedRedirect(originalUrl: string, redirectUrl: string): boolean {
  try {
    const original = new URL(originalUrl);
    const redirect = new URL(redirectUrl);
    if (redirect.protocol !== original.protocol) return false;
    if (redirect.port !== original.port) return false;
    if (redirect.username || redirect.password) return false;
    const stripWww = (hostname: string): string => hostname.replace(/^www\./, "");
    return stripWww(original.hostname) === stripWww(redirect.hostname);
  } catch {
    return false;
  }
}

export interface RedirectInfo {
  type: "redirect";
  originalUrl: string;
  redirectUrl: string;
  statusCode: number;
}

export interface FetchedContent {
  content: string;
  bytes: number;
  code: number;
  codeText: string;
  contentType: string;
  persistedPath?: string;
  persistedSize?: number;
  cached?: boolean;
}

function redirectStatusText(statusCode: number): string {
  switch (statusCode) {
    case 301:
      return "Moved Permanently";
    case 308:
      return "Permanent Redirect";
    case 307:
      return "Temporary Redirect";
    default:
      return "Found";
  }
}

function isBinaryContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mime) return false;
  if (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("javascript")
  ) {
    return false;
  }
  return (
    mime.startsWith("image/") ||
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    mime.startsWith("application/vnd.") ||
    mime === "application/pdf" ||
    mime === "application/zip" ||
    mime === "application/gzip" ||
    mime === "application/octet-stream"
  );
}

const BINARY_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/gzip": "gz",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

function binaryExtension(contentType: string): string {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return BINARY_EXTENSIONS[mime] ?? "bin";
}

async function persistBinaryContent(
  data: Buffer,
  contentType: string,
): Promise<{ path: string; size: number } | undefined> {
  try {
    const dir = join(tmpdir(), "pi-claude-style-webfetch");
    await mkdir(dir, { recursive: true });
    const name = `webfetch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${binaryExtension(contentType)}`;
    const path = join(dir, name);
    await writeFile(path, data);
    return { path, size: data.length };
  } catch {
    return undefined;
  }
}

/** Whether a fetched response is binary and should be saved to disk for inspection. */
export function binaryFetchNote(contentType: string, size: number, path: string): string {
  return `[Binary content (${contentType}, ${formatSize(size)}) also saved to ${path}]`;
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
  onLimit: () => void,
): Promise<Buffer> {
  const body = response.body;
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        onLimit();
        throw new Error(`Response exceeds the ${formatSize(maxBytes)} size limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

interface CacheEntry {
  content: string;
  contentType: string;
  bytes: number;
  code: number;
  codeText: string;
  persistedPath?: string;
  persistedSize?: number;
  expiresAt: number;
  contentBytes: number;
}

const urlCache = new Map<string, CacheEntry>();
let cacheBytes = 0;

function cacheGet(url: string): CacheEntry | undefined {
  const entry = urlCache.get(url);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    urlCache.delete(url);
    cacheBytes -= entry.contentBytes;
    return undefined;
  }
  // Refresh LRU position.
  urlCache.delete(url);
  urlCache.set(url, entry);
  return entry;
}

function cacheSet(url: string, entry: CacheEntry): void {
  const existing = urlCache.get(url);
  if (existing) {
    urlCache.delete(url);
    cacheBytes -= existing.contentBytes;
  }
  urlCache.set(url, entry);
  cacheBytes += entry.contentBytes;
  // Evict least-recently-used entries until under the size cap.
  while (cacheBytes > MAX_CACHE_SIZE_BYTES && urlCache.size > 1) {
    const oldest = urlCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = urlCache.get(oldest);
    urlCache.delete(oldest);
    if (evicted) cacheBytes -= evicted.contentBytes;
  }
}

/** Drop the WebFetch cache (called on `session_shutdown`). */
export function clearWebFetchCache(): void {
  urlCache.clear();
  cacheBytes = 0;
}

interface LinkedAbort {
  signal: AbortSignal;
  cleanup: () => void;
}

/** Combine the caller's abort signal with a fetch timeout. */
function linkedSignal(caller: AbortSignal | undefined, timeoutMs: number): LinkedAbort {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(caller?.reason);
  if (caller) {
    if (caller.aborted) controller.abort(caller.reason);
    else caller.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`));
  }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}

interface FetchResult {
  response: Response;
}

async function fetchWithPermittedRedirects(
  url: string,
  signal: AbortSignal,
): Promise<FetchResult | RedirectInfo> {
  let currentUrl = url;
  for (let depth = 0; depth <= MAX_REDIRECTS; depth++) {
    const response = await fetch(currentUrl, {
      redirect: "manual",
      signal,
      headers: {
        Accept: "text/markdown, text/html, */*",
        "User-Agent": USER_AGENT,
      },
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        throw new Error("Redirect missing Location header");
      }
      const redirectUrl = new URL(location, currentUrl).toString();
      if (!isPermittedRedirect(currentUrl, redirectUrl)) {
        return { type: "redirect", originalUrl: url, redirectUrl, statusCode: response.status };
      }
      currentUrl = redirectUrl;
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Request failed with status ${response.status} ${response.statusText}`);
    }

    return { response };
  }
  throw new Error(`Too many redirects (exceeded ${MAX_REDIRECTS})`);
}

/**
 * Fetch a URL and return its content as Markdown (HTML is converted). Returns
 * a {@link RedirectInfo} for cross-host redirects instead of following them,
 * matching Claude Code's WebFetch behavior. Results are cached for 15 minutes.
 */
export async function getURLMarkdownContent(
  url: string,
  signal: AbortSignal | undefined,
): Promise<FetchedContent | RedirectInfo> {
  if (!validateURL(url)) {
    throw new Error("Invalid URL");
  }

  const cached = cacheGet(url);
  if (cached) {
    return {
      content: cached.content,
      contentType: cached.contentType,
      bytes: cached.bytes,
      code: cached.code,
      codeText: cached.codeText,
      persistedPath: cached.persistedPath,
      persistedSize: cached.persistedSize,
      cached: true,
    };
  }

  let upgradedUrl = url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:") {
      parsed.protocol = "https:";
      upgradedUrl = parsed.toString();
    }
  } catch {
    throw new Error("Invalid URL");
  }

  const linked = linkedSignal(signal, FETCH_TIMEOUT_MS);
  try {
    const fetched = await fetchWithPermittedRedirects(upgradedUrl, linked.signal);
    if ("type" in fetched && fetched.type === "redirect") return fetched;

    const { response } = fetched as FetchResult;
    const contentType = response.headers.get("content-type") ?? "";

    const declaredLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_HTTP_CONTENT_LENGTH) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Response exceeds the ${formatSize(MAX_HTTP_CONTENT_LENGTH)} size limit`);
    }

    const rawBuffer = await readBodyWithLimit(response, MAX_HTTP_CONTENT_LENGTH, () => undefined);
    const bytes = rawBuffer.length;
    const textContent = rawBuffer.toString("utf-8");

    let markdownContent: string;
    let contentBytes: number;
    if (contentType.toLowerCase().includes("text/html") || contentType.toLowerCase().includes("xhtml")) {
      markdownContent = htmlToMarkdown(textContent);
      contentBytes = Buffer.byteLength(markdownContent);
    } else {
      markdownContent = textContent;
      contentBytes = bytes;
    }

    let persistedPath: string | undefined;
    let persistedSize: number | undefined;
    if (isBinaryContentType(contentType)) {
      const persisted = await persistBinaryContent(rawBuffer, contentType);
      if (persisted) {
        persistedPath = persisted.path;
        persistedSize = persisted.size;
      }
    }

    const result: FetchedContent = {
      content: markdownContent,
      contentType,
      bytes,
      code: response.status,
      codeText: response.statusText || "OK",
      persistedPath,
      persistedSize,
    };
    // Cache under the URL the caller asked for, not the upgraded/redirected one.
    cacheSet(url, {
      content: markdownContent,
      contentType,
      bytes,
      code: result.code,
      codeText: result.codeText,
      persistedPath,
      persistedSize,
      expiresAt: Date.now() + CACHE_TTL_MS,
      contentBytes: Math.max(1, contentBytes),
    });
    return result;
  } catch (error) {
    if (signal?.aborted) throw new Error("Request aborted");
    if (error instanceof Error && error.name === "AbortError") {
      const reason = linked.signal.reason;
      if (reason instanceof Error) throw reason;
      throw new Error("Request timed out");
    }
    throw error;
  } finally {
    linked.cleanup();
  }
}

export { redirectStatusText };
