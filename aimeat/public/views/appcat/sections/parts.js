/**
 * @file public/views/appcat/sections/parts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Parts" of one app's page: what the app has to do with reusable parts,
 *   in words a person who never heard of the part registry understands. Three things, in the order
 *   a person acts on them:
 *
 *   - the app's sign, when it is on: the app is ready to be read for parts, a large piece is
 *     leaving it, or another app made the same thing by hand. Each says what to tell one's own AI;
 *   - what the app uses: each part, which version, whether the copy is as taken or changed and
 *     why, and whether a newer version is offered, with the sentence that takes it;
 *   - the parts that were made from the app, and how many apps hold a copy of each. While the app
 *     is growing and no part was made from it, one quiet line says when a part is made at all.
 *
 *   The app holds a COPY of every part it uses, so nothing on this page changes the app by
 *   itself. Taking a newer version is the owner's AI's work, in chat; the page gives the sentence
 *   to say and performs no write. It is shown to the app's owner only: the facts are read from the
 *   app's source, and GET /v1/cultivar/apps/:owner/:app answers nobody else but the operator.
 * @structure meta · PartsSection({ d }) · signWords(sign, filename, owner)
 * @usage registered in views/appcat/detail.js SECTION_LOADERS and detail-groups.js (group "what")
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { h } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Box, BoxList } from '/components/Box.js';
import { HelpTip } from '/components/HelpTip.js';
import { Mark, Marks } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { PromptCard } from '/components/PromptCard.js';
import { SubHeading } from '/components/SubHeading.js';
import { getAppParts } from '/js/services/cultivar.js';
import { swallowed } from '/js/swallowed.js';
import { x, xn } from '/views/appcat/i18n.js';

const html = htm.bind(h);

export const meta = { id: 'parts', title: 'detail.parts', show: (d) => !!(d && d.app && d.isOwn) };

const STATE = {
  'as-taken': { tone: 'fine', key: 'parts.state.asTaken' },
  changed: { tone: 'attention', key: 'parts.state.changed' },
  'changed-without-reason': { tone: 'attention', key: 'parts.state.unexplained' },
};

/** The app's name as a person says it: the file name without `.html`. */
const appName = (filename) => String(filename || '').replace(/\.html?$/i, '');

/**
 * Another app as its owner says it: `owner/name.html` is "name" for an app of the same owner, and
 * "owner/name" for a colleague's app, where the owner is what tells the two apart.
 */
const otherAppName = (ref, owner) => {
  const at = String(ref || '').indexOf('/');
  const name = appName(at < 0 ? ref : ref.slice(at + 1));
  return at < 0 || ref.slice(0, at) === owner ? name : ref.slice(0, at) + '/' + name;
};

/** What the sign says and the sentence for the person's own AI; null while the app is growing. */
export function signWords(sign, filename, owner) {
  if (!sign || sign.state === 'growing') return null;
  const app = appName(filename);
  const f = sign.facts || {};
  if (sign.state === 'same-job' && f.same_job && f.same_job.length) {
    const other = f.same_job[0];
    const otherApp = otherAppName(other.app, owner);
    return {
      title: x('parts.sign.sameJobTitle'),
      // The job both apps marked in their own code, and the other app's sentence for it.
      text: x('parts.sign.sameJob', { job: other.name, what: other.what, app: otherApp }),
      prompt: x('parts.sign.sameJobPrompt', { app, other: otherApp }),
    };
  }
  if (sign.state === 'part-leaving' && f.removed) {
    const kb = String(Math.max(1, Math.round(f.removed.bytes / 1024)));
    const draft = f.removed.version === null;
    return {
      title: x('parts.sign.leavingTitle'),
      text: draft
        ? x('parts.sign.leavingDraft', { kb, from: String(f.removed.from_version) })
        : x('parts.sign.leaving', { kb, version: String(f.removed.version), from: String(f.removed.from_version) }),
      prompt: x('parts.sign.leavingPrompt', { app, from: String(f.removed.from_version) }),
    };
  }
  if (sign.state === 'settled') {
    return {
      title: x('parts.sign.settledTitle'),
      text: x('parts.sign.settled', { weeks: String(f.weeks_used), of: String(f.of_weeks) }),
      prompt: x('parts.sign.prompt', { app }),
    };
  }
  return null;
}

/** One part the app holds a copy of. */
function HeldPart({ row, filename }) {
  const state = STATE[row.state] || STATE.changed;
  const version = row.taken.version === null ? x('parts.versionUnknown') : x('parts.version', { n: String(row.taken.version) });
  const up = row.update;
  return html`
    <${Box} name=${row.part}
      marks=${html`<${Marks}><${Mark}>${version}<//><${Mark} kind="status" tone=${state.tone}>${x(state.key)}<//></${Marks}>`}>
      ${row.job ? html`<${Note} kind="hint" size="small">${row.job}<//>` : null}
      ${!row.known ? html`<${Note} kind="quiet" size="small">${x('parts.unknown')}<//>` : null}
      ${row.state === 'changed' && row.why ? html`<${Note} kind="hint" size="small">${x('parts.why', { why: row.why })}<//>` : null}
      ${row.state === 'changed-without-reason' ? html`<${Note} kind="state" tone="attention">${x('parts.unexplainedHint')}<//>` : null}
      ${row.retired ? html`<${Note} kind="quiet" size="small">${x('parts.retired')}<//>` : null}
      ${up ? html`
        <${Note} kind="state" tone=${up.urgent ? 'attention' : 'fine'}>
          ${x('parts.updateOffered', { n: String(up.version) })}${' '}
          ${up.keeps ? (up.keeps.passed === up.keeps.of
            ? x('parts.updateKeepsAll', { of: String(up.keeps.of) })
            : x('parts.updateKeeps', { passed: String(up.keeps.passed), of: String(up.keeps.of) })) : ''}
          ${up.urgent ? html` ${x('parts.urgent', { why: up.urgent })}` : null}
        <//>
        <${PromptCard} label=${x('parts.updatePromptLabel')} showPrompt
          prompt=${x('parts.updatePrompt', { part: row.part, app: appName(filename) })} />` : null}
    <//>`;
}

export default function PartsSection({ d }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const owner = d.owner || '';
  const filename = d.filename || '';

  const load = useCallback(() => {
    if (!owner || !filename) return;
    getAppParts(owner, filename)
      .then((r) => { setData((r && r.data) || null); setFailed(false); })
      .catch((err) => { swallowed('appcat parts: load', err); setFailed(true); });
  }, [owner, filename]);
  useEffect(() => { load(); }, [load, d.versionsTick]);
  // A publish changes what the app holds; the page hears of it over the live stream.
  useEffect(() => onLiveUpdate(['apps'], () => load()), [load]);

  // The question mark opens the concept's full explanation: what a part is, when one is made, how it differs from a library.
  const lead = html`<${Note} kind="lead" chapter>${x('parts.lead')} <${HelpTip} term="concept.cultivar" label=${x('detail.parts')} /><//>`;
  if (failed) return html`${lead}<${Note} kind="quiet" size="small" role="alert">${x('parts.loadFailed')}<//>`;
  if (!data) return html`${lead}<${Note} kind="loading" />`;

  const sign = signWords(data.sign, filename, owner);
  const holds = data.holds || [];
  const harvested = data.harvested || [];
  return html`
    ${lead}
    ${sign ? html`
      <${Note} kind="aside" tone="suggestion" chapter>
        <b>${sign.title}</b> ${sign.text}
      <//>
      <${PromptCard} label=${x('parts.sign.promptLabel')} showPrompt prompt=${sign.prompt} />` : null}

    <${SubHeading} level=${3}>${x('parts.usesTitle')}<//>
    ${holds.length
      ? html`<${BoxList} apart>${holds.map((row) => html`<${HeldPart} key=${row.part} row=${row} filename=${filename} />`)}<//>`
      : html`<${Note} kind="quiet" size="small">${x('parts.usesNone')}<//>`}

    <${SubHeading} level=${3}>${x('parts.harvestedTitle')}<//>
    ${harvested.length
      ? html`<${BoxList} apart>${harvested.map((p) => html`
          <${Box} key=${p.part} name=${p.part}
            marks=${html`<${Marks}><${Mark}>${x('parts.use.' + p.use)}<//><${Mark} tone="dim">${xn('parts.heldBy', p.held_by_apps)}<//></${Marks}>`}>
            <${Note} kind="hint" size="small">${p.job}<//>
          <//>`)}<//>`
      // While the app is growing, the same line says when a part is made from an app at all.
      : html`<${Note} kind="quiet" size="small">${x('parts.harvestedNone')}${sign ? '' : ' ' + x('parts.sign.growing')}<//>`}`;
}
