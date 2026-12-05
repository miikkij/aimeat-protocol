/**
 * @file public/views/profile/workflows/who.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form's section "Who does which step" for a workspace workflow: one row per step
 *   with the step, the member who does it (and, for a question, the member it moves on to), and
 *   what that choice means in words: who is asked for a consent, whose AI account pays, who gets
 *   the question. Under the rows, what publishing will ask of whom. The section stands first in
 *   the form, so naming the doers is the first thing a person does with a workflow or a template,
 *   never a field inside a step.
 * @structure whoSection(ctx, f, num) · consentCount(ctx, f)
 * @usage import { whoSection } from './who.js';
 * @version-history
 *   v1.1.0 -- 2026-12-05 -- A question's doer, and whom it moves on to, may be a group of the organism; the choice says that every member of the group in the workspace gets the question and the first answer decides.
 *   v1.0.0 -- 2026-12-05 -- Initial: the doers move out of each step's fold into a section of their own.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { PageSection } from '/components/PageSection.js';
import { Fields } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Stack, Beside, Split } from '/components/Layout.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Label } from '/components/Mark.js';
import { agentLabel } from '/js/services/agents.js';
import { c, stepTitle } from './frame.js';
import { T, teamKindWords, groupName } from './team.js';

const isHuman = (s) => s.action?.kind === 'human-input';
const isAi = (s) => s.action?.kind === 'ai';

/** What naming this doer means, in a sentence: who is asked, who pays, who gets the question. */
function meaning(ctx, s) {
  const who = s.by?.owner;
  const mine = !!who && who === ctx.me;
  if (isHuman(s)) {
    const to = s.action.escalate?.to;
    const moves = to?.owner ? T('means.escalate', { hours: Math.round((s.action.escalate.after_min || 2880) / 60), to: to.owner })
      : to?.group ? T('means.escalateGroup', { hours: Math.round((s.action.escalate.after_min || 2880) / 60), group: groupName(ctx, to.group) }) : '';
    const first = s.by?.group ? T('means.group', { group: groupName(ctx, s.by.group) })
      : s.by?.role ? T('means.role', { role: T('role.' + s.by.role) })
        : !who ? '' : mine ? T('means.humanMine') : T('means.human', { who });
    if (!first) return T('means.none');
    return moves ? `${first} ${moves}` : first;
  }
  if (!who) return T('means.none');
  if (isAi(s)) return mine ? T('means.aiMine') : T('means.ai', { who });
  return mine ? T('means.agentMine', { agent: s.agent || T('means.anAgent') }) : T('means.agent', { who, agent: s.agent || T('means.anAgent') });
}

/** The consents a publish will ask: how many, of whom, and how many the publisher gives by publishing. */
export function consentCount(ctx, f) {
  const needs = f.steps.filter(s => !isHuman(s) && s.by?.owner);
  const others = needs.filter(s => s.by.owner !== ctx.me);
  return { asked: others.length, members: [...new Set(others.map(s => s.by.owner))], own: needs.length - others.length, questions: f.steps.filter(isHuman).length };
}

function row(ctx, f, s, i) {
  const setStep = (patch) => ctx.setForm({ ...f, steps: f.steps.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const members = ctx.team?.members?.length ? ctx.team.members : [ctx.me].filter(Boolean);
  const human = isHuman(s);
  // A question may go to one member, to a group of the organism or to a role; an agent's step and a
  // model's step name one member, whose consent and whose AI account they need.
  const groups = human ? (ctx.team?.groups || []) : [];
  const groupOptions = groups.map(g => ['group:' + g.id, T('groupOption', { group: g.name, n: (g.members || []).length })]);
  const doerOf = (v) => (v.startsWith('group:') ? { group: v.slice(6) } : v.startsWith('role:') ? { role: v.slice(5) } : v ? { owner: v } : null);
  const valueOf = (by) => by?.owner || (by?.group ? 'group:' + by.group : by?.role ? 'role:' + by.role : '');
  const value = valueOf(s.by);
  const options = [...members.map(m => [m, m === ctx.me ? T('memberYou', { name: m }) : m]), ...groupOptions,
    ...(human ? [['role:admin', T('role.admin')], ['role:member', T('role.member')]] : [])];
  const pick = (v) => setStep({ by: doerOf(v) });
  const esc = human ? s.action.escalate : null;
  const movesTo = esc?.to?.owner || esc?.to?.group;
  // A question moves on only when a member or a group is named for it; choosing nobody takes the rule away.
  const setEscalate = (patch) => {
    const next = { after_min: esc?.after_min || 2880, to: esc?.to || {}, ...patch };
    const rest = { ...s.action };
    delete rest.escalate;
    setStep({ action: next.to?.owner || next.to?.group ? { ...rest, escalate: next } : rest });
  };
  const agentStep = !s.action;
  const label = human ? T('fAnswers') : isAi(s) ? T('fWhoseAi') : T('fDoerOf', { n: i + 1 });
  return html`
    <${Split} key=${i} above=${i ? 'medium' : 'none'}>
      <${Beside} wide side=${html`<${Note}>${meaning(ctx, s)}<//>`}>
        <${Fields} cols=${2}>
          <${Stack}>
            <${Label} block>${String(i + 1).padStart(2, '0')} · ${stepTitle({ description: s.description, id: s.id }) || s.id || c('newStep')}<//>
            <${Note} kind="quiet">${teamKindWords(s)}<//>
          <//>
          <${Stack} gap="medium">
            <${Select} id=${'wp-s-doer-' + i} label=${label} value=${value} placeholder=${T('pickDoer')} options=${options} onChange=${pick} />
            ${agentStep && s.by?.owner && s.by.owner !== ctx.me ? html`
              <${TextField} id=${'wp-s-agentname-' + i} code label=${T('fAgentOf', { who: s.by.owner })} hint=${T('fAgentOfHint')} value=${s.agent} onInput=${v => setStep({ agent: v, offer: '' })} placeholder="laskubotti" />` : null}
            ${agentStep && s.by?.owner === ctx.me ? html`
              <${Select} id=${'wp-s-myagent-' + i} label=${c('fAgent')} value=${s.agent} placeholder=${c('pickAgent')}
                options=${ctx.agents.map(a => [a.name, agentLabel(a)])} onChange=${v => { setStep({ agent: v, offer: '' }); ctx.loadOffers(v); }} />` : null}
            ${human && value ? html`
              <${Select} id=${'wp-s-esc-' + i} label=${T('fEscalateTo')} value=${valueOf(esc?.to)} placeholder=${T('noEscalate')}
                options=${[...members.filter(m => m !== s.by?.owner).map(m => [m, m]), ...groupOptions.filter(([v]) => v !== value)]}
                onChange=${v => setEscalate({ to: doerOf(v) || {} })} />` : null}
            ${human && movesTo ? html`
              <${TextField} type="number" size="short" min="1" label=${T('fEscalateAfter')} value=${Math.round((esc.after_min || 2880) / 60)} onInput=${v => setEscalate({ after_min: Math.max(1, Number(v) || 48) * 60 })} />` : null}
          <//>
        <//>
      <//>
    <//>`;
}

/** The section: a row per step, then what publishing asks of whom. */
export function whoSection(ctx, f, num) {
  const n = consentCount(ctx, f);
  const before = [
    n.asked ? T('beforeAsked', { n: n.asked, members: n.members.join(', ') }) : T('beforeNoneAsked'),
    n.own ? T('beforeOwn', { n: n.own }) : '',
    n.questions ? T('beforeQuestions', { n: n.questions }) : '',
  ].filter(Boolean).join(' ');
  return html`
    <${PageSection} id="wp-who" num=${num} title=${T('secWho')} count=${f.steps.length ? T('whoCount', { n: f.steps.length }) : ''} first>
      <${Beside} wide side=${html`<${Note}>${T('means.owner')}<//>`}>
        <${Fields} cols=${2}>
          <${Stack}>
            <${Label} block>${T('ownerTitle')}<//>
            <${Note} kind="quiet">${T('ownerKind')}<//>
          <//>
          <${Select} id="wp-f-owner" label=${T('fOwner')} value=${f.owner || ''} placeholder=${T('ownerDefault')}
            options=${(ctx.team?.members?.length ? ctx.team.members : [ctx.me].filter(Boolean)).map(m => [m, m === ctx.me ? T('memberYou', { name: m }) : m])}
            onChange=${v => ctx.setForm({ ...f, owner: v })} />
        <//>
      <//>
      <${Split}><${Note}>${T('whoLead')}<//><//>
      ${f.steps.map((s, i) => row(ctx, f, s, i))}
      ${!f.steps.length ? html`<${Note} kind="quiet">${c('noStepsYet')}<//>` : html`
        <${Box} name=${T('beforePublish')}><${Note}>${before} ${T('beforeNothingStarts')}<//><//>`}
    <//>`;
}
