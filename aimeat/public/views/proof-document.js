/**
 * @file public/views/proof-document.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The privacy proof's document on a page (NextGen 2026-12 feature 2): the sections and
 *   sentences the node made (services/privacy-proof/words.ts), drawn as they are. Two pages show it:
 *   the public page a customer opens (views/attestation-open.js) and the preview in the Data wallet
 *   before a proof is made (views/profile/data-wallet/proof.js). Neither writes a sentence of the
 *   proof: the words are the node's, so both show the same ones.
 * @structure proofDocumentView(doc, { head? })
 * @usage html`<${Box}>${proofDocumentView(document)}<//>`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { h } from 'preact';
import htm from 'htm';
import { SubHeading } from '/components/SubHeading.js';
import { Mark } from '/components/Mark.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);

const STATE_TONE = { valid: 'fine', invalid: 'danger', unsigned: 'off' };

/**
 * The document's parts in order: the name and the period, then each section under its heading. The
 * signature section's state is drawn as a status before its sentences.
 * `head: false` leaves the name and period out, for a page that shows them in its own head.
 */
export function proofDocumentView(doc, { head = true } = {}) {
  if (!doc) return null;
  return html`<${Stack} gap="medium">
    ${head ? html`<div>${doc.head.map((line, i) => html`<p key=${i}><strong>${line}</strong></p>`)}</div>` : null}
    ${doc.sections.map((s) => html`<div key=${s.id}>
      <${SubHeading} level=${3}>${s.title}<//>
      ${s.state ? html`<p><${Mark} kind="status" tone=${STATE_TONE[s.state]}>${s.state_label}<//></p>` : null}
      ${s.lines.map((line, i) => html`<p key=${i}>${line}</p>`)}
    </div>`)}
  <//>`;
}
