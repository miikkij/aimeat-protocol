/**
 * @file src/services/ai/call-size.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many input tokens a call sends, as the planner prices it before the call runs
 *   (route-plan.ts estimate; on the node's key, node-key-hold.ts holds that price while it runs).
 *
 *   The estimate counted only the messages (/v1/llm) or the prompt and the system prompt
 *   (/v1/ai/complete), while the call also sends tools, a response format, pictures and files, which a
 *   provider bills as input. A call whose size sat in those parts was priced at a few cents, passed
 *   the allowance test and was debited its real cost only after it ran (secaudit2026oct26,
 *   node-key-hold.ts:estimate:node-key-estimate-omits-call-inputs). Now every part counts:
 *   - text and JSON at about four characters to a token, as before;
 *   - a picture at PICTURE_TOKENS, whatever its address, since a provider bills a picture by its
 *     pixels and not by the length of its data: URL;
 *   - a file by its bytes: a quarter for text, a sixteenth for a binary document such as a PDF, whose
 *     bytes are mostly layout and compression; a file sent as an address at FILE_ADDRESS_TOKENS.
 *   It is the estimate's `inputTokens`, which prices a call on the node's key; the owner's own price
 *   ceiling per call keeps reading `promptTokens`, so a call on an own key is judged as before.
 * @structure PICTURE_TOKENS · FILE_ADDRESS_TOKENS · chatCallInputTokens · sentTextTokens · textCallInputTokens
 * @usage
 *   estimate: { promptTokens, inputTokens: chatCallInputTokens(body), maxTokens }
 * @version-history
 *   v1.1.0 -- 2026-12-22 -- A /v1/llm call counts its picture and file parts as the text call does
 *     (an address was counted at its characters, about 20 tokens), a file sent as an address counts at
 *     50,000 tokens, and a file is a document only when its bytes say so, not when its declared type
 *     does (security review portion 31, F-4e31489954).
 *   v1.0.0 -- 2026-10-27 -- Initial (secaudit2026oct26).
 */
import type { TextFile } from './gateway.js';

/** What one picture is counted at: about what a provider bills a 1024-pixel picture. */
export const PICTURE_TOKENS = 1_000;
/** What one file or video sent as an address is counted at: its size is not known before the call,
 *  and a long PDF is some tens of thousands of tokens. */
export const FILE_ADDRESS_TOKENS = 50_000;

const tokensOfText = (chars: number): number => Math.ceil(chars / 4);

/** True for a file declared as text, whose bytes are its words. */
function isTextLike(mediaType: string): boolean {
  const t = mediaType.toLowerCase();
  return t.startsWith('text/') || t.includes('json') || t.includes('xml') || t.includes('csv') || t.includes('yaml');
}

/** The first bytes of the documents, pictures and recordings a model reads. */
const BINARY_STARTS = ['%PDF', 'PK\x03\x04', '\x89PNG', '\xff\xd8\xff', 'GIF8', 'RIFF', 'OggS', 'ID3', '\x1a\x45\xdf\xa3', '\xd0\xcf\x11\xe0', '\x1f\x8b'];
/** How much of a file is looked at, at its start and in its middle. */
const SAMPLE_BYTES = 1024;

/** Whether the bytes are a binary document's: a known first signature, or control bytes that text has none of. */
function isBinary(bytes: Uint8Array): boolean {
  const start = String.fromCharCode(...bytes.subarray(0, 8));
  if (BINARY_STARTS.some((s) => start.startsWith(s))) return true;
  // UTF-16 text has a zero byte in every character and says so in its byte order mark.
  if (start.startsWith('\xff\xfe') || start.startsWith('\xfe\xff')) return false;
  const middle = Math.max(0, (bytes.length >> 1) - (SAMPLE_BYTES >> 1));
  const isControl = (b: number) => b < 9 || (b > 13 && b < 32);
  return [bytes.subarray(0, SAMPLE_BYTES), bytes.subarray(middle, middle + SAMPLE_BYTES)].every((part) => {
    let control = 0;
    for (const b of part) if (isControl(b)) control++;
    return control * 20 > part.length;
  });
}

/** A file's input tokens by its bytes: a quarter for text, a sixteenth for a binary document. The
 *  declared type is the caller's word, so it only ever makes a file text, never a document. */
function fileTokens(bytes: Uint8Array, mediaType: string): number {
  return Math.ceil(bytes.byteLength / (!isTextLike(mediaType) && isBinary(bytes) ? 16 : 4));
}

/** The address or the data: URL a chat part names, under any of the names the dialect uses. */
function partAddress(part: Record<string, unknown>): string {
  const type = part.type as string;
  const inner = part[type];
  const holder = (inner && typeof inner === 'object' ? inner : part) as Record<string, unknown>;
  for (const v of [holder.url, holder.file_data, holder.file_url, holder.fileData, typeof inner === 'string' ? inner : undefined]) {
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

/** The tokens of a picture or file part, or null for a part whose characters are what it sends. */
function mediaPartTokens(part: Record<string, unknown>): number | null {
  if (part.type === 'image_url' || part.type === 'input_image') return PICTURE_TOKENS;
  if (part.type !== 'file' && part.type !== 'input_file' && part.type !== 'video_url') return null;
  const address = partAddress(part);
  const inline = /^data:([^;,]*)[^,]*,/.exec(address.slice(0, 300));
  if (!inline) return /^https?:/i.test(address) ? FILE_ADDRESS_TOKENS : null;
  if (part.type === 'video_url') return FILE_ADDRESS_TOKENS;
  return fileTokens(Buffer.from(address.slice(inline[0].length), 'base64'), inline[1]);
}

/** The input of a /v1/llm call: the messages, the tools, the tool choice and the response format. */
export function chatCallInputTokens(body: { messages?: unknown; tools?: unknown; tool_choice?: unknown; response_format?: unknown }): number {
  let media = 0;
  const messages = JSON.stringify(body.messages ?? [], (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || typeof (value as { type?: unknown }).type !== 'string') return value;
    const tokens = mediaPartTokens(value as Record<string, unknown>);
    if (tokens === null) return value;
    media += tokens;
    return null;
  });
  return tokensOfText(messages.length + shapeChars(body)) + media;
}

/** The characters of what a call sends beside its messages. */
function shapeChars(body: { tools?: unknown; tool_choice?: unknown; response_format?: unknown }): number {
  let chars = 0;
  for (const part of [body.tools, body.tool_choice, body.response_format]) {
    if (part !== undefined) chars += JSON.stringify(part).length;
  }
  return chars;
}

/**
 * The text a /v1/llm call sent, for settling an answer that broke off before its usage frame: the
 * messages' text, their tool calls, the tools and the response format, without the JSON around the
 * messages and without pictures and files, so it stays at or under what the provider billed.
 */
export function sentTextTokens(body: { messages?: unknown; tools?: unknown; tool_choice?: unknown; response_format?: unknown }): number {
  let chars = shapeChars(body);
  for (const m of (Array.isArray(body.messages) ? body.messages : []) as Array<{ content?: unknown; tool_calls?: unknown } | null>) {
    if (typeof m?.content === 'string') chars += m.content.length;
    else if (Array.isArray(m?.content)) {
      for (const part of m.content as Array<{ text?: unknown } | null>) if (typeof part?.text === 'string') chars += part.text.length;
    }
    if (m?.tool_calls !== undefined) chars += JSON.stringify(m.tool_calls).length;
  }
  return tokensOfText(chars);
}

/** The input of a text call: the prompt, the system prompt, the pictures and the files. */
export function textCallInputTokens(opts: { prompt: string; systemPrompt?: string; images?: string[]; files?: TextFile[] }): number {
  let tokens = tokensOfText(opts.prompt.length + (opts.systemPrompt?.length ?? 0));
  tokens += (opts.images ?? []).filter((u) => typeof u === 'string' && u.length > 0).length * PICTURE_TOKENS;
  for (const f of opts.files ?? []) {
    if (f.data instanceof URL) tokens += FILE_ADDRESS_TOKENS;
    else tokens += fileTokens(f.data, f.mediaType);
  }
  return tokens;
}
