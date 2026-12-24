/**
 * @file public/views/profile/companies/signatories-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The company page's section "Signatories" (NextGen 2026-12 #17, canvas board O03):
 *   who may sign for the company, each with the role and the rule (alone, or two together) and the
 *   extract it came from. The owner adds a trade register extract; an AI reads a proposal from it;
 *   the owner corrects the rows where the AI read wrong and confirms them. The proposal box is where
 *   that happens: nothing in it is on the list before the owner presses Confirm.
 *
 *   A signatory signs on this server only when the owner has named their account here, so each row
 *   says which account it is, or that there is none, and the owner sets it on the row.
 *
 *   The facts are the company's `verification.signatories` (GET /v1/companies, re-read by the page on
 *   the `companies` live event). Made of the component kit: it passes data and writes no class.
 * @structure SignatoriesSection · ProposalBox · visibilityRow · ruleWords
 * @usage html`<${SignatoriesSection} company=${co} num="06" showToast=${toast} confirm=${confirm} />`
 * @version-history
 *   v1.1.0 — 2026-12-24 — The row Visibility: who sees the signatories with the business id, and the switch.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { date } from '/js/format.js';
import { refusalMessage } from '/js/refusal-words.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Box } from '/components/Box.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { FileDrop } from '/components/FileDrop.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Switch } from '/components/Switch.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Stack, Split } from '/components/Layout.js';
import {
  proposeFromExtract, discardProposal, confirmSignatories, setSignatoryAccount, setSignatoriesShown, removeSignatory,
} from './verification-api.js';
import { V } from './verification-section.js';

const html = htm.bind(h);

/** "Managing director, signs alone. Extract 12.11.2026." */
function ruleWords(s) {
  const how = V(s.rule === 'alone' ? 'rule.alone' : 'rule.together');
  const line = s.role ? V('roleAndRule', { role: s.role, rule: how }) : V('ruleOnly', { rule: how });
  const day = s.source?.extract_date;
  return day ? `${line} ${V('extractOf', { day: date(day) })}` : line;
}

/** The section's grey line beside its title: how the company signs with the list as it is. */
function summary(rule, n) {
  if (!n) return V('none');
  if (rule.alone && rule.together >= 2) return V('sumAloneAndTogether', { alone: rule.alone, together: rule.together });
  if (rule.alone) return V('sumAlone', { alone: rule.alone });
  if (rule.together >= 2) return V('sumTogether', { together: rule.together });
  return V('sumCannot');
}

/** Who sees the signatories with the business id, as it is now, and the switch. */
function visibilityRow(v, busy, onToggle) {
  const state = !v.on ? 'off' : v.visible_now ? 'now' : 'waits';
  const sub = !v.on ? 'offSub' : v.visible_now ? 'nowSub' : v.waits_for === 'signatories' ? 'listSub' : 'checkSub';
  return {
    key: 'visibility', k: html`<${HelpLabel} term="company.signatoryLookup" label=${V('visible.name')}>${V('visible.name')}<//>`,
    v: V('visible.' + state), missing: state === 'waits',
    sub: v.changed_at ? `${V('visible.' + sub)} ${V('visible.changed', { day: date(v.changed_at) })}` : V('visible.' + sub),
    action: html`<${Switch} on=${v.on} label=${V(v.on ? 'visible.switchOn' : 'visible.switchOff')} ariaLabel=${V('visible.switchLabel')} disabled=${busy} onToggle=${onToggle} />`,
  };
}

/** The proposal an AI read from the extract, with every row open to correction, and the owner's yes. */
function ProposalBox({ proposal, busy, onConfirm, onDiscard }) {
  // The rows start as the proposal read them; a new proposal (a new id) starts them again.
  const [rows, setRows] = useState([]);
  const entries = proposal.entries;
  useEffect(() => {
    setRows((entries || []).map((e) => ({ name: e.name, role: e.role || '', rule: e.rule, account: '' })));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the proposal's id: a live re-read brings the same entries as a new array and must not throw the person's corrections away
  }, [proposal.id]);
  const set = (i, key, v) => setRows((prev) => prev.map((r, n) => (n === i ? { ...r, [key]: v } : r)));
  const drop = (i) => setRows((prev) => prev.filter((_, n) => n !== i));
  const add = () => setRows((prev) => [...prev, { name: '', role: '', rule: 'alone', account: '' }]);
  const ready = rows.length > 0 && rows.every((r) => r.name.trim().length >= 2);
  const file = (proposal.storage_key || '').split('/').pop();
  return html`
    <${Box} tone="proposal" name=${V('proposal.title')} end=${V('proposal.waits')}>
     <${Stack} gap="medium">
      <${Facts} rows=${[
        { key: 'file', k: V('proposal.extract'), v: file, sub: proposal.extract_date ? V('proposal.extractDay', { day: date(proposal.extract_date) }) : V('proposal.extractDayUnknown') },
        proposal.business_id_on_extract ? {
          key: 'bid', k: V('proposal.businessId'), v: proposal.business_id_on_extract, warn: proposal.business_id_matches === false,
          sub: proposal.business_id_matches === false ? V('proposal.businessIdDiffers') : proposal.business_id_matches === true ? V('proposal.businessIdSame') : undefined,
          subTone: proposal.business_id_matches === false ? 'notice' : undefined,
        } : null,
        proposal.rule_text ? { key: 'rule', k: V('proposal.ruleText'), v: proposal.rule_text } : null,
        { key: 'by', k: V('proposal.readBy'), v: proposal.read_by ? V('proposal.readByModel', { model: proposal.read_by }) : V('proposal.readByNobody'), missing: !proposal.read_by },
      ]} />
      ${proposal.note ? html`<${Note} kind="state" tone="attention">${proposal.note}<//>` : null}
      ${rows.map((r, i) => html`
        <${Split} key=${'row' + i} above="small" pad="small">
          <${Fields} cols=${2}>
            <${TextField} label=${V('field.name')} value=${r.name} onInput=${(v) => set(i, 'name', v)} />
            <${TextField} label=${V('field.role')} value=${r.role} onInput=${(v) => set(i, 'role', v)} />
            <${Select} label=${V('field.rule')} value=${r.rule} onChange=${(v) => set(i, 'rule', v)}
              options=${[['alone', V('rule.aloneOption')], ['together', V('rule.togetherOption')]]} />
            <${TextField} label=${V('field.account')} value=${r.account} onInput=${(v) => set(i, 'account', v)}
              actions=${html`<${Action} small soft onClick=${() => drop(i)}>${V('proposal.dropRow')}<//>`} />
          <//>
        <//>`)}
      <${Hint}>${V('field.accountHint')}<//>
      <${Actions}>
        <${Action} small onClick=${add}>${V('proposal.addRow')}<//>
      <//>
      <${Note} kind="aside" size="small">${V('proposal.means')}<//>
      <${FormActions}>
        <${Loud} control disabled=${busy || !ready}
          onClick=${() => onConfirm(rows.map((r) => ({ name: r.name.trim(), role: r.role.trim() || null, rule: r.rule, account: r.account.trim() || null })))}>${V('proposal.confirm')}<//>
        <${Action} small soft disabled=${busy} onClick=${onDiscard}>${V('proposal.discard')}<//>
      <//>
     <//>
    <//>`;
}

export function SignatoriesSection({ company, num, showToast, confirm }) {
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [fresh, setFresh] = useState(null);
  const [editing, setEditing] = useState(null);
  const [account, setAccount] = useState('');
  useEffect(() => { setFresh(null); }, [company.id, company.verification]);
  const s = (fresh || company.verification || {}).signatories || { list: [], rule: { alone: 0, together: 0, can_sign: false }, proposal: null };
  const list = s.list || [];

  const run = async (work, toast) => {
    setBusy(true);
    try {
      const view = await work();
      if (view) setFresh(view);
      if (toast) showToast?.(toast);
    } catch (e) { showToast?.(refusalMessage(e, t('profile.error')), 'error'); }
    finally { setBusy(false); setReading(false); }
  };
  const addExtract = ([file]) => { if (!file) return; setReading(true); run(() => proposeFromExtract(company.id, file), V('proposalToast')); };
  const remove = (sig) => confirm(V('removeConfirm', { name: sig.name }), () => run(() => removeSignatory(company.id, sig.id), V('removedToast')), { danger: true });
  const saveAccount = (sig) => run(() => setSignatoryAccount(company.id, sig.id, account.trim()), V('accountToast')).then(() => setEditing(null));

  const doors = html`<${FileDrop} button=${V(list.length || s.proposal ? 'addExtractAgain' : 'addExtract')} accept="application/pdf,image/*,.pdf" disabled=${busy} onFiles=${addExtract} />`;

  return html`
    <${PageSection} id="co-sign" num=${num} title=${V('signTitle')} count=${summary(s.rule || {}, list.length)} doors=${doors}>
     <${Stack} gap="medium">
      <${Note} kind="lead">${V('signLead')}<//>
      ${reading ? html`<${Note} kind="loading">${V('reading')}<//>` : null}
      ${s.proposal ? html`<${ProposalBox} proposal=${s.proposal} busy=${busy}
        onConfirm=${(rows) => run(() => confirmSignatories(company.id, s.proposal.id, rows), V('confirmedToast'))}
        onDiscard=${() => run(() => discardProposal(company.id), V('discardedToast'))} />` : null}
      <${List} cols="name-doors" empty=${s.proposal ? undefined : V('empty')}>
        ${list.map((sig) => html`
          <${Row} key=${sig.id} open=${editing === sig.id} panel=${html`
            <${Fields}>
              <${TextField} label=${V('field.account')} hint=${V('field.accountHint')} value=${account} onInput=${setAccount} onEnter=${() => saveAccount(sig)} />
            <//>
            <${FormActions}>
              <${Loud} control disabled=${busy} onClick=${() => saveAccount(sig)}>${V('accountSave')}<//>
              <${Action} small soft onClick=${() => setEditing(null)}>${t('common.cancel')}<//>
            <//>`}>
            <${Name} desc=${[ruleWords(sig), sig.account_name ? V('accountIs', { account: sig.account_name }) : V('accountNone')]}
              after=${html` <${Mark} kind="status" tone="fine">${V('confirmed')}<//>`}>${sig.name}<//>
            <${Doors}>
              <${Action} small row disabled=${busy} onClick=${() => { setAccount(sig.account_name || ''); setEditing(editing === sig.id ? null : sig.id); }}>${V('accountSet')}<//>
              <${Action} small row soft disabled=${busy} onClick=${() => remove(sig)}>${V('remove')}<//>
            <//>
          <//>`)}
      <//>
      ${list.length > 0 && !(s.rule || {}).can_sign ? html`<${Note} kind="state" tone="attention">${V('needSecond')}<//>` : null}
      ${s.visibility ? html`<${Facts} rows=${[visibilityRow(s.visibility, busy, () => run(
        () => setSignatoriesShown(company.id, !s.visibility.on), V(s.visibility.on ? 'visible.toastOff' : 'visible.toastOn')))]} />` : null}
     <//>
      <${Hint}>${V('signHint')}<//>
    <//>`;
}
