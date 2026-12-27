/**
 * @file public/views/admin/owners-tab.read-only.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the question that makes an account read only says and asks: what stops, what the person
 *   may still do, and the reason the person reads (optional). The field keeps its own state, because the
 *   question is drawn once and not redrawn with the page.
 * @structure ReadOnlyQuestion({ name, onReason })
 * @usage let reason = ''; <${ReadOnlyQuestion} name=${row.name} onReason=${(v) => { reason = v; }} />
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { TextArea } from '/components/TextField.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Box } from '/components/Box.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);
const R = (key, params) => t('dashboard.roster.' + key, params);

/** The longest reason the node takes (MAX_REASON, services/operator/account-state.ts). */
const MAX_REASON = 300;

/** @param {{ name: string, onReason: (reason: string) => void }} props */
export function ReadOnlyQuestion({ name, onReason }) {
  const [reason, setReason] = useState('');
  return html`<${Stack}>
    <${Mark} tone="coral">${name}<//>
    ${R('askReadOnlyBody')}
    <${TextArea} rows=${3} maxLength=${MAX_REASON} label=${R('readOnlyReason')} hint=${R('readOnlyReasonHint')}
      value=${reason} onInput=${(v) => { setReason(v); onReason(v); }} />
    <${Box}><${Facts} flush rows=${[
    { k: R('readOnlyRowStops'), v: R('readOnlyRowStopsVal') },
    { k: R('readOnlyRowWaits'), v: R('readOnlyRowWaitsVal') },
    { k: R('readOnlyRowOpen'), v: R('readOnlyRowOpenVal') },
  ]} /><//>
  <//>`;
}
