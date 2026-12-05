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
import { T, teamKindWords } from './team.js';

const isHuman = (s) => s.action?.kind === 'human-input';
const isAi = (s) => s.action?.kind === 'ai';

/** What naming this doer means, in a sentence: who is asked, who pays, who gets the question. */
function meaning(ctx, s) {
  const who = s.by?.owner;
  const mine = !!who && who === ctx.me;
  if (isHuman(s)) {
    if (s.by?.role) return T('means.role', { role: T('role.' + s.by.role) });
    if (!who) return T('means.none');
    const esc = s.action.escalate?.to?.owner;
    const first = mine ? T('means.humanMine') : T('means.human', { who });
    return esc ? `${first} ${T('means.escalate', { hours: Math.round((s.action.escalate.after_min || 2880) / 60), to: esc })}` : first;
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
  const value = s.by?.owner || (s.by?.role ? 'role:' + s.by.role : '');
  const options = [...members.map(m => [m, m === ctx.me ? T('memberYou', { name: m }) : m]), ...(human ? [['role:admin', T('role.admin')], ['role:member', T('role.member')]] : [])];
  const pick = (v) => setStep({ by: v.startsWith('role:') ? { role: v.slice(5) } : v ? { owner: v } : null });
  const esc = human ? s.action.escalate : null;
  // A question moves on only when a member is named for it; choosing nobody takes the rule away.
  const setEscalate = (patch) => {
    const next = { after_min: esc?.after_min || 2880, to: esc?.to || {}, ...patch };
    const rest = { ...s.action };
    delete rest.escalate;
    setStep({ action: next.to?.owner ? { ...rest, escalate: next } : rest });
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
            ${human && s.by?.owner ? html`
              <${Select} id=${'wp-s-esc-' + i} label=${T('fEscalateTo')} value=${esc?.to?.owner || ''} placeholder=${T('noEscalate')}
                options=${[['', T('noEscalate')], ...members.filter(m => m !== s.by?.owner).map(m => [m, m])]} onChange=${v => setEscalate({ to: v ? { owner: v } : {} })} />` : null}
            ${human && esc?.to?.owner ? html`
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
      <${Note}>${T('whoLead')}<//>
      ${f.steps.map((s, i) => row(ctx, f, s, i))}
      ${!f.steps.length ? html`<${Note} kind="quiet">${c('noStepsYet')}<//>` : html`
        <${Box} name=${T('beforePublish')}><${Note}>${before} ${T('beforeNothingStarts')}<//><//>`}
    <//>`;
}
