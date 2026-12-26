/**
 * @file src/services/app/internal/ai-capability-hints.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish check's hints about how an app uses the AI capabilities (System 2 plan,
 *   docs/internal/llmproviderintegrations/13, section 4). Each one is written for the AI that built
 *   the app, names what to change, and never stops a publish (decision D2): lintAppAiDisclosure
 *   (app-ai-posture.ts) adds them to `hints` for an app that requests ai:use.
 *
 *   What each hint catches is a thing that works on the builder's node and breaks later on someone
 *   else's: a capability used without checking whether it is on, a model named in a call that the
 *   app's own meta does not declare, and vectors written into one memory value, which holds 1024 kB.
 *   A declared model the catalogue does not know is app-ai-model-hints.ts: this file is in the
 *   posture's import graph, which must not reach the catalogue store (an import cycle through
 *   storage/types/apps.ts). Pure: it imports nothing.
 * @structure callHasKey(html, open, key) · lintAppAiCapabilityUse(html, { models })
 * @version-history
 *   2026-12-16 — The files and model keys inside a call's options are found in linear time
 *     (callHasKey); `\{[^}]*\bfiles\s*:` was quadratic on a page of calls that close no brace
 *     (secaudit 2026-12, F-e6c15b219f). Same answers.
 *   v1.0.0 — 2026-09-28 — Initial (V5 of the System 2 plan).
 */

/** A capability call that fails on a node where the capability is off. */
const CAPABILITY_CALL = /\bai\s*\.\s*(image|speak|transcribe|embed)\s*\(/;
/** A completion call that sends files, which fails where the files capability is off: its options object opens here. */
const COMPLETE_OPEN = /\bai\s*\.\s*complete(?:Json)?\s*\(\s*\{/g;
const FILES_KEY = /\bfiles\s*:/g;
/** The two ways to ask first. */
const CHECK_CALL = /\bai\s*\.\s*(capabilities|isAvailable)\s*\(/;
/** A call that names its model: its options object opens here. */
const MODEL_CALL_OPEN = /\bai\s*\.\s*(complete|completeJson|stream|image|speak|transcribe|embed)\s*\(\s*\{/g;
const MODEL_KEY = /\bmodel\s*:/g;
const EMBED_CALL = /\bai\s*\.\s*embed\s*\(/;
const MEMORY_WRITE = /\bdata\s*\.\s*set\s*\(/;

/**
 * Whether a call that `open` finds has `key` before the first `}` after its `{`: the answer of
 * `<open>[^}]*<key>`, read in linear time. That pattern ran `[^}]*` from every call to the next `}`,
 * so a page of calls that close no brace cost the square of its size: 1 MB of `ai.complete({` took
 * 19 s on the event loop at publish (secaudit 2026-12, F-e6c15b219f). Here the next `}` and the next
 * key are each found once and reused by every call before them.
 */
function callHasKey(html: string, open: RegExp, key: RegExp): boolean {
  let close = -2; // -2: not looked up yet; -1: no `}` after this point
  let found = -2; // the same for the key
  open.lastIndex = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const from = m.index + m[0].length;
    if (close !== -1 && close < from) close = html.indexOf('}', from);
    if (found !== -1 && found < from) {
      key.lastIndex = from;
      found = key.exec(html)?.index ?? -1;
    }
    if (found === -1) return false;
    if (close === -1 || found < close) return true;
    // An empty match cannot happen (the pattern ends in `{`), so exec moves on.
  }
  return false;
}

/** `models` is the app's declared list (AppAiPosture.models); only that is read, so this file does
 *  not import app-ai-posture.ts, which imports it. */
export function lintAppAiCapabilityUse(html: string, posture: { models?: string[] }): string[] {
  const hints: string[] = [];
  if ((CAPABILITY_CALL.test(html) || callHasKey(html, COMPLETE_OPEN, FILES_KEY)) && !CHECK_CALL.test(html)) {
    hints.push(
      'Check the capability first with AIMEAT.ai.capabilities() and show the person a message when it is off: '
      + '`const caps = await AIMEAT.ai.capabilities(); if (!caps.capabilities.image.on) show(caps.capabilities.image.fix);`. '
      + 'Without it the button fails on a node or an account where that capability is not set up.',
    );
  }
  if (callHasKey(html, MODEL_CALL_OPEN, MODEL_KEY) && !posture.models?.length) {
    hints.push(
      'This app names a model in a call, and its aimeat-ai meta declares no models. Declare the models it needs: '
      + '`<meta name="aimeat-ai" content="generates=text; discloses=yes; models=<type>:<model id>">`, or ask for the '
      + 'capability without a model and let the owner\'s providers choose.',
    );
  }
  if (EMBED_CALL.test(html) && MEMORY_WRITE.test(html)) {
    hints.push(
      'This app makes embeddings and writes memory. A vector is 6 to 12 kB, and one memory value holds 1024 kB, so keep '
      + 'a collection of vectors small or split it across records. See the aimeat-ai-capabilities skill, section Embeddings.',
    );
  }
  return hints;
}
