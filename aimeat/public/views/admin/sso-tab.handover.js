/**
 * @file public/views/admin/sso-tab.handover.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "When an account is closed" of the admin page Organisation sign-in
 *   (canvas board A3, feature 18 of NextGen 2026-12). An identity provider closes an account with a
 *   SCIM message, and that already works; this section says whether the person's handover is
 *   unfinished: how many topics they handed over to a team and how many still wait for their own
 *   decision. It reads GET /v1/admin/handover, which sends counts and the titles of what was handed
 *   over, never a draft or a waiting topic's title. Nothing here stops or delays a closing.
 *
 *   Live data by the admin shell's live updates (`memory`, `organisms`, `owners`), never on a timer.
 * @structure WhenClosed({ num })
 * @usage <${WhenClosed} num="04" />
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { adminHandover, handoverLine } from '/js/services/handover.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Cell } from '/components/List.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);
const x = (key, vars) => t(`handover.admin.${key}`, vars);

/** @param {{ num?: string }} props */
export function WhenClosed({ num }) {
  const [people, setPeople] = useState(/** @type {any[] | null} */ (null));

  const load = useCallback(() => adminHandover()
    .then((r) => setPeople(r?.people ?? []))
    .catch((err) => { swallowed('sso handover: load', err); setPeople([]); }), []);
  useEffect(() => { load(); return onLiveUpdate(['memory', 'organisms', 'owners'], load); }, [load]);

  return html`
    <${Section} id="adm-sso-handover" num=${num} title=${x('ssoTitle')} count=${people?.length || undefined}>
      <${Note} kind="lead">${x('ssoLead')}<//>
      <${List} cols="name-state" empty=${x('ssoEmpty')} loading=${people === null}
        rows=${people ?? []}
        render=${(p) => html`
          <${Row} key=${p.ghii} faded=${p.account === 'closed' && p.waiting === 0}>
            <${Name} meta=${handoverLine(p, { open: true })} tag=${p.name && p.name !== p.owner ? p.owner : undefined}>${p.name || p.owner}<//>
            <${Cell}>${p.waiting > 0
              ? html`<${Mark} kind="status" tone="attention">${t('handover.counts.unfinished')}<//>`
              : html`<${Mark} kind="status" tone="fine">${t('handover.counts.done')}<//>`}<//>
          <//>`} />
    <//>`;
}
