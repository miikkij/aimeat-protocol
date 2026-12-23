/**
 * @file public/views/profile/capabilities/rows.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One provider's row on the Capabilities page and what opens under it. The row: the
 *   provider (an AI function, an extension, an app, an agent, or a hand-added capability) with its
 *   version, its marks (whose it is, what kind, hidden, priced, its state, how often it was used) and
 *   what it does, in the body's letters; a press anywhere on the row opens it and a second press
 *   closes it, and several rows stay open at once. Opened, in two parts. For people: how it is used,
 *   with the copy for one's AI (and, on one's own AI function, the prompt to change it with one's
 *   AI), what it can do, who can use it, uses, trust with the vouch door, where it is managed, and an
 *   AI function's own facts (function-facts.js). Technical details, folded until opened: the id, every
 *   member's input and output with its try door, the try panel, what the agent reads, how uses are
 *   counted, the webhook. An own entry that is public and published (or waiting for review) offers
 *   "Hide from agents"; any other own entry, a public draft included, offers "Show to agents", which
 *   publishes it. A hand-added entry and one's own AI function can be removed.
 * @structure marksOf · providerRow · providerOpen · technical
 * @usage import { providerRow } from './rows.js';
 * @version-history
 *   v2.2.1 -- 2026-12-23 -- A shipped AI function's name, summary and "when to use" are shown in the page's
 *     language (js/services/seeded-text.js).
 *   v2.2.0 -- 2026-12-12 -- An opened row with one member shows what it handles as a table (each
 *     field, its kind of data, required, personal, its description) with an AI function's data map,
 *     and an AI function shows how it works as a lane diagram (how-it-works.js).
 *   v2.1.0 -- 2026-12-12 -- "Who can use it" shows a price only when there is one (no "free" beside
 *     an AI function whose runs cost a model call); "Uses" says how often, and the failed uses move to
 *     the technical details, for the owner only.
 *   v2.0.0 -- 2026-12-12 -- A row for people: the marks stand as tags in their own line (they had
 *     wrapped mid-phrase as one grey line), the summary under the name in full width, and the "For
 *     the agent" column, the Open and the Close buttons go: a press on the row opens and closes it,
 *     several at once. Opened, what a person needs comes first in plain words, and the id, the input
 *     and output, the try panel and the agent's text are under "Technical details", folded. One's own
 *     AI function offers the prompt to change it with one's AI, and can be removed.
 *   v1.20.0 -- 2026-12-12 -- An opened AI function adds its level, who pays, where the data goes, in
 *     whose name it runs and who it is shared with (function-facts.js; AI functions phase 3).
 *   v1.19.1 -- 2026-11-28 -- A group's text for the agent copies under common.copyForAi ("Copy the
 *     prompt for your AI"), the one name of a prompt copy.
 *   v1.19.0 -- 2026-11-27 -- A rejected entry of the person's own has the warn rail and says so on its
 *     coral line. The opened row's "For the agent" shows the id the agent calls, not an MCP tool call,
 *     and a discovery-only entry says how it is used in the page's words (capspage.usageWords.*): the
 *     entry's `usage`, written for an AI, stays in the copied text. A status or type the page has no
 *     word for shows the server's value, not the locale key.
 *   v1.18.0 -- 2026-11-08 -- A public draft offers "Show to agents" instead of "Hide from agents": it was
 *     public in name only, and the row had no way to publish it (shownToAgents, publish.js).
 *   v1.17.0 -- 2026-09-26 -- On the component kit (page group G7): a provider's row, its members and its opened panel are the List (the status dot and the version tag are the Name's, the member ids the words' line, the id form and its call line a typewriter cell), the try panel the Box's copy tone with the TextArea and the tall Code block, the facts the Facts (the copy inside a value the Action's link tone, main's crumb link). The file writes no class.
 *   v1.16.0 -- 2026-09-26 -- An opened provider's members are the Listing (listing, listing-row, the id as the name with its state as the line under it, the words cell, the figure cell, the doors), a unification: the look most tabs use.
 *   v1.15.0 -- 2026-09-26 -- A try's answer is the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   v1.14.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.13.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.12.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.11.0 -- 2026-09-25 -- The dot before a provider's name is the Status dot (.status-dot, active or inactive), a unification.
 *   v1.10.0 -- 2026-09-25 -- An opened provider's facts are the Facts (facts, facts-k, facts-v), a unification: the look most tabs use.
 *   v1.9.0 -- 2026-09-25 -- A provider's row is the Listing (listing-row and its name, words and doors cells, the open panel), a unification: the look most tabs use. The column for the agent keeps its typewriter face on a span inside a plain cell.
 *   v1.8.0 -- 2026-09-25 -- A framed box around one thing is the Object box (.poster-box; on a grey ground its copy tone), in the tone its look already was (Jouni's decision "Object box", a unification).
 *   v1.7.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.6.0 -- 2026-09-25 -- Code inside a sentence or a value line is the code-inline cut of the Code block (UI consolidation phase 5, a unification).
 *   v1.5.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v1.4.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.3.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.2.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v1.1.0 -- 2026-09-13 -- Compose catalogue detail frames from poster.css.
 *   v1.0.0 — 2026-09-03 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { Action, Actions, Chevron } from '/components/Action.js';
import { Code, Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { FoldRow } from '/components/Folds.js';
import { Space } from '/components/Layout.js';
import { TextArea } from '/components/TextField.js';
import { List, Row, Name, Desc, Num, Doors, Panel } from '/components/List.js';
import { functionText } from '/js/services/seeded-text.js';
import { x, shownName, shownSummary, ownerName, authWord, costWord, memberSummary, agentTextFor, schemaWords, callsWord, vouchesWord, statusWord, typeWord, openTab, functionEditPrompt, shortText, rowAnchor } from './frame.js';
import { shownToAgents } from './publish.js';
import { functionFacts } from './function-facts.js';
import { dataTable, functionFlow } from './how-it-works.js';

/** Whose it is, in the page's words: yours, the node's own, or another person's. */
const ownerWord = (g) => (g.own ? x('own') : ownerName(g.ownerGhii) === 'system' ? x('ownedBySystem') : x('ownedBy', { owner: ownerName(g.ownerGhii) }));

/** The marks of a row, each a tag of its own so that none breaks mid-phrase. */
function marksOf(g) {
  const marks = [ownerWord(g)];
  if (g.shelf === 'ext') marks.push(x('actionsN', { n: g.members.length }));
  else if (g.shelf === 'app') marks.push(x('toolsN', { n: g.members.length }));
  else if (g.shelf === 'agent') marks.push(x('offersN', { n: g.members.length }));
  // On the AI functions shelf the shelf names the kind.
  else if (g.shelf !== 'fn') marks.push(typeWord(g.type));
  if (g.priced) marks.push(x('priced'));
  if (g.visibility !== 'public') marks.push(x('hidden'));
  // A rejected entry of the person's own says so on its coral line instead (providerRow).
  if (g.status !== 'active' && !(g.own && g.status === 'rejected')) marks.push(statusWord(g.status));
  marks.push(g.calls ? callsWord(g.calls) : x('callsNone'));
  return marks;
}

const idForm = (g) => (g.shelf === 'ext' ? `ext:${g.name}:<${x('actionWord')}>` : g.shelf === 'app' ? `app-tool:${g.name}:<${x('toolWord')}>` : g.shelf === 'agent' ? `offering:${g.name}:<${x('offerWord')}>` : g.members[0]?.id || '');

export function providerRow(ctx, g) {
  const open = !!ctx.expanded[g.key];
  // What needs the person: an entry of their own the operator rejected, which no agent finds.
  const rejected = g.own && g.status === 'rejected';
  return html`
    <${Row} key=${g.key} id=${rowAnchor(g.key)} open=${open} onToggle=${() => ctx.toggle(g)} rail=${rejected ? 'warn' : undefined}>
      <${Name} dot=${g.status === 'active' ? 'active' : 'inactive'} tag=${g.version && g.shelf === 'ext' ? 'v' + g.version : null}
        end=${html`<${Chevron} down=${open} />`} desc=${open ? shownSummary(g) : shortText(shownSummary(g))} marks=${marksOf(g)}
        attention=${rejected} note=${rejected ? x('rejectedNote') : undefined}>${shownName(g)}<//>
      ${open ? providerOpen(ctx, g) : null}
    <//>`;
}

/** The kind of a row for the words that say how it is used. */
const kindOf = (g) => (g.shelf === 'other' ? 'other' : g.shelf);

function providerOpen(ctx, g) {
  const first = g.members[0];
  const sourceTab = g.shelf === 'ext' ? 'extensions' : g.shelf === 'app' ? 'apps' : g.shelf === 'agent' ? 'agents' : null;
  const agentText = agentTextFor(g, ctx.details);
  const ownFn = g.own && g.type === 'ai-function';
  const toggleVouch = () => ctx.vouch(g);
  const how = html`
    <${Box} name=${x('howK')} doors=${html`
      <${Action} small copy=${agentText} copiedLabel=${x('copied')} onCopied=${() => ctx.showToast?.(x('copiedToast', { name: shownName(g) }))}>${t('common.copyForAi')}<//>
      ${ownFn ? html`<${Action} small soft copy=${functionEditPrompt(g)} copiedLabel=${x('copied')} onCopied=${() => ctx.showToast?.(x('editCopiedToast'))}>${x('editWithAi')}<//>` : null}`}>
      <${Note} kind="lead">${x('how.' + kindOf(g), { name: shownName(g) })}<//>
      ${ownFn ? html`<${Note} kind="lead">${x('how.fnOwn')}<//>` : null}
    <//>`;
  const doors = g.own ? html`
    <${Action} small soft onClick=${() => ctx.setVisibility(g, shownToAgents(g) ? 'private' : 'public')}>${shownToAgents(g) ? x('hideFromAgents') : x('showToAgents')}<//>
    ${g.type === 'manual' || g.type === 'ai-function' ? html`<${Action} small soft onClick=${() => ctx.remove(g)}>${x('remove')}<//>` : null}` : null;
  const many = g.members.length > 1;
  // When to use it, as its author wrote it: the answer to "what would I use this for".
  const when = first ? (ctx.details[first.id]?.whenToUse || first.whenToUse || '') : '';
  return html`
    <${Panel} doors=${doors}>
      ${how}
      <${Facts} rows=${[
        when && { k: x('whenK'), v: functionText(first.id, 'situation', when) },
        many && { k: x('membersK'), v: g.members.map((c) => c.member || c.id).join(', ') },
        // A price only when it has one: an AI function costs a model call whoever pays, which its own Cost row says.
        { k: x('whoMayCall'), v: first ? `${authWord(first)}${g.priced ? ` · ${costWord(first)}` : ''}` : '', sub: g.priced ? x('whoMayCallSub') : undefined },
        // How often it was used; how many of those failed is the maker's to read, in the technical details.
        { k: x('calls'), v: g.calls ? callsWord(g.calls) : x('callsNone') },
        { k: x('trust'), v: `${g.vouches ? vouchesWord(g.vouches) : x('noVouches')} · ${g.members.some((c) => c.trust?.operatorReviewed) ? x('reviewed') : x('notReviewed')}`,
          sub: html`${x('trustSub')}${!g.own && first ? html` · <${Action} tone="more" onClick=${toggleVouch}>${g.members.some((c) => ctx.vouched[c.id]) ? x('unvouch') : x('vouch')}<//>` : null}` },
        ...(g.type === 'ai-function' && first ? functionFacts(g, ctx.details[first.id]) : []),
        sourceTab && { k: x('sourceK'), v: html`<${Action} tone="more" onClick=${() => openTab(sourceTab)}>${x('sourceLink.' + g.shelf, { name: g.name })}<//>`, sub: x('sourceSub.' + g.shelf) },
      ]} />
      ${dataTable(ctx, g)}
      ${g.type === 'ai-function' && first ? functionFlow(g, ctx.details[first.id]) : null}
      <${Space} above="large">
        <${FoldRow} kind="toggle" name=${x('techK')} right=${x('techSub')} open=${!!ctx.tech[g.key]} onToggle=${() => ctx.toggleTech(g)} />
      <//>
      ${ctx.tech[g.key] ? technical(ctx, g, agentText) : null}
    <//>`;
}

/** Technical details: the id, each member's input and output with its try door, what the agent reads, how uses count. */
function technical(ctx, g, agentText) {
  const test = ctx.test && ctx.test.key === g.key ? ctx.test : null;
  const first = g.members[0];
  const copyAgent = html`<${Action} tone="link" copy=${agentText} copiedLabel=${x('copied')}>${t('common.copyForAi')}<//>`;
  const ioOf = (c) => `${x('inputOut', { input: schemaWords(ctx.details[c.id]?.inputSchema || c.inputSchema) || x('nothing'), output: schemaWords(ctx.details[c.id]?.outputSchema || c.outputSchema) || x('json') })}${c.cost ? ` · ${costWord(c)}` : ''}`;
  const tryDoor = (c) => (c.callable
    ? html`<${Action} small soft onClick=${() => ctx.toggleTest(g, c)}>${test && test.id === c.id ? x('close') : x('try')}<//>`
    : html`<${Note} kind="meta" inline>${x('discoveryOnly')}<//>`);
  // One member: its input and output and its try door are facts, so the id is not listed twice.
  const single = g.members.length === 1;
  const member = (c) => {
    const words = memberSummary(g, c) || x('sameAsProvider');
    const io = ioOf(c);
    return html`
      <${Row} key=${c.id}>
        <${Name} code meta=${c.status !== 'active' ? statusWord(c.status) : null}>${c.id}<//>
        <${Desc} sub=${io}>${words}<//>
        <${Num}>${callsWord(c.stats?.totalInvocations || 0)}<//>
        <${Doors}>${tryDoor(c)}<//>
      <//>`;
  };
  return html`
    <${Facts} rows=${[
      { k: single ? x('idK') : x('idsK'), v: idForm(g), mono: true },
      single && first && { k: x('ioK'), v: ioOf(first), sub: tryDoor(first) },
      g.callable
        ? { k: x('forAgent'), v: x('forAgentSub', { id: first?.id || '' }), sub: copyAgent }
        : { k: x('forAgent'), v: x('usageWords.' + (g.shelf === 'app' || g.shelf === 'agent' ? g.shelf : 'other')), sub: html`${x('discoveryOnlySub')} · ${copyAgent}` },
      g.own && g.errors && { k: x('failedK'), v: x('failedV', { n: g.errors, total: g.calls }) },
      { k: x('countingK'), v: ctx.policy?.call_counting ? x('callsCounted') : x('callsProxyOnly') },
      g.type === 'manual' && first && { k: x('webhook'), v: ctx.details[first.id]?.webhookUrl || first.webhookUrl || x('webhookNone'), sub: x('webhookSub') },
    ]} />
    ${single ? null : html`<${List} cols="id-desc-n-doors" apart>${g.members.map(member)}<//>`}
    ${test ? html`
      <${Box} tone="copy">
        <${Label} block>${x('tryTitle', { id: test.id })}<//>
        <${TextArea} rows=${3} value=${test.input} onInput=${(v) => ctx.setTestInput(v)} ariaLabel=${x('tryTitle', { id: test.id })} />
        <${Actions}><${Action} small disabled=${test.running} onClick=${() => ctx.runTest()}>${x('run')}<//><${Note} inline>${x('tryHint')}${test.elapsed ? ` · ${test.elapsed} ms` : ''}<//><//>
        ${test.result ? html`<${Label} block>${test.result.ok ? x('tryOk') : x('tryFail')}<//><${Code} block tall>${test.result.text}<//>` : null}
      <//>` : null}`;
}

export const loadingRow = () => html`<${List} loading=${t('common.loading')} />`;
