/**
 * @file public/views/admin/owners-tab.contracts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The choice in the question that deactivates an account: stop what its buyers have already
 *   paid for too. Off by default, with one sentence that says what it does (Jouni, 2026-12-22). The box
 *   keeps its own state, because the question is drawn once and not redrawn with the page.
 * @structure StopContractsChoice({ onChange })
 * @usage let stop = false; <${StopContractsChoice} onChange=${(on) => { stop = on; }} />
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { Check } from '/components/Check.js';

const html = htm.bind(h);

/** @param {{ onChange: (on: boolean) => void }} props */
export function StopContractsChoice({ onChange }) {
  const [on, setOn] = useState(false);
  return html`<${Check} checked=${on} hint=${t('dashboard.roster.stopContractsHint')}
    onChange=${(next) => { setOn(next); onChange(next); }}>${t('dashboard.roster.stopContracts')}<//>`;
}
