/**
 * @file public/views/profile/organisms/agent-policy-setting.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism's AI rules on its settings page: the AI autonomy level, the acts that
 *   always wait for a person, and the written rules every AI working in the organism gets
 *   (services/organism/agent-policy.ts). They hold in every workspace of the organism; a workspace may
 *   only tighten them and add rules. A creator or an admin changes them (PUT /v1/organisms/:id
 *   agent_policy); a member reads them. Reads what is set from GET /v1/organisms/:id
 *   `agent_policy_settings`, whose `ask_acts` names the list entries behind each box, so the page
 *   keeps no copy of the default list. Composed from library components only.
 * @structure AgentPolicySetting({ org, canEdit, showToast })
 * @usage html`<${AgentPolicySetting} org=${org} canEdit=${canEdit} showToast=${showToast} />`
 * @version-history
 *   v1.1.0 — 2026-12-03 — "Always ask first" boxes for structure changes, deleting, sending and paying:
 *     with every box off at L5 an AI acts without asking.
 *   v1.0.0 — 2026-12-03 — Initial (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback } from 'preact/hooks';
import { t } from '/js/i18n.js';
import * as orgService from '/js/services/organisms.js';
import { swallowed } from '/js/swallowed.js';
import { Select } from '/components/Select.js';
import { TextArea } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Fields, Field, FormActions } from '/components/Field.js';
import { Loud } from '/components/Action.js';
import { Hint } from '/components/Hint.js';

const html = htm.bind(h);
const LEVELS = ['L1', 'L2', 'L3', 'L4', 'L5'];
const rulesOf = (text) => String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);
const asksOf = (acts) => Object.fromEntries(Object.entries(acts || {}).map(([a, v]) => [a, !!v.on]));
const sameAsks = (a, b) => Object.keys(a).every((k) => a[k] === b[k]);

/** The always-ask list to store: the current one without the names of the boxes turned off, and with
 *  the act's own name for a box turned on. Entries no box stands for are kept as they are. */
function nextList(effective, acts, asks) {
  const off = new Set(Object.entries(acts).filter(([a]) => !asks[a]).flatMap(([, v]) => v.names));
  const list = effective.filter((n) => !off.has(n));
  for (const [a, v] of Object.entries(acts)) if (asks[a] && !v.names.some((n) => list.includes(n))) list.push(a);
  return list;
}

export function AgentPolicySetting({ org, canEdit, showToast }) {
  const [saved, setSaved] = useState(null);   // { level, rules, asks, acts, effective } as stored
  const [level, setLevel] = useState('');
  const [rules, setRules] = useState('');
  const [asks, setAsks] = useState({});
  const [floor, setFloor] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await orgService.getOrganism(org.id);
      const s = r?.data?.agent_policy_settings;
      if (!s) { setSaved(null); return; }
      const next = { level: s.level || '', rules: (s.rules || []).join('\n'), asks: asksOf(s.ask_acts), acts: s.ask_acts || {}, effective: s.always_ask_effective || [] };
      setSaved(next); setLevel(next.level); setRules(next.rules); setAsks(next.asks);
      setFloor(s.node_floor?.level || null);
    } catch (e) { swallowed('agent-policy-setting: load', e); setSaved(null); }
  }, [org.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  if (!saved) return null;
  const asksChanged = !sameAsks(asks, saved.asks);
  const dirty = level !== saved.level || rules !== saved.rules || asksChanged;
  const noneAsked = Object.values(asks).every((v) => !v);

  const save = async () => {
    setBusy(true);
    try {
      const policy = { level: level || null, rules: rulesOf(rules) };
      // "Not set" sets nothing: a stored list would otherwise keep the organism's rules on at L3.
      if (!level) policy.always_ask = null;
      else if (asksChanged) policy.always_ask = nextList(saved.effective, saved.acts, asks);
      const r = await orgService.updateOrganism(org.id, { agent_policy: policy });
      if (r?.success === false || r?.ok === false) throw new Error(r?.error?.message || t('organisms.agentPolicyFailed'));
      showToast?.(t('organisms.agentPolicySaved'));
      await load();
    } catch (e) { showToast?.(e?.message || t('organisms.agentPolicyFailed'), true); } finally { setBusy(false); }
  };

  const hint = floor ? t('organisms.agentPolicyFloor', { level: floor })
    : level === 'L5' && noneAsked ? t('organisms.agentPolicyAllAllowed')
    : t('organisms.agentPolicyDesc');

  return html`
    <${Fields}>
      <${Select} label=${t('organisms.autonomy')} value=${level} onChange=${setLevel} disabled=${!canEdit || busy}
        help="workspace.autonomy"
        options=${[['', t('organisms.autonomyNotSet')], ...LEVELS.map((l) => [l, `${l}: ${t(`organisms.autonomyLevels.${l}`) || ''}`])]} />
      ${level ? html`
        <${Field} label=${t('organisms.alwaysAsk')} help="workspace.always_ask" group>
          ${Object.keys(saved.acts).map((a) => html`
            <${Check} checked=${!!asks[a]} disabled=${!canEdit || busy}
              onChange=${(on) => setAsks({ ...asks, [a]: on })}>${t(`organisms.alwaysAskActs.${a}`)}<//>`)}
        <//>` : null}
      <${TextArea} label=${t('organisms.agentRules')} rows=${4} value=${rules} onInput=${setRules} disabled=${!canEdit || busy}
        help="workspace.agent_rules" placeholder=${t('organisms.agentRulesPlaceholder')} />
    <//>
    <${Hint}>${hint}<//>
    ${canEdit ? html`
      <${FormActions}>
        <${Loud} control onClick=${save} disabled=${busy || !dirty}>${t('organisms.save')}<//>
      <//>` : null}`;
}
