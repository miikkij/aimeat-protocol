/**
 * @file public/views/profile/agents/scopes-modal.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Scope-management modal for an agent: template presets + advanced per-domain
 *   permission checkboxes, read-only view for non-owners. Extracted from ../agents-tab.js
 *   to satisfy max-file-lines.
 * @version-history
 *   v1.19.0 — 2026-12-05 — An agent the person's organisation manages (`managed_by`): the dialog lists
 *     only the permissions the organisation gives and says who decides the rest; the ready-made choices
 *     are left out, because each of them asks for more than the organisation gives.
 *   v1.18.0 — 2026-11-27 — An operator service's agent: each word its entry gave is marked as the
 *     operator's setting's; a required entry's words are locked (presets and an area's "All" keep them),
 *     while on an entry that is not required the person may take them away, as the server allows. A
 *     refused save keeps the dialog open and says the server's reason in the reader's language.
 *   v1.17.0 — 2026-11-26 — An operator service's agent: a note says its permissions came from the operator's
 *     setting (and that a required one keeps them), and that its private read is the operator's, with a reason.
 *   v1.16.0 — 2026-10-16 — A find field above the permission list: every typed word must appear in a
 *     row's sentence, its scope string or its area's name; areas with no matching row drop out, the
 *     count beside the field says how many rows show, and typing opens the folded editor.
 *   v1.15.1 — 2026-09-28 — No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so names with a quote or an ampersand showed as &quot; / &amp;.
 *   v1.15.0 — 2026-09-26 — Every part is a component that takes data (page group G1a): the dialog's
 *     width is its md size (the page's 620px override goes), the address is Code with the envelope as
 *     the Icon link to the inbox thread, the presets are Tabs, "Advanced" a fold Tab, each area a
 *     part under the heavy rule (Split heavy) with its row label and the "All" Filter that ticks the area, its permissions the
 *     List's pick rows (the one always on cannot be unticked: pickOff), the notes Note.
 *   v1.14.0 — 2026-09-26 — A permission beside its check box is the Check line (css/components/check-line.css), a unification: Jouni's decision "Check line".
 *   v1.13.0 — 2026-09-26 — The scope dialog's permission groups stand under the section rule (.poster-row--thing) instead of their own 3px ink border (a unification: the look most tabs use).
 *   v1.12.0 — 2026-09-26 — A scope group's all switch is the Tab's filter tone (.poster-tab--filter, is-on while every permission of the group is ticked); .domain-toggle's rules go (a unification: Jouni's decision Tabs and filters).
 *   v1.11.0 — 2026-09-26 — The agent's GAII and a permission's technical name are the inline code (.code-inline); their own typewriter looks go (a unification: the look most tabs use).
 *   v1.10.0 — 2026-09-26 — A permission's always-on and not-in-full-access marks are the Tag (.poster-chip, coral for the one to act on); their own rules go (a unification: Jouni's decision Tag).
 *   v1.9.0 — 2026-09-26 — A control that opens a panel below it is the Tab's fold tone (.poster-tab--fold, is-on while open), and the parameters section that is one row until opened is the FoldSection; their own toggles, carets and arrows go (a unification: Jouni's decision Tabs and filters, and the look most tabs use).
 *   v1.8.0 — 2026-09-26 — The classic AI settings' why-lines are the lead and the Hint, and the scope dialog's reconnect note is the Hint under the section rule; their own looks go (a unification: the look most tabs use).
 *   v1.7.0 — 2026-09-25 — The last labels over a field or a group wear .poster-label: the classic AI settings, the presence dialog, the scope groups, the ecosystem's trigger and sample, the scheduler's edit form, P&L's fields, the task runner's name; a place keeps its layout (Jouni's decision "Row label", a unification).
 *   v1.6.0 — 2026-09-25 — The model's page link (↗) and the agent's mail link are the small icon button (.poster-icon--small); their look goes, the mail icon keeps its drawing size (Jouni's decision "Icon button", a unification).
 *   v1.4.0 — 2026-09-25 — Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   v1.0.1 — 2026-09-13 — The large dialog size; Cancel and Save sit in the footer, where they stay in
 *     view while the advanced list scrolls.
 *   v1.0.0 — 2026-07-13 — Extracted from views/profile/agents-tab.js (max-file-lines)
 *   v1.1.0 — 2026-08-08 — The editor stopped treating `*` as "every box". It expanded the wildcard
 *     into all of them, so memory:write-reserved — which the server grants on the exact string
 *     only — showed as already granted on a full-access agent, and then collapsed a fully-ticked
 *     editor back to ['*'] on save, dropping it again. Ticking it therefore could never take
 *     effect, which is exactly what production showed: the grant looked on, the write was refused.
 *   v1.2.0 — 2026-08-08 — Each row says what it does ("Write and send invoices, and book accounting
 *     entries in your name") instead of sharing one word with every other domain's row; a scope the
 *     editor has no row for is listed under "other permissions" so it can be seen and removed
 *     rather than silently kept; and the dialog states that a change takes effect on the agent's
 *     next connection, which is what the session-scope snapshot actually does.
 *   v1.3.0 — 2026-08-29 — The poster face (profile.css "Scope Management UI"): the envelope is an
 *     inline SVG, the always-on mark and the "all" toggle are words in a mono chip, no emoji.
 *   v1.4.0 — 2026-09-25 — Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.5.0 — 2026-09-25 — A grey help note is the Hint (poster-hint, components/Hint.js), as every other Settings hint (UI consolidation phase 5, a unification).
 */
import { h } from 'preact';
import { useState, useRef, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { inboxLinkHref } from '/components/InboxLink.js';
import { Modal } from '/components/Modal.js';
import {
  SCOPE_DOMAINS, SCOPE_TEMPLATES, NOT_IN_WILDCARD,
  wildcardScopes, bulkScopes, expandScopes, collapseScopes, detectTemplate, unknownScopes,
  templateLabel, domainLabel, permLabel,
} from '/js/scope-config.js';
import { Note } from '/components/Note.js';
import { Action, Icon, Loud } from '/components/Action.js';
import { Code, Label, Mark, Marks } from '/components/Mark.js';
import { Tabs, Tab } from '/components/Tabs.js';
import { List, Row as ListRow, Name, Cell, Filter } from '/components/List.js';
import { Row, Space, Split } from '/components/Layout.js';
import { TextField } from '/components/TextField.js';

// The envelope beside the agent's address: the door to its inbox thread.
const MAIL_ICON = html`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="18" height="14"/><path d="M3 7l9 6 9-6"/></svg>`;

export default function ScopesModal({ agent, session, onSave, onCancel }) {
  const scopes = agent.default_scopes ?? ['*'];
  // Scopes with no row of their own. Rendered anyway, at the bottom: one the owner cannot see is
  // one they cannot revoke.
  const unknown = unknownScopes(scopes);
  // An agent the person's organisation manages (`managed_by`): only the permissions the organisation
  // gives are listed, and the server refuses any other (403 ORGANISATION_MANAGED).
  const managed = agent.managed_by || null;
  const most = managed ? new Set(managed.scopes_at_most || []) : null;

  // An agent the operator set up: the words its entry gave are marked as the operator's setting's. A
  // required entry keeps them (the server refuses a list that drops one, services/operator-services/
  // required.ts requiredScopeRefusal), so they are locked here; on an entry that is not required the
  // person may take them away, as the server allows. The person's own words stay theirs either way.
  const by = agent.set_by_operator || null;
  const given = by ? operatorGiven(by, agent) : new Set();
  const locked = by?.required ? given : new Set();

  const [checked, setChecked] = useState(() => withLocked(expandScopes(scopes), locked));
  const [advanced, setAdvanced] = useState(() => !!managed || detectTemplate(scopes) === 'custom');
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  // The sentence of a refused save, in the reader's language, shown in the dialog itself.
  const [refusal, setRefusal] = useState('');
  const refusalRef = useRef(null);
  // The sentence stands under the list, so the dialog scrolls to it when it appears.
  useEffect(() => { if (refusal) refusalRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [refusal]);
  // Read from what would be SAVED, not from the expanded checkbox set — otherwise a fully-ticked
  // editor never matches a template and "Full access" stays unlit while being exactly what it is.
  const currentTemplate = detectTemplate(collapseScopes(checked, scopes));

  function applyTemplate(name) {
    // Templates replace the editable rows; a scope with no row is not something a preset can
    // decide about, so it is carried through rather than silently dropped.
    const carried = [...checked].filter(s => unknown.includes(s));
    const next = name === 'full' ? wildcardScopes() : new Set(SCOPE_TEMPLATES[name] || []);
    carried.forEach(s => next.add(s));
    setChecked(withLocked(next, locked));
  }

  function toggleScope(scope) {
    if (locked.has(scope)) return;
    setChecked(prev => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });
  }

  function toggleDomain(domain) {
    const domDef = SCOPE_DOMAINS.find(d => d.key === domain);
    if (!domDef) return;
    const domScopes = bulkScopes(domDef);
    const allChecked = domScopes.every(s => checked.has(s));
    setChecked(prev => {
      const next = new Set(prev);
      domScopes.forEach(s => allChecked ? next.delete(s) : next.add(s));
      return withLocked(next, locked);
    });
  }

  async function handleSave() {
    setSaving(true);
    setRefusal('');
    // onSave answers { ok: false, message } when the server refused; the dialog stays open and says why.
    const out = await onSave(agent.name, collapseScopes(checked, scopes));
    if (out && out.ok === false) setRefusal(out.message || t('profile.agents.scopeUi.saveError'));
    setSaving(false);
  }

  const isReadOnly = !(session.roles?.includes('owner') || session.roles?.includes('operator'));

  // The find field: every typed word must appear in the row's sentence, its scope string or its
  // area's name, so "muisti" lists the whole Memory area and "memory:write" one row.
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (...texts) => {
    const hay = texts.join(' ').toLowerCase();
    return words.every(w => hay.includes(w));
  };
  const shownDomains = SCOPE_DOMAINS.map(d => ({
    d,
    perms: d.permissions.filter(p => (!most || most.has(`${d.key}:${p}`)) && matches(domainLabel(d.key), permLabel(p, d.key), `${d.key}:${p}`)),
  })).filter(x => x.perms.length > 0);
  const shownUnknown = unknown.filter(s => matches(t('profile.agents.scopeUi.domainOther'), s));
  const totalRows = most ? most.size : SCOPE_DOMAINS.reduce((n, d) => n + d.permissions.length, 0) + unknown.length;
  const shownRows = shownDomains.reduce((n, x) => n + x.perms.length, 0) + shownUnknown.length;
  // The count stays beside the field from the start: TextField wraps the input in the search line
  // only when a note is given, so a note that appeared on the first key would remount the input
  // and drop the focus after one letter.
  // Typing opens the folded editor and leaves it open, so a row ticked while filtered is still in
  // view once the field is emptied.
  function find(value) {
    setQuery(value);
    if (value.trim()) setAdvanced(true);
  }

  return html`
    <${Modal} open=${true} onClose=${onCancel} size="md" title=${`${t('profile.agents.scopeUi.scopeProfile')}: ${agent.display_name || agent.name}`}
      footer=${isReadOnly ? html`
        <${Action} onClick=${onCancel}>${t('profile.agents.scopeUi.cancel')}<//>` : html`
        <${Action} onClick=${onCancel}>${t('profile.agents.scopeUi.cancel')}<//>
        <${Loud} control onClick=${handleSave} disabled=${saving}>
          ${saving ? t('profile.agents.scopeUi.saving') : t('profile.agents.scopeUi.save')}
        <//>`}>
        <${Row} gap="medium" below="large">
          <${Code}>${agent.gaii || ''}<//>
          ${agent.gaii ? html`<${Icon} small href=${inboxLinkHref(agent.gaii)} label=${t('inbox.messageThis')}>${MAIL_ICON}<//>` : null}
        <//>

        ${/* An agent the operator set up: its words came from the operator's setting, not from a tick of
              the person's, the private read above all; and a required one keeps them. */''}
        ${agent.set_by_operator ? html`<${Note}>${t(agent.set_by_operator.required ? 'profile.agents.operatorService.scopesRequired' : 'profile.agents.operatorService.scopesGiven',
          { service: agent.set_by_operator.display_name })}${agent.set_by_operator.private_read
            ? ` ${t('profile.agents.operatorService.scopesPrivateRead')}` : ''}<//>` : null}

        ${/* An agent the person's organisation manages: the list holds only what the organisation gives,
              and the ready-made choices are left out, because each of them asks for more. */''}
        ${managed ? html`<${Space} below="large"><${Note}>${t(most.size ? 'profile.agents.managed.scopesNote' : 'profile.agents.managed.scopesNothing', { name: managed.name })}<//><//>` : null}

        ${isReadOnly ? html`
          <${Note}>${t('profile.agents.scopeUi.readOnlyView')}<//>
          <${Marks}>
            ${scopes.map(s => html`<${Mark} key=${s}>${s}<//>`)}
          <//>
        ` : html`
          ${managed ? null : html`
          <${Space} below="large">
            <${Tabs} label=${t('profile.agents.scopeUi.scopeProfile')} value=${currentTemplate} onSelect=${applyTemplate}
              items=${['readonly', 'standard', 'full'].map(tpl => ({ value: tpl, key: tpl, label: templateLabel(tpl) }))} />
          <//>

          <${Space} below="large">
            <${Tab} tone="fold" on=${advanced} pressed=${advanced} onClick=${() => setAdvanced(!advanced)}>
              ${t('profile.agents.scopeUi.advanced')}
            <//>
          <//>`}

          <${Space} below="large">
            <${TextField} search label=${t('profile.agents.scopeUi.find')} value=${query}
              placeholder=${t('profile.agents.scopeUi.findPlaceholder')} onInput=${find}
              note=${t('profile.agents.scopeUi.findCount', { shown: shownRows, total: totalRows })} />
          <//>

          ${advanced && html`
            ${words.length > 0 && shownRows === 0 && html`<${Note}>${t('profile.agents.scopeUi.nothingMatches', { q: query.trim() })}<//>`}
            ${shownDomains.map(({ d, perms }) => {
              const allChecked = bulkScopes(d).every(s => checked.has(s));
              const isCatalogue = d.key === 'catalogue';
              return html`
                <${Split} heavy key=${d.key}>
                  <${Row} gap="small" justify="between" below="tight">
                    <${Label}>${domainLabel(d.key)}<//>
                    ${!isCatalogue && html`<${Filter} on=${allChecked} onClick=${() => toggleDomain(d.key)}>${allChecked ? '✓ ' : ''}${t('profile.agents.scopeUi.all')}<//>`}
                  <//>
                  <${List} cols="check-name-desc" keepCols dense>
                    ${perms.map(p => {
                      const scope = `${d.key}:${p}`;
                      const isAlwaysOn = isCatalogue && p === 'read';
                      const isLocked = isAlwaysOn || locked.has(scope);
                      const isExtra = NOT_IN_WILDCARD.includes(scope);
                      return html`
                        <${ListRow} key=${scope} picked=${checked.has(scope) || isLocked} pickOff=${isLocked}
                          pickLabel=${permLabel(p, d.key)} onPick=${() => !isLocked && toggleScope(scope)}>
                          <${Name}>${permLabel(p, d.key)}<//>
                          <${Cell} line>
                            <${Code}>${scope}<//>
                            ${isAlwaysOn && html`<${Mark}>${t('profile.agents.scopeUi.alwaysOn')}<//>`}
                            ${given.has(scope) && html`<${Mark}>${t(locked.has(scope) ? 'profile.agents.operatorService.givenLocked' : 'profile.agents.operatorService.givenMark')}<//>`}
                            ${isExtra && html`<${Mark} tone="coral">${t('profile.agents.scopeUi.notInFullAccess')}<//>`}
                          <//>
                        <//>`;
                    })}
                  <//>
                <//>`;
            })}

            ${shownUnknown.length > 0 && html`
              <${Split} heavy>
                <${Label} block>${t('profile.agents.scopeUi.domainOther')}<//>
                <${Note}>${t('profile.agents.scopeUi.otherScopesHint')}<//>
                <${List} cols="check-name-desc" keepCols dense>
                  ${shownUnknown.map(scope => html`
                    <${ListRow} key=${scope} picked=${checked.has(scope) || locked.has(scope)} pickOff=${locked.has(scope)}
                      pickLabel=${scope} onPick=${() => toggleScope(scope)}>
                      <${Name} code>${scope}<//>
                      <${Cell} line>
                        ${given.has(scope) && html`<${Mark}>${t(locked.has(scope) ? 'profile.agents.operatorService.givenLocked' : 'profile.agents.operatorService.givenMark')}<//>`}
                      <//>
                    <//>`)}
                <//>
              <//>
            `}
          `}

          <${Split} heavy above="large">
            <${Note}>${t('profile.agents.scopeUi.reconnectNote')}<//>
          <//>
          <div ref=${refusalRef}>${refusal ? html`<${Note} kind="message" error>${refusal}<//>` : null}</div>
        `}
    <//>`;
}

/**
 * A refused save of an agent's permissions (PATCH /v1/agents/:name/scopes) in the reader's language.
 * The operator-service codes arrive already worded by /js/api.js; the route's other refusals are
 * worded here, and anything else is the dialog's general sentence.
 */
const SCOPE_REFUSALS = {
  INVALID_SCOPES: 'profile.agents.scopeUi.refusedCeiling',
  INVALID_INPUT: 'profile.agents.scopeUi.refusedEmpty',
  NOT_FOUND: 'profile.agents.scopeUi.refusedGone',
};
export function scopeRefusalWords(code, message) {
  if (typeof code === 'string' && code.startsWith('OPERATOR_SERVICE')) return message || t('profile.agents.operatorService.refusedRequired', { contact: 'support@operators' });
  return t(SCOPE_REFUSALS[code] || 'profile.agents.scopeUi.saveError', { contact: 'support@operators' });
}

/**
 * The words an operator service's entry gave this agent: the mark's `given` (the service's ledger,
 * what the entry still gives), else what the approval recorded as granted. No wildcard: an entry
 * never names one.
 */
function operatorGiven(by, agent) {
  const words = Array.isArray(by.given) ? by.given
    : Array.isArray(agent.scope_request?.granted) ? agent.scope_request.granted : [];
  return new Set(words.filter((w) => typeof w === 'string' && !w.includes('*')));
}

/** `set` with every locked word in it: a locked word is never unticked by a preset or an area's "All". */
function withLocked(set, locked) {
  if (!locked.size) return set;
  const next = new Set(set);
  locked.forEach((w) => next.add(w));
  return next;
}
