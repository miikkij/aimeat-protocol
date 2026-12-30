/**
 * @file src/services/ai/llm-strip.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading a model's answer: the code fences around it, the fenced blocks in it, and the
 *   JSON it holds.
 *
 *   EVERY READER HERE TAKES TIME IN PROPORTION TO THE ANSWER. An answer is text the node did not
 *   write and whose length it does not choose, and the patterns these replace were quadratic on some
 *   texts: `\s*\n([\s\S]*?)``` ` tries every line of a run of empty lines as the start of the block,
 *   and `\{[\s\S]*\}` reads to the end again for every opening brace of a text that closes none. One
 *   such answer held the process for minutes. The results are the ones the patterns gave.
 * @structure
 *   - stripCodeblock(text) — the answer without its fences; one block, several, or an outer wrapper
 *   - fencedBlocks(text, isHead) — the fenced blocks whose opening line the caller accepts, in order
 *   - jsonObjectIn(text) · jsonIn(text) — from the first bracket to the last one, or null
 * @usage
 *   const parsed = JSON.parse(stripCodeblock(result.content));
 *   const text = jsonObjectIn(result.content);   // null: the answer holds no object
 * @version-history
 *   2026-12-30 — The whole-answer fence is read by its ends, in one pass (security review portion 98).
 *   v1.1.0 — 2026-12-22 — Linear readers; fencedBlocks, jsonObjectIn and jsonIn for the other places
 *     that read a model's answer (security review portion 31, F-7fbf1ab321).
 *   v1.0.0 — 2026-04-01 — Ported from public/views/profile/generator-detail.js
 */

const FENCE = '```';

/**
 * The fenced blocks of a text, in order: an opening fence whose rest of the line `isHead` accepts,
 * then everything to the next fence. A fence whose line is not accepted is passed over, and the
 * search goes on from the next one, which may be the one that closed it.
 */
export function* fencedBlocks(text: string, isHead: (head: string) => boolean): Generator<{ head: string; body: string }> {
  let lineEnd = -1;
  let at = text.indexOf(FENCE);
  while (at !== -1) {
    const headFrom = at + FENCE.length;
    // Kept between fences on one line, so a long line is searched once.
    if (lineEnd < headFrom) lineEnd = text.indexOf('\n', headFrom);
    if (lineEnd === -1) return;
    const tick = text.indexOf('`', headFrom);
    // The opening line holds no backtick of its own, which also bounds what is copied of it.
    const head = tick !== -1 && tick < lineEnd ? null : text.slice(headFrom, lineEnd);
    if (head === null || !isHead(head)) { at = text.indexOf(FENCE, at + 1); continue; }
    const close = text.indexOf(FENCE, lineEnd + 1);
    if (close === -1) return;
    yield { head, body: text.slice(lineEnd + 1, close) };
    at = text.indexOf(FENCE, close + FENCE.length);
  }
}

/** From the first `open` to the last `close` after it, or null. */
function span(text: string, open: string, close: string): { from: number; to: number } | null {
  const from = text.indexOf(open);
  const to = from === -1 ? -1 : text.lastIndexOf(close);
  return to > from ? { from, to: to + 1 } : null;
}

/** The JSON object an answer holds, with the prose around it left out: its first `{` to its last `}`. */
export function jsonObjectIn(text: string): string | null {
  const found = span(text, '{', '}');
  return found ? text.slice(found.from, found.to) : null;
}

/** The JSON object or array an answer holds, whichever starts first. */
export function jsonIn(text: string): string | null {
  const object = span(text, '{', '}');
  const array = span(text, '[', ']');
  const found = object && array ? (object.from < array.from ? object : array) : object ?? array;
  return found ? text.slice(found.from, found.to) : null;
}

/** The text inside one outer fence that holds others (```\n```yaml … ```\n```), or null. */
function insideOuterFence(trimmed: string): string | null {
  if (!trimmed.startsWith(FENCE) || !trimmed.endsWith('\n' + FENCE)) return null;
  const lineEnd = trimmed.indexOf('\n');
  const end = trimmed.length - FENCE.length - 1;
  if (lineEnd >= end || trimmed.slice(FENCE.length, lineEnd).trim()) return null;
  return trimmed.slice(lineEnd + 1, end).trim();
}

/**
 * Strip markdown code fences from an LLM response.
 * Handles: single block, multi-block (yaml+js for extensions), outer-wrapped blocks.
 */
export function stripCodeblock(text: string): string {
  if (!text) return text;
  const trimmed = text.trim();

  const fenceCount = (trimmed.match(/^```/gm) || []).length;

  if (fenceCount === 2) {
    // Try strict match (fence at start and end)
    const body = trimmed.indexOf('\n') + 1;
    if (body > 0 && trimmed.startsWith('```') && trimmed.endsWith('```') && trimmed.length - 3 >= body) return trimmed.slice(body, -3).trim();
    // Fallback: fence may be preceded by explanation text — extract content of the code block
    const looseMatch = trimmed.match(/```[^\n]*\n([\s\S]*?)```/);
    if (looseMatch) return looseMatch[1].trim();
  }

  if (fenceCount > 2) {
    // Check for outer wrapper: ```\n```yaml\n...\n```\n```
    const outer = insideOuterFence(trimmed);
    if (outer !== null) return outer;

    // Extension multi-block: ```yaml\n...\n``` + ```javascript\n...\n```
    const blocks = [...fencedBlocks(trimmed, (head) => /^\w*$/.test(head.trimEnd()))]
      .map((b) => ({ lang: b.head.trimEnd(), content: b.body.trim() }));

    if (blocks.length >= 2) {
      const yamlBlock = blocks.find(b => b.lang === 'yaml' || b.lang === 'yml');
      const jsBlocks = blocks.filter(b => b.lang === 'javascript' || b.lang === 'js' || b.lang === '');
      if (yamlBlock && jsBlocks.length > 0) {
        const hasActionMarkers = jsBlocks.some(b => /^\/\/\s*actions\//m.test(b.content));
        if (hasActionMarkers) {
          return yamlBlock.content + '\n' + jsBlocks.map(b => b.content).join('\n');
        }
      }
      return blocks.map(b => b.content).join('\n\n');
    }

    // Fallback for odd fence count: ```yaml\n...YAML...\n```\n...unfenced JS...\n```
    // Common LLM pattern: YAML wrapped in fences, JS unfenced, stray closing fence
    // Strip all ``` lines and return the content
    const stripped = trimmed.replace(/^```\w*\s*$/gm, '').trim();
    if (stripped !== trimmed) return stripped;

    return trimmed;
  }

  return trimmed;
}
