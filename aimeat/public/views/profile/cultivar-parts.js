/**
 * @file public/views/profile/cultivar-parts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "My parts" in Settings & Controls: the Cultivar parts the person made, and for each
 *   one who may take it, its tests, its versions and the apps that use it.
 *
 *   WHO MAY TAKE A PART is its reach: the person alone, the members of one organism, or everyone on
 *   this server. The person changes it here with one choice and a press; the page calls the same
 *   offer route their AI calls (aimeat_cultivar_offer with the part's name and reach), so the rules
 *   stay in one place: a part for an organism is offered once its tests held on this server, and a
 *   part for everyone waits until the server's operator offers it.
 *
 *   WHO USES A PART is the apps that hold a copy of it, each with the version it took and whether
 *   the copy is as taken or changed. An app of somebody else that the person may not see is counted,
 *   never named (services/cultivar/internal/users.ts).
 *
 *   The page explains itself the designed way (.claude/rules/page-guidance.md): the head's sentence,
 *   PageStart "cultivar", and the title's question mark concept.cultivar.
 * @structure CultivarPartsTab(props) · PartRow · ReachEditor · M(key, params)
 * @usage registered in views/profile.js TABS as 'cultivar', listed in the Build & Share group of
 *   SIDEBAR_GROUPS (landing-page.cards.js) after Libraries.
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial (wish-cultivar-oman-osan-jakaminen-omat-jaetut-osat-ja-kuka-niit-k).
 */
import { h } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Cell } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { Choice } from '/components/Choice.js';
import { SubHeading } from '/components/SubHeading.js';
import { Select } from '/components/Select.js';
import { getMyParts, setPartReach } from '/js/services/cultivar.js';
import { listOrganisms } from '/js/services/organisms.js';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);
/** One word of this page. */
const M = (key, params) => t('myParts.' + key, params);
const appLink = (ref) => '/v1/appcat?app=' + encodeURIComponent(ref);
const STATE_TONE = { 'as-taken': 'fine', changed: 'attention', 'changed-without-reason': 'attention' };

/** Who may take the part, in a few words, and the tone of its mark. */
function reachWords(p, orgName) {
  if (p.status === 'retired') return { words: M('reach.retired'), tone: 'off' };
  if (p.reach === 'own') return { words: M('reach.own'), tone: 'off' };
  if (p.reach === 'organism') {
    return p.status === 'offered'
      ? { words: M('reach.organism', { name: orgName(p.organism) }), tone: 'fine' }
      : { words: M('reach.organismWaiting', { name: orgName(p.organism) }), tone: 'attention' };
  }
  return p.status === 'offered' ? { words: M('reach.node'), tone: 'fine' } : { words: M('reach.nodeWaiting'), tone: 'attention' };
}

/** The tests of the version handed out, in a few words. */
function testsWords(p) {
  if (!p.promises) return { words: M('testsNotRun'), tone: 'off' };
  return { words: M('tests', { passed: String(p.promises.passed), of: String(p.promises.of) }), tone: p.promises.passed === p.promises.of ? 'fine' : 'danger' };
}

/** The choice of who may take the part, and the press that saves it. */
function ReachEditor({ part, organisms, onSaved }) {
  const [reach, setReach] = useState(part.reach);
  const [org, setOrg] = useState(part.organism || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = reach !== part.reach || (reach === 'organism' && org !== (part.organism || ''));
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await setPartReach(part.name, reach, org);
      onSaved(reach);
    } catch (e) {
      swallowed('cultivar-parts: reach', e);
      setError((e && e.message) || t('common.error'));
    }
    setBusy(false);
  };
  return html`
    <${Choice} label=${M('reachLabel')} value=${reach} onChange=${setReach}
      options=${[['own', M('reachOwn')], ['organism', M('reachOrganism')], ['node', M('reachNode')]]} />
    ${reach === 'organism' ? html`
      <${Select} label=${M('organismLabel')} value=${org} onChange=${setOrg} placeholder=${M('organismPick')}
        options=${organisms.map((o) => [o.id, o.name])} />` : null}
    <${Note} kind="hint" size="small">${M('reachHint.' + reach)}<//>
    ${error ? html`<${Note} kind="state" tone="danger" role="alert">${error}<//>` : null}
    <${Action} small disabled=${busy || !changed || (reach === 'organism' && !org)} onClick=${save}>${M('reachSave')}<//>`;
}

function PartRow({ part, open, onToggle, organisms, orgName, onSaved }) {
  const reach = reachWords(part, orgName);
  const tests = testsWords(part);
  const used = part.used_by || { apps: [], others: 0 };
  const total = used.apps.length + used.others;
  const usedRows = used.apps.map((u) => ({
    key: 'app-' + u.app,
    k: u.version === null ? M('versionUnknown') : M('version', { n: String(u.version) }),
    v: html`<a href=${appLink(u.app)}>${u.app}</a> <${Mark} kind="status" tone=${STATE_TONE[u.state] || 'off'}>${M('state.' + u.state)}<//>`,
  }));
  return html`
    <${Row} open=${open} onToggle=${onToggle} panel=${html`
      <${Facts} rows=${[
        { key: 'job', k: M('job'), v: part.job },
        { key: 'versions', k: M('versions'), v: part.versions.map((v) => M('versionRow', { n: String(v.version), what: v.what })).join(' · ') },
        ...(part.not_run ? [{ key: 'notrun', k: M('notRun'), v: part.not_run }] : []),
        ...(part.origin_app ? [{ key: 'origin', k: M('origin'), v: html`<a href=${appLink(part.origin_app)}>${part.origin_app}</a>` }] : []),
      ]} />
      <${SubHeading} level=${4}>${M('usedTitle')}<//>
      ${usedRows.length ? html`<${Facts} rows=${usedRows} />` : null}
      ${used.others ? html`<${Note} kind="quiet" size="small">${M('usedOthers', { n: String(used.others) })}<//>` : null}
      ${total ? null : html`<${Note} kind="quiet" size="small">${M('usedNone')}<//>`}
      ${part.status === 'retired' ? null : html`
        <${SubHeading} level=${4}>${M('reachTitle')}<//>
        <${ReachEditor} part=${part} organisms=${organisms} onSaved=${onSaved} />`}`}>
      <${Name} meta=${total === 0 ? M('unused') : total === 1 ? M('usedCount_one', { n: '1' }) : M('usedCount', { n: String(total) })}
        tag=${html`<${Mark} kind="status" tone=${reach.tone}>${reach.words}<//>`}>${part.name}<//>
      <${Cell}><${Mark} kind="status" tone=${tests.tone}>${tests.words}<//><//>
    <//>`;
}

export default function CultivarPartsTab({ showToast }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [organisms, setOrganisms] = useState([]);
  const [shown, setShown] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await getMyParts();
      setData((r && r.data) || { parts: [] });
      setFailed(false);
    } catch (e) {
      swallowed('cultivar-parts: load', e);
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // A publish changes which apps hold which version; a status the operator set changes the reach mark.
  useEffect(() => onLiveUpdate(['apps', 'memory'], () => load()), [load]);
  useEffect(() => {
    listOrganisms({ member: 'me' })
      .then((r) => setOrganisms(((r && r.data && r.data.organisms) || []).filter((o) => o && o.id)))
      .catch((e) => swallowed('cultivar-parts: organisms', e));
  }, []);

  const orgName = (id) => (organisms.find((o) => o.id === id) || {}).name || id || '';
  const parts = data ? data.parts : [];
  const shared = parts.filter((p) => p.reach !== 'own' && p.status === 'offered').length;
  const waiting = parts.filter((p) => p.reach !== 'own' && p.status === 'proposed').length;
  const apps = parts.reduce((n, p) => n + ((p.used_by && p.used_by.apps.length) || 0) + ((p.used_by && p.used_by.others) || 0), 0);
  const strip = !data ? html`<${FigureStrip} loading=${4} />` : html`<${FigureStrip} wrap items=${[
    { key: 'parts', n: String(parts.length), label: M('stripParts') },
    { key: 'shared', n: String(shared), label: M('stripShared') },
    { key: 'waiting', n: String(waiting), label: M('stripWaiting'), tone: waiting ? 'notice' : undefined },
    { key: 'apps', n: String(apps), label: M('stripApps') },
  ]} />`;
  const saved = (name) => (reach) => {
    if (showToast) showToast(M('saved.' + reach, { part: name }));
    load();
  };

  return html`
    <${SettingsPage} name="cultivar"
      crumb=${[t('nav.profile'), t('profile.landing.menuBuildShare'), M('title')]}
      title=${M('title')} help="concept.cultivar"
      desc=${M('desc')}
      strip=${strip}
      start=${html`<${PageStart} id="cultivar" />`}
      railTitle=${t('profile.landing.railTitle')}
      sections=${[{ id: 'cv-parts', num: '01', label: M('partsTitle'), count: parts.length || undefined }]}
      pagesLabel=${t('profile.landing.railPages')}
      pages=${[{ tab: 'apps', label: t('profile.tabs.apps'), key: 'apps' }, { tab: 'libraries', label: t('librariesTab.tabLabel'), key: 'libraries' }]}>
      <${Section} id="cv-parts" num="01" title=${M('partsTitle')} count=${parts.length ? String(parts.length) : undefined}>
        ${failed ? html`<${Note} kind="quiet" role="alert">${M('loadFailed')}<//>` : null}
        ${data ? html`
          <${List} cols="name-state" labels apart empty=${M('none')}
            head=${[M('colPart'), M('colTests')]}>
            ${parts.map((p) => html`
              <${PartRow} key=${p.name} part=${p} open=${shown === p.name} onToggle=${() => setShown(shown === p.name ? null : p.name)}
                organisms=${organisms} orgName=${orgName} onSaved=${saved(p.name)} />`)}
          <//>` : (failed ? null : html`<${Note} kind="loading" />`)}
      <//>
    <//>`;
}
