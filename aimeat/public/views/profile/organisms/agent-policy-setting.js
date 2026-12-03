/**
 * @file public/views/profile/organisms/agent-policy-setting.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism's AI rules on its settings page: the AI autonomy level and the written
 *   rules every AI working in the organism gets (services/organism/agent-policy.ts). The level holds in
 *   every workspace of the organism; a workspace may only tighten it and add rules. A creator or an
 *   admin changes it (PUT /v1/organisms/:id agent_policy); a member reads it. Reads what is set from
 *   GET /v1/organisms/:id `agent_policy_settings`. Composed from library components only.
 * @structure AgentPolicySetting({ org, canEdit, showToast })
 * @usage html`<${AgentPolicySetting} org=${org} canEdit=${canEdit} showToast=${showToast} />`
 * @version-history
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
import { Fields, FormActions } from '/components/Field.js';
import { Loud } from '/components/Action.js';
import { Hint } from '/components/Hint.js';

const html = htm.bind(h);
const LEVELS = ['L1', 'L2', 'L3', 'L4', 'L5'];
const rulesOf = (text) => String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);

export function AgentPolicySetting({ org, canEdit, showToast }) {
  const [saved, setSaved] = useState(null);   // { level, rules } as stored
  const [level, setLevel] = useState('');
  const [rules, setRules] = useState('');
  const [floor, setFloor] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await orgService.getOrganism(org.id);
      const s = r?.data?.agent_policy_settings;
      if (!s) { setSaved(null); return; }
      const next = { level: s.level || '', rules: (s.rules || []).join('\n') };
      setSaved(next); setLevel(next.level); setRules(next.rules);
      setFloor(s.node_floor?.level || null);
    } catch (e) { swallowed('agent-policy-setting: load', e); setSaved(null); }
  }, [org.id]);
  useEffect(() => { load(); }, [load]);

  if (!saved) return null;
  const dirty = level !== saved.level || rules !== saved.rules;

  const save = async () => {
    setBusy(true);
    try {
      const r = await orgService.updateOrganism(org.id, { agent_policy: { level: level || null, rules: rulesOf(rules) } });
      if (r?.success === false || r?.ok === false) throw new Error(r?.error?.message || t('organisms.agentPolicyFailed'));
      showToast?.(t('organisms.agentPolicySaved'));
      await load();
    } catch (e) { showToast?.(e?.message || t('organisms.agentPolicyFailed'), true); } finally { setBusy(false); }
  };

  return html`
    <${Fields}>
      <${Select} label=${t('organisms.autonomy')} value=${level} onChange=${setLevel} disabled=${!canEdit || busy}
        help="workspace.autonomy"
        options=${[['', t('organisms.autonomyNotSet')], ...LEVELS.map((l) => [l, `${l}: ${t(`organisms.autonomyLevels.${l}`) || ''}`])]} />
      <${TextArea} label=${t('organisms.agentRules')} rows=${4} value=${rules} onInput=${setRules} disabled=${!canEdit || busy}
        help="workspace.agent_rules" placeholder=${t('organisms.agentRulesPlaceholder')} />
    <//>
    <${Hint}>${floor ? t('organisms.agentPolicyFloor', { level: floor }) : t('organisms.agentPolicyDesc')}<//>
    ${canEdit ? html`
      <${FormActions}>
        <${Loud} control onClick=${save} disabled=${busy || !dirty}>${t('organisms.save')}<//>
      <//>` : null}`;
}
