/**
 * @file src/services/ai/sse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reader of a provider's event stream: the chat proxy (routes/llm-proxy.ts) and
 *   the spoken reply (services/ai/voice.ts) both read the `data:` lines of an OpenAI-shaped stream
 *   out of it. Each had a reader of its own, and the two disagreed: the proxy split on an empty line
 *   between LF line ends, so a provider that ends its lines with CRLF, or closes the connection right
 *   after its usage frame, was recorded with no usage and no text.
 *
 *   A line may end with LF or CRLF, and the last line counts without a line end. Two ceilings hold
 *   while the stream arrives: one line, and all of it together. A chunk is searched for a line end
 *   once, and the parts of an unfinished line are joined only when it ends, so the work grows with
 *   the bytes and not with the square of one long line.
 * @structure SseLineReader (push, end) · SseTooLargeError · SSE_TOTAL_MAX_BYTES · SSE_LINE_MAX_CHARS
 * @usage
 *   const lines = new SseLineReader();
 *   for (const data of lines.push(bytes)) use(JSON.parse(data));
 *   const last = lines.end();
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial: the proxy's stream had no ceiling and its reader missed CRLF frames
 *     and a last frame without an empty line (security review portion 31, F-a5fa0eb00a, C6).
 */

/** The most of one stream the node reads, the ceiling a whole answer has (services/ai/fetch.ts). */
export const SSE_TOTAL_MAX_BYTES = 64 * 1024 * 1024;

/** The longest one line may be. A picture a model answers with comes in one line, so it is wide. */
export const SSE_LINE_MAX_CHARS = 32 * 1024 * 1024;

/** A stream, or one line of it, passed its ceiling. */
export class SseTooLargeError extends Error {
  readonly code = 'RESPONSE_TOO_LARGE';
  constructor(readonly what: 'line' | 'stream', limit: number) {
    super(what === 'line'
      ? `One frame of the provider's stream passed ${limit} characters, which is more than this node reads.`
      : `The provider's stream passed ${limit} bytes, which is more than this node reads.`);
    this.name = 'SseTooLargeError';
  }
}

/** Reads the payloads of the `data:` lines out of a stream's bytes, `[DONE]` included. */
export class SseLineReader {
  private readonly decoder = new TextDecoder();
  /** The parts of the line that has not ended yet, joined when it does. */
  private parts: string[] = [];
  private partChars = 0;
  private bytes = 0;

  constructor(private readonly limits: { lineChars?: number; totalBytes?: number } = {}) {}

  /** The payloads of the lines that ended in this chunk, in order. */
  push(chunk: Uint8Array): string[] {
    this.bytes += chunk.byteLength;
    const total = this.limits.totalBytes ?? SSE_TOTAL_MAX_BYTES;
    if (this.bytes > total) throw new SseTooLargeError('stream', total);
    const text = this.decoder.decode(chunk, { stream: true });
    const out: string[] = [];
    let from = 0;
    let at: number;
    while ((at = text.indexOf('\n', from)) !== -1) {
      this.keep(text.slice(from, at));
      const data = this.take();
      if (data) out.push(data);
      from = at + 1;
    }
    if (from < text.length) this.keep(text.slice(from));
    return out;
  }

  /** The payload of a last line that came without a line end, or undefined when there is none. */
  end(): string | undefined {
    const rest = this.decoder.decode();
    if (rest) this.keep(rest);
    return this.take();
  }

  private keep(part: string): void {
    this.partChars += part.length;
    const limit = this.limits.lineChars ?? SSE_LINE_MAX_CHARS;
    if (this.partChars > limit) throw new SseTooLargeError('line', limit);
    this.parts.push(part);
  }

  /** The finished line's payload: undefined for a comment, another field and an empty line. */
  private take(): string | undefined {
    const line = this.parts.length === 1 ? this.parts[0] : this.parts.join('');
    this.parts = [];
    this.partChars = 0;
    // trim() takes the CR of a CRLF line end with it.
    const trimmed = line.trim();
    return trimmed.startsWith('data:') ? trimmed.slice(5).trim() || undefined : undefined;
  }
}
