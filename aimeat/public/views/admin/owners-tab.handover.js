/**
 * @file public/views/admin/owners-tab.handover.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The line the Owners page shows before an operator deactivates an account (canvas
 *   board A7, feature 18 of NextGen 2026-12): whether that person's handover is unfinished. It reads
 *   GET /v1/admin/handover?owner=<name> when the question opens. It informs; the deactivation goes
 *   on whatever it says, and what the person did not hand over stays in their own memory.
 * @structure HandoverBeforeClose({ owner })
 * @usage <${HandoverBeforeClose} owner=${row.name} />
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { adminHandover, handoverCounts } from '/js/services/handover.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);
const x = (key, vars) => t(`handover.admin.${key}`, vars);

/** @param {{ owner: string }} props */
export function HandoverBeforeClose({ owner }) {
  const [person, setPerson] = useState(/** @type {any} */ (undefined));
  useEffect(() => {
    let live = true;
    adminHandover(owner)
      .then((r) => { if (live) setPerson(r?.people?.[0] ?? null); })
      .catch((err) => { swallowed('owners handover: load', err); if (live) setPerson(null); });
    return () => { live = false; };
  }, [owner]);

  if (person === undefined) return null;
  if (person && person.waiting > 0) return html`<${Note} kind="state" tone="attention">${x('ownersUnfinished', handoverCounts(person))}<//>`;
  if (person && person.handed_over > 0) return html`<${Note} kind="state" tone="fine">${x('ownersDone', handoverCounts(person))}<//>`;
  return html`<${Note} kind="hint">${x('ownersNone')}<//>`;
}
