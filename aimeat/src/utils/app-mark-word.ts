/**
 * @file src/utils/app-mark-word.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The short visible word on a round mark of a served app's row (the "Use with your AI"
 *   mark, utils/app-ai-use-badge.ts, and the app-info mark, utils/app-info-badge.ts). A round icon
 *   with only a tooltip said nothing to a visitor who does not hover (usability review of the public
 *   pages, 2026-11-28), so a mark that is given a word becomes a pill: the icon, then the word.
 *
 *   The row places each mark after the room the marks before it declare (a CSS variable per mark,
 *   read by the cookie mark and the install button), so the pill's width is fixed here from the
 *   word, never left to the browser: the next mark's place is computed before the page lays out.
 *   The word is cut with an ellipsis if a face draws it wider than the estimate.
 * @structure MARK_ROUND_PX · markWidth(word) · markWordCss(id, word)
 * @usage const w = markWidth(spec.short); css += markWordCss('aimeat-app-info', spec.short);
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial.
 */

/** The round mark's size: 34px, as the AI label and the attribution bolt. */
export const MARK_ROUND_PX = 34;

/** Per character of the word at 12px semibold system-ui, rounded up so a wide face rarely cuts it. */
const CHAR_PX = 7.4;
/** The padding on both sides, the icon (16px) and the gap between icon and word. */
const FRAME_PX = 10 + 16 + 5 + 10;
/** No pill grows past this; a longer word is cut. */
const MAX_PX = 132;

/** The mark's width in px: round without a word, a pill sized to the word with one. */
export function markWidth(word: string | undefined): number {
  const n = word ? [...word].length : 0;
  if (!n) return MARK_ROUND_PX;
  return Math.min(MAX_PX, Math.ceil(FRAME_PX + n * CHAR_PX));
}

/**
 * The rules that turn the mark's round label into a pill with its word, appended after the mark's
 * own rules (every declaration `!important`, as theirs are). Empty without a word, so the round
 * mark is unchanged.
 */
export function markWordCss(id: string, word: string | undefined): string {
  if (!word) return '';
  const w = markWidth(word);
  return `#${id} label{width:${w}px!important;border-radius:17px!important;padding:0 10px!important;`
    + 'justify-content:flex-start!important;gap:5px!important;font-size:12px!important}'
    + `#${id} label svg{width:16px!important;height:16px!important}`
    + `#${id} label i{font-style:normal!important;font-weight:600!important;color:#fff!important;`
    + 'white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;min-width:0!important}';
}
