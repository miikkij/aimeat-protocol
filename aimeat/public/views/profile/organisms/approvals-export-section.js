/**
 * @file approvals-export-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Approvals and decision log" on an organism's page, for its owner or an
 *   admin: how long the decision log is kept (the log's row limit, and that a row goes to the
 *   archive before it is removed from the log, for how many months), and the export of this
 *   organism's approvals and decision log to a file, with its state, its download, the signed
 *   checksum and the exports made before (views/profile/data-wallet/approvals-export.js).
 *
 *   The numbers are the server's own settings, read with the export's state
 *   (GET /v1/organisms/:id/approvals-export, `decision_log`), never written into the words.
 *   A plain member does not get this section: the server refuses the read, and a member's own
 *   approvals are on their Data wallet page.
 *
 *   The export's notification leads here (?tab=organisms&org=<id>&section=org-approvals-export):
 *   the section scrolls into view once when the address names it. The profile keeps `section` in
 *   the address and drops a plain fragment.
 * @structure OrgApprovalsExport
 * @usage html`<${OrgApprovalsExport} org=${org} confirm=${confirm} showToast=${showToast} id="org-approvals-export" num="05" />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export's pages).
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { num } from '/js/format.js';
import { Section } from '/components/Section.js';
import { Facts } from '/components/Facts.js';
import { Action, Loud } from '/components/Action.js';
import { FormActions } from '/components/Field.js';
import { Note } from '/components/Note.js';
import { Space } from '/components/Layout.js';
import { useApprovalsExport, ApprovalsExportState, EarlierExports, ax } from '../data-wallet/approvals-export.js';

const O = (key, vars) => t('organisms.apx.' + key, vars);

/** How the decision log is kept, from the server's two settings: a row limit (0 keeps all) and the archive's months (0 keeps all). */
function keepWords(log) {
  if (!log) return '';
  if (!log.cap) return O('keepAll');
  return log.archive_months ? O('keep', { cap: num(log.cap), months: num(log.archive_months) }) : O('keepNoEnd', { cap: num(log.cap) });
}

export function OrgApprovalsExport({ org, confirm, showToast, id = 'org-approvals-export', num: number }) {
  const [earlierOpen, setEarlierOpen] = useState(false);
  const apx = useApprovalsExport({
    base: '/v1/organisms/' + encodeURIComponent(org.id) + '/approvals-export',
    confirm, toast: (m, isErr) => showToast?.(m, isErr ? 'error' : 'success'),
  });
  // The notification's address names this section: show it once, when it has drawn.
  const shown = useRef(false);
  const drawn = !!apx.plan;
  useEffect(() => {
    if (!drawn || shown.current || new URLSearchParams(window.location.search).get('section') !== id) return;
    shown.current = true;
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }, [drawn, id]);

  const log = apx.plan?.decision_log;
  return html`
    <${Section} id=${id} num=${number} title=${O('title')}>
      ${!apx.plan ? html`<${Note} kind=${apx.failed ? 'quiet' : 'loading'}>${apx.failed ? O('loadFailed') : ''}<//>` : html`
        <${Facts} wide rows=${[
          { k: O('keepK'), v: keepWords(log), sub: O('keepNow', { rows: num(log?.rows || 0) }) },
          { k: O('exportK'), v: O('exportV'), sub: O('exportWho') },
        ]} />
        <${Space} above="medium">
        <${FormActions}>
          <${Loud} control disabled=${apx.live || apx.busy} onClick=${() => apx.start()}>${apx.busy ? ax('starting') : ax('start.organism')}<//>
          ${apx.earlier.length ? html`<${Action} small soft onClick=${() => setEarlierOpen(!earlierOpen)}>${ax('earlier', { n: apx.earlier.length })}<//>` : null}
          ${apx.msg ? html`<${Note} kind="message" error=${!!apx.msg.error}>${apx.msg.text}<//>` : null}
        <//>
        <//>
        <${ApprovalsExportState} apx=${apx} />
        ${earlierOpen ? html`<${EarlierExports} apx=${apx} />` : null}
        <${Note} kind="hint">${O('chat')}<//>`}
    <//>`;
}
