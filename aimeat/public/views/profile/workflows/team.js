/**
 * @file public/views/profile/workflows/team.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of the Workflows page that a workspace workflow adds: the choice between the
 *   person's own workflows and one workspace's, who does each step and where each consent stands,
 *   a draft that waits for a publish, a request to allow a step with what each answer does, the
 *   record a question is about, and on a run what happened and who paid. Every part is library
 *   components called with data. A personal workflow draws none of these.
 * @structure T · scopeFilter · doerWords · consentWords · teamMarks · draftBox · secDoers ·
 *   consentBoxes · secMyConsents · questionExtras · secEvents · secCosts · waitingDoerWhy
 * @usage import { scopeFilter, secDoers } from './team.js';
 * @version-history
 *   v1.4.0 -- 2026-12-23 -- An allowed step in "My consents" shows its daily limit, and the person sets it or takes it off there (limitBox).
 *   v1.3.0 -- 2026-12-23 -- A workflow whose publisher no longer reads the workspace is shown stopped, with the way to take it into use again; the publish names the draft that is shown; a waiting question names the members who could not be asked (security review portion 40).
 *   v1.2.0 -- 2026-12-05 -- A doer may be a group of the organism (groupName, sharedDoerWords), and a workspace workflow names its owner (ownerOf): the head shows the owner, and the owner sees Publish beside the managers.
 *   v1.1.0 -- 2026-12-05 -- The doers section has "Change the doers", which opens the form on its section "Who does which step".
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { List, Row, Desc, Cell, When, Doors, Filters, Filter } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { TextField } from '/components/TextField.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Stack } from '/components/Layout.js';
import { money, dateTime } from '/js/format.js';
import { c, loc, rel, day, stepTitle, runTint, runWord, stepWord } from './frame.js';

/** A word of the workspace parts: profile.workflows.cover.team.<key>. */
export const T = (key, vars) => c('team.' + key, vars);

const same = (a, b) => !!a && !!b && a.organism === b.organism && a.ws === b.ws;

/** The choice of what the page lists: the person's own workflows, or one workspace's. */
export function scopeFilter(ctx) {
  if (!ctx.spaces.length && !ctx.scope) return null;
  return html`<${Stack}>
    <${Filters} label=${T('filterLabel')}>
      <${Filter} on=${!ctx.scope} onClick=${() => ctx.pickScope(null)}>${T('own')}<//>
      ${ctx.spaces.map(s => html`<${Filter} key=${s.organism + s.ws} on=${same(ctx.scope, s)} count=${s.workflows + s.drafts}
        attention=${s.drafts > 0 && s.manager} onClick=${() => ctx.pickScope(s)}>${T('workspaceNamed', { name: s.ws_name })}<//>`)}
    <//>
    ${ctx.scope ? html`<${Note}>${T('scopeLine', { org: ctx.scope.organism_name || '', ws: ctx.scope.ws_name || ctx.scope.ws })}<//>` : null}
  <//>`;
}

/** The named owner of a workspace workflow: who is told when a step waits for its doer. */
export const ownerOf = (ctx, def) => (ctx.detail?.id === def?.id ? ctx.detail?.team?.owner : '') || def?.scope?.owner || def?.owner || '';

/** A group of the organism by its name; its id while the groups are not read yet or the group is gone. */
export const groupName = (ctx, id) => (ctx.team?.groups || []).find(g => g.id === id)?.name || id;

/** A doer that is no single member, in words: a group by its name, or a role. */
export const sharedDoerWords = (ctx, by) => (by?.group ? T('groupDoer', { group: groupName(ctx, by.group) }) : by?.role ? T('role.' + by.role) : '');

/** Who does a step, in words: an agent of a member, a member's AI settings, a member, a group or a role. */
export function doerWords(ctx, step, rs) {
  const kind = step?.action?.kind || 'agent';
  const owner = rs?.doer?.owner || step?.by?.owner;
  const who = owner === ctx.me ? T('youMember') : owner;
  if (kind === 'human-input') return owner ? (owner === ctx.me ? c('you') : owner) : sharedDoerWords(ctx, step?.by) || c('you');
  if (!owner) return (Array.isArray(step?.agent) ? step.agent : step?.agent ? [step.agent] : []).join(', ');
  if (kind === 'ai') return owner === ctx.me ? T('aiYours') : T('aiOf', { who });
  const agent = rs?.doer?.agent || (typeof step?.agent === 'string' ? step.agent : '');
  return owner === ctx.me ? T('agentYours', { agent }) : T('agentOf', { agent, who });
}

/** What kind of step it is, in a workspace workflow's words: nothing here is "yours" by default. */
export function teamKindWords(step) {
  const kind = step?.action?.kind || 'agent';
  if (kind === 'human-input') return T(step.action.work === 'do' || step.action.work === 'provide' ? 'kind.work' : 'kind.question');
  return T(kind === 'ai' ? 'kind.ai' : 'kind.agent');
}

/** The word for a question that waits: for this person, or for the members it was put to, and the members who could not be asked. */
export function waitingHumanWord(ctx, rs) {
  const to = rs?.human?.to;
  const word = !to || to.includes(ctx.me) ? c('step.waitingHuman') : T('stepWaitingOther', { who: to.join(', ') || T('nobody') });
  return rs?.human?.notAsked?.length ? `${word} · ${T('notAsked', { who: rs.human.notAsked.join(', ') })}` : word;
}

/** Where a consent stands, as the word and its tone. */
export function consentWords(d) {
  if (d.member === false) return { tone: 'bad', word: T('consent.notMember') };
  switch (d.consent) {
    case 'allowed': return { tone: 'ok', word: d.expires ? T('consent.allowedUntil', { since: day(d.allowed_at), until: day(d.expires) }) : T('consent.allowed', { since: day(d.allowed_at) }) };
    case 'waiting': return { tone: 'wait', word: T('consent.waiting') };
    case 'declined': return { tone: 'bad', word: T('consent.declined') };
    case 'withdrawn': return { tone: 'bad', word: T('consent.withdrawn') };
    case 'expired': return { tone: 'bad', word: T('consent.expired', { until: day(d.expires) }) };
    case 'changed': return { tone: 'wait', word: T('consent.changed') };
    case undefined: return { tone: '', word: T('consent.notNeeded') };
    default: return { tone: 'wait', word: T('consent.none') };
  }
}

/** Why a step waits for its doer, in one sentence. */
export function waitingDoerWhy(ctx, rs) {
  const w = rs?.waitingDoer;
  if (!w) return '';
  return T('wait.' + w.reason, { who: w.owner || '', group: w.group ? groupName(ctx, w.group) : '' });
}

/** The head tags a workspace workflow adds: whose it is, how many doers, its version. */
export function teamMarks(ctx, item) {
  const tm = item.team;
  if (!tm) return [];
  const doers = new Set(item.def.steps.map(s => s.by?.owner || (s.by?.group ? 'group:' + s.by.group : s.by?.role ? 'role:' + s.by.role : '')).filter(Boolean));
  const owner = ownerOf(ctx, item.def);
  return [
    { label: T('chipWorkspace') },
    owner ? { label: T('chipOwner', { who: owner === ctx.me ? c('you') : owner }) } : null,
    doers.size ? { label: T('doersN', { n: doers.size }) } : null,
    tm.installed ? { label: T('versionPublished', { n: tm.installed.version }) } : { label: T('notPublished'), tone: 'dim' },
    tm.installed?.stopped ? { kind: 'status', tone: 'danger', label: T('stopped') } : null,
  ].filter(Boolean);
}

/**
 * A draft that waits for a publish: who wrote it, that it runs nothing yet, and the way to publish. The same box
 * is the way to take a stopped workflow into use again: the member who published it no longer reads the workspace.
 */
export function draftBox(ctx, item) {
  const d = item.team?.draft;
  const pending = !d && item.team?.publishedVersion ? item.team.publishedVersion : null;
  const stopped = item.team?.installed?.stopped ? item.team.installed : null;
  if (!d && !pending && !stopped) return null;
  // A manager of the workspace publishes, and so does the named owner of the version that runs now.
  const manager = !!ctx.team?.manager || (!!ctx.me && !!item.team?.installed && ownerOf(ctx, item.def) === ctx.me);
  const name = d ? T(item.team.installed ? 'draftOver' : 'draftNew', { who: d.by, when: rel(d.at) })
    : pending ? T('publishedNotInUse', { n: pending }) : T('stoppedBox', { who: stopped.holder });
  return html`<${Box} tone="raised" name=${name}
    doors=${html`
      ${manager ? html`<${Loud} control disabled=${ctx.cancelling} onClick=${() => ctx.handlePublish(item.def.id, d)}>${T(d ? 'publish' : 'takeIntoUse')}<//>` : null}
      ${d && ctx.team?.mayWrite ? html`<${Action} small onClick=${() => ctx.pickView({ kind: 'edit', id: item.def.id, draft: true })}>${T('openDraft')}<//>` : null}`}>
    <${Stack}>
      ${stopped && name !== T('stoppedBox', { who: stopped.holder }) ? html`<${Note}>${T('stoppedBox', { who: stopped.holder })}<//>` : null}
      <${Note}>${T(stopped ? 'stoppedSub' : item.team.installed ? 'draftSubOver' : 'draftSubNew')}<//>
      ${d?.errors?.length ? html`<${Note} error>${d.errors.join(' · ')}<//>` : null}
      ${!manager ? html`<${Note}>${T('draftWaitsManager')}<//>` : html`<${Note}>${T('publishDoes')}<//>`}
    <//>
  <//>`;
}

/** The section "Doers and consents": one row per doer, with the steps, how the doer acts and the consent. */
export function secDoers(ctx, item, num) {
  const doers = ctx.detail?.team?.doers || [];
  if (!doers.length) return null;
  const stepOf = (id) => item.def.steps.find(s => s.id === id);
  const groups = new Map();
  for (const d of doers) {
    const key = [d.kind, d.owner || '', d.role || '', d.group || '', d.agent || ''].join('|');
    groups.set(key, { ...d, steps: [...(groups.get(key)?.steps || []), d.step], all: [...(groups.get(key)?.all || []), d] });
  }
  const mine = (d) => d.owner === ctx.me;
  const where = { organism: ctx.scope.organism, ws: ctx.scope.ws };
  return html`
    <${PageSection} id="wp-doers" num=${num} title=${T('secDoers')} count=${T('secDoersSub')}
      doors=${ctx.team?.mayWrite ? html`<${Action} small onClick=${() => ctx.pickView({ kind: 'edit', id: item.def.id })}>${T('changeDoers')}<//>` : null}>
      <${List} cols="kind-name-who-doors" head=${[T('colDoer'), T('colSteps'), T('colConsent'), '']}>
        ${[...groups.values()].map(g => {
          const step = stepOf(g.steps[0]);
          // The worst consent of the group decides the word: one step without it holds that step.
          const worst = g.all.find(d => d.consent && d.consent !== 'allowed') || g.all[0];
          const w = consentWords(worst);
          // A group's row names who is in it now: they are who the question goes to.
          const acts = g.group ? ((g.group_members || []).length ? T('actsGroup', { members: g.group_members.join(', ') }) : T('actsGroupEmpty'))
            : g.kind === 'agent' ? T('actsAgent') : g.kind === 'ai' ? T('actsAi') : T('actsHuman');
          return html`<${Row} key=${g.kind + g.owner + g.agent + g.role + (g.group || '')}>
            <${Cell} meta>${doerWords(ctx, step, null)}<//>
            <${Desc} sub=${acts}>${g.steps.map(id => stepTitle(stepOf(id))).join(', ')}<//>
            <${Cell}>${runTint(w.tone, w.word)}<//>
            <${Doors}>
              ${mine(g) && g.kind !== 'question' ? g.all.filter(d => d.consent === 'allowed').slice(0, 1).map(d => html`<${Action} small row soft disabled=${ctx.cancelling}
                onClick=${() => ctx.handleConsent({ ...where, workflow: item.def.id, step: d.step, all: g.all.filter(x => x.consent === 'allowed').map(x => x.step) }, 'withdraw')}>${T('withdraw')}<//>`) : null}
              ${mine(g) && g.kind !== 'question' && worst.consent !== 'allowed' ? html`<${Action} small row disabled=${ctx.cancelling}
                onClick=${() => ctx.handleConsent({ ...where, workflow: item.def.id, step: worst.step, all: g.all.filter(x => x.consent !== 'allowed').map(x => x.step) }, 'allow')}>${T('allow')}<//>` : null}
            <//>
          <//>`;
        })}
      <//>
      <${Hint}>${T('doersHint')}<//>
    <//>`;
}

const askWords = (cn) => T(cn.kind === 'agent' ? 'askAgent' : 'askAi', {
  who: cn.requested_by || cn.published_by || '', agent: cn.agent || '', step: stepTitle({ description: cn.step_description, id: cn.step }), workflow: loc(cn.workflow_title) || cn.workflow,
});

/**
 * A request to allow a step, with each answer on its own row and what it does: the person decides
 * from what will happen, never from a bare button.
 */
export function consentBoxes(ctx) {
  const asked = ctx.consents.filter(cn => cn.state === 'waiting' && cn.current);
  return asked.map(cn => html`
    <${Box} key=${cn.organism + cn.ws + cn.workflow + cn.step} name=${askWords(cn)}>
      <${Stack}>
        <${Note}>${T(cn.kind === 'agent' ? 'askAgentWhat' : 'askAiWhat', { agent: cn.agent || '' })}<//>
        <${List} cols="label-words-doors">
          <${Row}>
            <${Cell} meta>${T('allow')}<//>
            <${Desc}>${T(cn.kind === 'agent' ? 'allowAgentDoes' : 'allowAiDoes', { agent: cn.agent || '' })}<//>
            <${Doors}><${Loud} control disabled=${ctx.cancelling} onClick=${() => ctx.handleConsent(cn, 'allow')}>${T('allow')}<//><//>
          <//>
          <${Row}>
            <${Cell} meta>${T('allow30')}<//>
            <${Desc}>${T('allow30Does')}<//>
            <${Doors}><${Action} small row disabled=${ctx.cancelling} onClick=${() => ctx.handleConsent(cn, 'allow', 30)}>${T('allow30')}<//><//>
          <//>
          <${Row}>
            <${Cell} meta>${T('decline')}<//>
            <${Desc}>${T('declineDoes', { who: cn.requested_by || cn.published_by || '' })}<//>
            <${Doors}><${Action} small row soft disabled=${ctx.cancelling} onClick=${() => ctx.handleConsent(cn, 'decline')}>${T('decline')}<//><//>
          <//>
        <//>
        <${Note}>${T('askFoot')}<//>
      <//>
    <//>`);
}

const consentId = (cn) => [cn.organism, cn.ws, cn.workflow, cn.step].join('/');

/** The daily limit of one allowed step: how many times a day it starts in the person's name. */
function limitBox(ctx, cn) {
  const value = ctx.folds.limitValue ?? '';
  const n = Number(value);
  const ok = Number.isInteger(n) && n >= 1 && n <= 100000;
  return html`
    <${Box} name=${T('limitTitle', { step: stepTitle({ description: cn.step_description, id: cn.step }) })}>
      <${Stack}>
        <${TextField} id="wp-consent-limit" type="number" size="short" label=${T('limitField')} value=${value} onInput=${v => ctx.setFold('limitValue', v)} />
        <${Note}>${T('limitDoes')}<//>
        <${Doors}>
          <${Loud} control disabled=${ctx.cancelling || !ok} onClick=${() => ctx.handleConsent(cn, 'allow', undefined, n)}>${T('limitSave')}<//>
          ${cn.per_day ? html`<${Action} small row disabled=${ctx.cancelling} onClick=${() => ctx.handleConsent(cn, 'allow', undefined, 0)}>${T('limitRemove')}<//>` : null}
          <${Action} small row soft onClick=${() => ctx.setFold('limitFor', null)}>${T('limitCancel')}<//>
        <//>
      <//>
    <//>`;
}

/** The fold "My consents": what the person allowed, declined or took back, with the way to change it. */
export function secMyConsents(ctx, num) {
  const list = ctx.consents.filter(cn => cn.current && cn.state !== 'waiting');
  if (!list.length) return null;
  const open = !!ctx.folds.consents;
  const limited = list.find(cn => cn.state === 'allowed' && consentId(cn) === ctx.folds.limitFor);
  const editLimit = (cn) => { ctx.setFold('limitValue', cn.per_day ? String(cn.per_day) : ''); ctx.setFold('limitFor', consentId(cn)); };
  return html`
    <${FoldSection} id="wp-consents" num=${num} title=${T('secMyConsents')} sub=${T('secMyConsentsSub', { n: list.length })} open=${open} onToggle=${() => ctx.setFold('consents', !open)}>
      <${List} cols="kind-name-who-doors" head=${[T('colWorkflow'), T('colStep'), T('colConsent'), '']}>
        ${list.map(cn => { const w = consentWords({ consent: cn.state, allowed_at: cn.allowed_at, expires: cn.expires }); return html`
          <${Row} key=${cn.organism + cn.ws + cn.workflow + cn.step}>
            <${Cell} meta>${loc(cn.workflow_title) || cn.workflow}<//>
            <${Desc} sub=${cn.kind === 'agent' ? T('actsAgentNamed', { agent: cn.agent || '' }) : T('actsAi')}>${stepTitle({ description: cn.step_description, id: cn.step })}<//>
            <${Cell}>${runTint(w.tone, w.word)}${cn.per_day ? html` <span>${T('limitRow', { n: cn.per_day, used: cn.used_today || 0 })}</span>` : null}<//>
            <${Doors}>
              ${cn.state === 'allowed'
                ? html`<${Action} small row onClick=${() => editLimit(cn)}>${T('limit')}<//>
                  <${Action} small row soft disabled=${ctx.cancelling} onClick=${() => ctx.handleConsent(cn, 'withdraw')}>${T('withdraw')}<//>`
                : html`<${Action} small row disabled=${ctx.cancelling} onClick=${() => ctx.handleConsent(cn, 'allow')}>${T('allow')}<//>`}
            <//>
          <//>`; })}
      <//>
      ${limited ? limitBox(ctx, limited) : null}
      <${Hint}>${T('myConsentsHint')}<//>
    <//>`;
}

const SHOWN_FIELDS = 8;
const plain = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * What a workspace workflow's question says beyond the question itself: whose workspace it is from,
 * when it moves on and to whom, and the record it is about.
 */
export function questionExtras(ctx, p) {
  const to = p.escalatesTo ? (p.escalatesTo.owner || sharedDoerWords(ctx, p.escalatesTo)) : '';
  const about = p.about?.value && typeof p.about.value === 'object' && !Array.isArray(p.about.value)
    ? Object.entries(p.about.value).filter(([k, v]) => k !== 'id' && v !== '' && v !== null && typeof v !== 'object').slice(0, SHOWN_FIELDS)
    : null;
  return html`
    ${p.organism ? html`<${Note}>${T('askedIn', { ws: (ctx.spaces.find(s => s.organism === p.organism && s.ws === p.ws)?.ws_name) || p.ws })}<//>` : null}
    ${p.escalatedFrom?.length ? html`<${Note}>${T('movedFrom', { who: p.escalatedFrom.join(', ') })}<//>` : null}
    ${p.escalatesAt && to ? html`<${Note}>${T('movesOn', { when: day(p.escalatesAt), who: to })}<//>` : null}
    ${about?.length ? html`<${Box} name=${T('aboutTitle')}><${Facts} rows=${about.map(([k, v]) => ({ k, v: plain(v) }))} /><//>`
      : p.about?.too_large ? html`<${Note}>${T('aboutLarge', { key: p.about.key })}<//>`
      : typeof p.about?.value === 'string' ? html`<${Box} name=${T('aboutTitle')}><${Note} pre>${p.about.value}<//><//>` : null}
    ${p.organism ? html`<${Note}>${T('answerInName')}<//>` : null}`;
}

/** The section "What happened": the run's own lines, oldest first, as the members read them. */
export function secEvents(ctx, run, num) {
  const events = run.events || [];
  if (!run.defSnapshot?.scope || !events.length) return null;
  const def = run.defSnapshot;
  const name = (id) => stepTitle(def.steps.find(s => s.id === id)) || id || '';
  // Who a line is about: the workspace itself, this person, a member, or a member's agent ("agent, member").
  const who = (w) => (!w ? T('ev.byWorkspace') : w === ctx.me ? T('youMember') : w.includes('#') ? w.split('#').join(', ') : w);
  // What a line's note says in words: the reason a step waits, the option that was picked, how a
  // step failed, how the run ended, the version it started on.
  const noteOf = (e) => {
    if (e.what === 'waiting-doer') return T('wait.' + e.note, { who: e.who || '' });
    if (e.what === 'run-ended') return runWord(e.note).toLowerCase();
    if (e.what === 'failed') return stepWord(e.note).toLowerCase();
    if (e.what === 'run-started') return String(e.note || '').replace(/^version\s+/, '');
    if (e.what === 'answered') {
      const step = def.steps.find(s => s.id === e.step);
      return step?.action?.question?.options?.find(o => o.id === e.note)?.label || e.note || '';
    }
    return e.note || '';
  };
  return html`
    <${PageSection} id="wp-events" num=${num} title=${T('secEvents')} count=${T('secEventsSub')}>
      <${List} cols="kind-name-desc">
        ${events.map((e, i) => html`<${Row} key=${i}>
          <${When}>${dateTime(e.at, { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}<//>
          <${Cell} meta>${who(e.who)}<//>
          <${Desc}>${T('ev.' + e.what, { step: name(e.step), note: noteOf(e) })}<//>
        <//>`)}
      <//>
      <${Hint}>${T('eventsHint')}<//>
    <//>`;
}

/** The section "Costs": what each member's AI account paid in this run, against the workflow's limit. */
export function secCosts(ctx, run, num) {
  const def = run.defSnapshot;
  if (!def?.scope) return null;
  const rows = def.steps.map(s => ({ s, rs: run.steps?.[s.id] })).filter(x => (x.rs?.costUsd || 0) > 0);
  const total = rows.reduce((n, x) => n + x.rs.costUsd, 0) + (run.signalCostUsd || 0);
  const agents = def.steps.some(s => !s.action || s.action.kind === 'agent');
  return html`
    <${PageSection} id="wp-costs" num=${num} title=${T('secCosts')} count=${typeof def.maxCostUsd === 'number' ? T('costsOfCap', { spent: money(total), cap: money(def.maxCostUsd) }) : money(total)}>
      ${rows.length ? html`<${List} cols="kind-name-desc">
        ${rows.map(x => html`<${Row} key=${x.s.id}>
          <${Cell} meta>${money(x.rs.costUsd)}<//>
          <${Cell}>${x.rs.doer?.owner === ctx.me ? T('youMember') : (x.rs.doer?.owner || '')}<//>
          <${Desc}>${T('costLine', { step: stepTitle(x.s) })}<//>
        <//>`)}
      <//>` : html`<${Note} kind="quiet">${T('costsNone')}<//>`}
      ${agents ? html`<${Hint}>${T('costsAgents')}<//>` : null}
    <//>`;
}
