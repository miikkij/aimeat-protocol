/**
 * @file src/services/docsign/internal/pdf-budget.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The work one PDF may cost when its signatures are read. POST /v1/docsign/validate takes
 *   a file from anyone and reads it on the event loop, and a PDF can make a small file name the same
 *   text many times (object-stream offsets, shared page lists, rewrites of one object). Every loop that
 *   grows with the document draws on this one object, so the total is bounded whichever structure
 *   repeats, and a document past it is refused as TOO_COMPLEX: no signature in it gets a verdict.
 * @structure PdfExtractError · DocumentBudget (spend, inflated, inflateRoom)
 * @usage const budget = new DocumentBudget(text.length); budget.spend(charactersRead);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial; PdfExtractError moved here from pdf-extract.ts unchanged (security
 *     review portion 51, F-222ea45a4a, F-37aa7625f5).
 */

/** The file cannot be read as a PDF with signatures; `code` is what the route answers. */
export class PdfExtractError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/** The most the compressed object and cross-reference streams of one file may inflate to, in total. */
export const INFLATE_MAX_BYTES = 32 * 1024 * 1024;
/**
 * Steps a document may cost beside two per byte of the file. A step is one character parsed; an object
 * looked at counts as several. A document written by a PDF program reads each of its objects a few
 * times, which is far below this.
 */
const BASE_STEPS = 64_000_000;
/** The most one deflated byte can become (the DEFLATE format's own bound). */
const DEFLATE_MAX_RATIO = 1032;

export class DocumentBudget {
  private left: number;
  private inflateLeft = INFLATE_MAX_BYTES;

  constructor(fileBytes: number) { this.left = BASE_STEPS + 2 * fileBytes; }

  /** Count `steps` of work; throws TOO_COMPLEX when the document has used its share. */
  spend(steps: number): void {
    this.left -= steps;
    if (this.left < 0) {
      throw new PdfExtractError('TOO_COMPLEX',
        'The PDF is too complex to check: its structure repeats the same objects so many times that the check stopped. None of its signatures was checked.');
    }
  }

  /** How many bytes the next stream may inflate to; 0 when the file has used them all. */
  get inflateRoom(): number { return this.inflateLeft; }

  /** Count a stream that inflated to `bytes`. */
  inflated(bytes: number): void { this.inflateLeft = Math.max(0, this.inflateLeft - bytes); }

  /** Count a stream of `bytes` that did not inflate: how far it got is unknown, so its most counts. */
  inflateFailed(bytes: number): void { this.inflated(bytes * DEFLATE_MAX_RATIO); }
}
