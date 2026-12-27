/**
 * @file compliance-tab.approvals-export.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Approvals export" of the admin Compliance page: the approvals export
 *   of the whole server, for the person who runs it. One export gathers where a person approved or
 *   declined what an agent did, who, when and on what ground.
 *
 *   THE FORM. A time span (two days, both optional: empty exports everything the server holds) and
 *   a scope: the whole server, or one organism. The last day is inside the span; the server's `to`
 *   is exclusive, so the start of the next day is sent.
 *
 *   WHAT THE SERVER-WIDE FILE LEAVES EMPTY, AND WHY, is said on the page, in the facts under the
 *   form: the columns subject and reason are empty, because the person who runs the server reads who
 *   decided and when, not what the decision was about (services/approvals-export/internal/sources.ts).
 *
 *   The state, the download, the signed checksum and the exports made before are the parts the Data
 *   wallet and an organism's page use (views/profile/data-wallet/approvals-export.js). The export's
 *   notification leads here (#adm-cmp-approvals).
 * @structure ApprovalsExportSection (default)
 * @usage html`<${ApprovalsExportSection} num="14" onMessage=${(kind, text) => …} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export's pages).
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { num } from '/js/format.js';
import { useConfirm } from '/components/Modal.js';
import { Section } from '/components/Section.js';
import { Facts } from '/components/Facts.js';
import { Action, Loud } from '/components/Action.js';
import { Field, Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Note } from '/components/Note.js';
import { Row as Line, Space } from '/components/Layout.js';
import { useApprovalsExport, ApprovalsExportState, EarlierExports, ax } from '../profile/data-wallet/approvals-export.js';

const P = (key, vars) => t('admin.compliance.apx.' + key, vars);
const ID = 'adm-cmp-approvals';

/** The start of a day the person chose, in their own time zone, as the server reads it. */
const startOf = (ymd) => new Date(ymd + 'T00:00:00').toISOString();
/** The start of the day after the last day: the span's exclusive end. */
function endAfter(ymd) {
  const d = new Date(ymd + 'T00:00:00');
  d.setDate(d.getDate() + 1);
  return d.toISOString();
}

export default function ApprovalsExportSection({ num: number, onMessage }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [scope, setScope] = useState('');
  const [earlierOpen, setEarlierOpen] = useState(false);
  const apx = useApprovalsExport({
    base: '/v1/admin/compliance/approvals-export', confirm,
    toast: (m, isErr) => onMessage?.(isErr ? 'error' : 'success', m),
  });
  // The notification's address names this section: show it once, when it has drawn.
  const shown = useRef(false);
  const drawn = !!apx.plan;
  useEffect(() => {
    if (!drawn || shown.current || window.location.hash !== '#' + ID) return;
    shown.current = true;
    window.setTimeout(() => document.getElementById(ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }, [drawn]);

  const organisms = apx.plan?.organisms || [];
  const nameOf = (id) => organisms.find((o) => o.id === id)?.name || id;
  const wrongSpan = !!from && !!to && from > to;
  const make = () => apx.start({
    ...(from ? { from: startOf(from) } : {}), ...(to ? { to: endAfter(to) } : {}), ...(scope ? { organism_id: scope } : {}),
  });

  return html`
    <${Section} id=${ID} num=${number} title=${P('title')}>
      <${Note} kind="lead">${P('intro')}<//>
      ${!apx.plan ? html`<${Note} kind=${apx.failed ? 'quiet' : 'loading'}>${apx.failed ? P('loadFailed') : ''}<//>` : html`
        <${Fields} cols=${2}>
          <${Field} label=${P('span')} hint=${wrongSpan ? undefined : P('spanHint')} message=${wrongSpan ? P('spanWrong') : undefined} error=${wrongSpan} group>
            <${Line} wrap>
              <${TextField} type="date" ariaLabel=${P('from')} value=${from} onInput=${setFrom} />
              <${TextField} type="date" ariaLabel=${P('to')} value=${to} onInput=${setTo} />
            <//>
          <//>
          <${Select} label=${P('scope')} value=${scope} onChange=${setScope} placeholder=${P('scopeAll')}
            hint=${apx.plan.organisms_more ? P('scopeMore', { n: num(organisms.length) }) : P('scopeHint')}
            options=${organisms.map((o) => [o.id, o.name])} />
        <//>
        <${Facts} wide rows=${[
          { k: P('holdsK'), v: P('holdsV') },
          { k: P('formK'), v: P('formV') },
          { k: P('noContentK'), v: P('noContentV'), sub: P('emptyColumns') },
          { k: P('limitK'), v: P('limitV', { max: num(apx.limits.max_rows || 0), days: num(apx.limits.keep_days || 0) }) },
        ]} />
        <${Space} above="medium">
        <${FormActions}>
          <${Loud} control disabled=${apx.live || apx.busy || wrongSpan} onClick=${make}>${apx.busy ? ax('starting') : ax('start.node')}<//>
          <${Action} small soft onClick=${() => setEarlierOpen(!earlierOpen)}>${P('earlier', { n: num(apx.earlier.length) })}<//>
          ${apx.msg ? html`<${Note} kind="message" error=${!!apx.msg.error}>${apx.msg.text}<//>` : null}
        <//>
        <//>
        <${ApprovalsExportState} apx=${apx} />
        ${apx.job?.reach === 'node' && apx.job.organism_id && apx.job.state === 'ready' ? html`<${Note} kind="hint">${P('narrowed', { name: nameOf(apx.job.organism_id) })}<//>` : null}
        ${earlierOpen ? html`<${EarlierExports} apx=${apx} placeName=${nameOf} empty=${P('earlierNone')} />` : null}
        <${Note} kind="hint">${P('chat')}<//>`}
      <${ConfirmUI} />
    <//>`;
}
