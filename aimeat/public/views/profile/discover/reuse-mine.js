/**
 * @file public/views/profile/discover/reuse-mine.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's own side of content reuse on the Discover page: what they have taken into
 *   use, by the work it went into, with that work's source list to copy; who uses the material they
 *   made; and what their agents may take without asking.
 *   A material with a newer version is marked, and one in a workspace may get its new versions by itself.
 * @structure SecUses · SecUsers · SecRule
 * @usage html`<${SecUses} data=${uses} />`  // discover/reuse.js
 * @version-history
 *   v1.2.0 — 2026-12-24 — New versions: a mark, fetching one, and fetching them automatically.
 *   v1.1.1 — 2026-12-24 — A material that is gone or has another licence is marked in coral.
 *   v1.1.0 — 2026-12-24 — A free material that was not used after all is removed from the list.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { fmtMoney, microsFromInput } from '/js/utils.js';
import * as reuse from '/js/services/reuse.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Desc, When, Group, More, Doors } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Choice } from '/components/Choice.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { useConfirm } from '/components/Modal.js';
import { getNodeId } from '/js/services/auth.js';
import { rel } from './frame.js';
import { errWords } from './reuse-import.js';
import { USES } from './reuse-terms.js';

const m = (key, vars) => t('discover.material.' + key, vars);
const WORKS_SHOWN = 5;
/** The server a result came from: this one by that name, another by its own. */
export const placeWords = (where) => (where === getNodeId() ? m('here') : where);
/** The maker and the place, once when a catalogue names no maker of its own. */
export const makerWords = (maker, where) => (maker === where ? placeWords(where) : m('from', { maker, where: placeWords(where) }));
/** The licence's name; one a catalogue gives only as an address; material on sale without one has the seller's own terms. */
export const licenceWords = (x) => (/https?:/.test(x.terms?.licence || '') ? m('otherLicence') : x.terms?.licence) || (x.price || x.paid ? m('sellerTerms') : m('noLicence'));
const usesLine = (uses) => (uses || []).map((u) => m('can.' + u)).join(', ');
const loading = html`<${Note} kind="loading" />`;

const licenceNamed = (l) => (!l || l === 'none' ? m('noLicence') : l);
const workspacePage = (p) => `/v1/profile?tab=organisms&org=${encodeURIComponent(p.organism_id)}&ws=${encodeURIComponent(p.ws)}`;

/** Where the material is, and whether its new versions come there by themselves. */
function VersionsPanel({ use, busy, onAuto }) {
  return html`
    <${Facts} rows=${[
      { k: m('versionFrom'), v: rel(use.renewed_at || use.at) },
      { k: m('inWorkspace'), v: use.projects.map((p) => html`<${Action} key=${p.organism_id + p.ws + (p.file || '') + (p.filter || '')} small soft href=${workspacePage(p)}>${m('openWorkspace')}<//>`) },
    ]} />
    <${Check} checked=${use.projects.some((p) => p.auto)} disabled=${busy} help="reuse.auto" onChange=${onAuto}>${m('autoFetch')}<//>`;
}

/* ── What the person has used ──────────────────────────────────────────────────────────────── */
export function SecUses({ data, onChanged }) {
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState('');
  const { confirm, ConfirmUI } = useConfirm();
  const run = async (u, call) => {
    setBusy(u.id); setError(''); setSaid('');
    try { await call(); await onChanged(); } catch (err) {
      const { before, after } = err?.response?.error?.details || {};
      if (err?.code === 'NEW_LICENCE') confirm(m('newLicenceAsk', { title: u.material.title, before: licenceNamed(before), after: licenceNamed(after) }), () => fetchNew(u, after), { title: m('newLicenceTitle'), confirmLabel: m('updateGet') });
      else setError(errWords(err));
    }
    setBusy('');
  };
  const fetchNew = (u, licence) => run(u, async () => {
    const got = await reuse.updateMaterial(u.id, licence ? { accept_licence: licence } : {});
    setSaid(m(!got.changed ? 'updateSame' : got.projects.length ? 'updateInProject' : 'updateDone', { title: u.material.title }));
    if (got.not_fetched?.length) setError(m('updateSome', { n: got.not_fetched.length }));
  });
  const remove = (u) => confirm([m('untakeAsk', { title: u.material.title }), u.maker_told ? m('untakeMaker') : ''].filter(Boolean).join(' '), () => {
    setError('');
    reuse.untakeMaterial(u.id).then(onChanged).catch((err) => setError(err?.message || m('err.other')));
  }, { title: m('untakeTitle'), confirmLabel: m('untake'), danger: true });
  const works = new Map();
  for (const u of data?.uses || []) {
    const key = u.work || '';
    if (!works.has(key)) works.set(key, []);
    works.get(key).push(u);
  }
  const list = [...works.entries()];
  const shown = all ? list : list.slice(0, WORKS_SHOWN);
  return html`<${PageSection} id="dm-uses" num="02" title=${m('secUses')} count=${data ? data.total : ''}>
    ${!data ? loading : !list.length ? html`<${Note} kind="quiet">${m('noUses')}<//>` : shown.map(([work, uses]) => html`
      <${Group} key=${'w' + work} title=${work || m('noWork')} count=${uses.length} apart
        doors=${html`<${Action} small soft copy=${[...new Set(uses.map((u) => u.credit))].join('\n')} copiedLabel=${t('common.copied')}>${m('copySources')}<//>`}>
        <${List} cols="name-desc-when-doors">
          ${uses.map((u) => html`
            <${Row} key=${u.id} open=${open === u.id} panel=${open === u.id && u.projects?.length ? html`<${VersionsPanel} use=${u} busy=${busy === u.id} onAuto=${(on) => run(u, () => reuse.setAutoUpdate(u.id, on))} />` : null}>
              <${Name} href=${/^https?:\/\//.test(u.material.address || '') ? u.material.address : undefined} newTab clip=${2} meta=${`${licenceWords(u)} · ${makerWords(u.material.maker, u.material.where)}`}>${u.material.title}<//>
              <${Desc} sub=${usesLine(u.uses)}>${u.purpose}<//>
              <${When}>${rel(u.at)}<//>
              <${Doors}>
                ${u.now === 'gone' || u.now === 'licence_changed' ? html`<${Mark} kind="status" tone="attention">${m('now.' + u.now)}<//>` : null}
                ${u.newer && !u.paid && u.now !== 'gone' ? html`<${Action} small row disabled=${!!busy} onClick=${() => fetchNew(u)}>${busy === u.id ? m('updating') : m('updateGet')}<//>` : null}
                ${u.newer && u.paid ? html`<${Mark}>${m('newVersion')}<//>` : null}
                ${u.projects?.length ? html`<${Action} small row expanded=${open === u.id} onClick=${() => setOpen(open === u.id ? '' : u.id)}>${m('versions')}<//>` : null}
                ${u.paid ? html`<${Mark}>${fmtMoney(u.paid.price.amount, u.paid.price.currency)}<//>`
                  : html`<${Action} small row tone="danger" onClick=${() => remove(u)}>${m('untake')}<//>`}
              <//>
            <//>`)}
        <//>
      <//>`)}
    ${list.length > WORKS_SHOWN ? html`<${More} onMore=${() => setAll((v) => !v)} label=${all ? t('discover.cover.showFewer') : t('discover.cover.showMore', { n: list.length - WORKS_SHOWN })} />` : null}
    ${said ? html`<${Note} kind="message">${said}<//>` : null}
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
    <${ConfirmUI} />
  <//>`;
}

/* ── Who uses what the person made ─────────────────────────────────────────────────────────── */
export function SecUsers({ data }) {
  const [open, setOpen] = useState('');
  const list = data?.materials || [];
  return html`<${PageSection} id="dm-users" num="03" title=${m('secUsers')} count=${data ? list.length : ''}>
    ${!data ? loading : html`<${List} cols="name-desc-when-doors" empty=${m('noUsers')}>
      ${list.map((x) => html`
        <${Row} key=${x.material} open=${open === x.material} panel=${html`<${List} cols="name-who-when-doors" under>
            ${x.uses.map((u, i) => html`<${Row} key=${i}>
              <${Name} meta=${u.work || ''}>${u.purpose}<//>
              <${Desc}>${u.who ? u.who.split('@')[0] : m('nameHidden')}<//>
              <${When}>${rel(u.at)}<//>
              ${u.paid ? html`<${Mark}>${m('paid')}<//>` : html`<span></span>`}
            <//>`)}
          <//>`}>
          <${Name} meta=${x.licence || m('noLicence')}>${x.title}<//>
          <${Desc}>${m('usedBy', { n: x.total, accounts: x.accounts })}<//>
          <${When}>${rel(x.last_used)}<//>
          <${Action} small row expanded=${open === x.material} onClick=${() => setOpen(open === x.material ? '' : x.material)}>${m('whatFor')}<//>
        <//>`)}
    <//>`}
  <//>`;
}

/* ── What the agents may take ──────────────────────────────────────────────────────────────── */
export function SecRule({ data, onSaved }) {
  const rule = data?.rule;
  const asked = data?.asked;
  const [form, setForm] = useState({ uses: [], max: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  // The stored permission, or what the agent asked for while nothing is given, fills the form.
  const from = asked || rule;
  const stamp = `${asked?.at || ''}|${rule?.set_at || ''}`;
  useEffect(() => {
    if (!data) return;
    setForm({ uses: from?.uses || [], max: from?.max ? String(from.max.amount / 1e6) : '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a live event must not overwrite what the person types; only a new ask or a saved rule does
  }, [stamp, !data]);
  const micros = form.max.trim() ? microsFromInput(form.max) : 0;
  const run = async (call, words) => {
    setBusy(true); setError(''); setSaid('');
    try { onSaved(await call()); setSaid(words); } catch (err) { setError(err?.message || m('err.other')); }
    setBusy(false);
  };
  return html`<${PageSection} id="dm-rule" num="04" title=${m('secRule')}>
    ${!data ? loading : html`
      <${Note} kind="lead">${m('ruleLead')}<//>
      ${asked ? html`<${Note} kind="aside">${m('ruleAsked', { agent: asked.by.split('#')[0], why: asked.why })}<//>` : null}
      ${rule?.max ? html`<${Facts} rows=${[
        { k: m('spent'), v: fmtMoney(rule.spent_this_month, rule.max.currency) },
        { k: m('left'), v: fmtMoney(rule.left_this_month, rule.max.currency) },
      ]} />` : null}
      <${Fields} cols=${2}>
        <${TextField} label=${m('ruleMax')} help="reuse.max_month" value=${form.max} inputMode="decimal" size="short" placeholder="5" onInput=${(v) => setForm((f) => ({ ...f, max: v }))}
          error=${micros === null ? m('ruleMaxBad') : undefined} />
        <${Choice} multi wide label=${m('ruleUses')} help="reuse.uses" value=${form.uses} onChange=${(v) => setForm((f) => ({ ...f, uses: v }))} options=${USES.map((u) => [u, m('use_' + u)])} />
      <//>
      ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      ${said ? html`<${Note} kind="message">${said}<//>` : null}
      <${FormActions}>
        <${Loud} control disabled=${busy || micros === null} onClick=${() => run(() => reuse.setRule({ uses: form.uses, max_month: micros || null, currency: 'EUR' }), m('ruleSaved'))}>${rule ? m('ruleSave') : m('ruleGive')}<//>
        ${rule || asked ? html`<${Action} disabled=${busy} onClick=${() => run(reuse.clearRule, m('ruleGone'))}>${rule ? m('ruleTakeBack') : m('ruleDecline')}<//>` : null}
      <//>`}
  <//>`;
}
