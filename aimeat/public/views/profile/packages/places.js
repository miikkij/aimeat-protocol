/**
 * @file public/views/profile/packages/places.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package that brings a shared place and a workspace. Before the install, in Get apps
 *   (appcat/get-list.js, get-page.js, since the Packages page redesign put new packages there): what the
 *   package will make (the place, its workspace, the workspace's lists and how many example rows each
 *   gets) on its card and its page, and the name of the person's place in the install's question.
 *   After it, on the Packages page: a row among the installed ones for what was made, where to open it,
 *   how many rows are still examples and how many are the person's own, the sentence to say to one's AI
 *   so the examples become their own details, and what a removal would take away and what would stay.
 *
 *   The facts are the server's: `places` on a package (GET /v1/packages/tab and GET
 *   /v1/package-catalogue) and `sets` on GET /v1/packages/tab (services/install-set/set-examples.ts,
 *   set-view.ts), the same a person's AI reads with aimeat_package_get and aimeat_package_instances.
 *   Composed from List, Facts, Note and Action; writes no class.
 * @structure placeMarks · placesBlock · placeNameField · setRow · removalWords · fillPrompt
 * @usage import { placeMarks, placesBlock, setRow } from './places.js';
 * @version-history
 *   2026-12-23 — An installed set fetched from another server names its author and that server; it said the
 *     package was no longer on offer.
 *   v1.1.1 — 2026-12-23 — The package's title is shown in the page's language (js/services/seeded-text.js).
 *   v1.1.0 — 2026-12-06 — Before the install the words are in Get apps, where new packages are got now:
 *     placeNameField is the name field of the install's question there, without a button of its own.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn, getLocale } from '/js/i18n.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Facts, FactLine } from '/components/Facts.js';
import { TextField } from '/components/TextField.js';
import { Row, Name, Desc, Who, Doors, Panel } from '/components/List.js';
import { packageText } from '/js/services/seeded-text.js';
import { x, dateWord } from './frame.js';
import { sourceHost } from './capabilities.js';

const p = (key, vars) => x('place.' + key, vars);
/** A count with its noun, in the page's language ("1 example row", "4 example rows"): `<key>_one` beside `<key>`. */
const countOf = (key, n) => tn('pkpage.place.' + key, n);
/** A space's name as the reader's language has it, when the workspace names one; else its own name. */
const spaceName = (s) => s.labels?.[String(getLocale()).slice(0, 2)] || s.labels?.en || s.name;
const workspacesOf = (places) => (places || []).flatMap((pl) => pl.workspaces || []);
const exampleRowsOf = (places) => workspacesOf(places).reduce((n, w) => n + (w.example_rows || 0), 0);

/** The tags under an offer's description: a shared place, a workspace, how many example rows. */
export function placeMarks(places) {
  if (!places?.length) return [];
  const ws = workspacesOf(places).length;
  const rows = exampleRowsOf(places);
  return [
    places.length === 1 ? p('markPlace') : p('markPlaces', { n: places.length }),
    ws === 1 ? p('markWorkspace') : p('markWorkspaces', { n: ws }),
    rows ? countOf('exampleRows', rows) : '',
  ].filter(Boolean);
}

/** One workspace's lists on one line: "Services and prices (4 example rows) · Customers (3 example rows) · Notes". */
const spacesLine = (ws) => (ws.spaces || []).map((s) => `${spaceName(s)}${s.example_rows ? ` (${countOf('exampleRows', s.example_rows)})` : ''}`).join(' · ');

/**
 * What the install will make, as the facts rows of an opened offer: each place the person will own,
 * its workspaces and their lists. Empty for a package that makes no place.
 */
export function placesBlock(places) {
  if (!places?.length) return [];
  return [{
    k: p('makesK'),
    v: places.map((pl) => html`
      <${FactLine} key=${pl.key} sub=${pl.description || undefined}>${p('makesPlace', { name: pl.name })}<//>
      ${(pl.workspaces || []).map((w) => html`<${FactLine} key=${pl.key + '/' + w.key} sub=${spacesLine(w)}>${p('makesWorkspace', { name: w.name })}<//>`)}`),
    sub: p('makesSub'),
  }];
}

/**
 * The field a new place is named in, in the install's question in Get apps (appcat/get-page.js): the
 * name is the person's, the package's own name is the default.
 */
export function placeNameField(place, value, onInput) {
  return html`<${TextField} box value=${value} placeholder=${p('namePlaceholder', { name: place.name })} ariaLabel=${p('nameK')}
    onInput=${onInput} />`;
}

/** What the person says to their AI, and the fuller prompt the copy button gives. */
const placeNames = (s) => s.places.filter((pl) => pl.exists).map((pl) => `"${pl.name}"`).join(', ');
const sayLine = (s) => p('say', { place: placeNames(s) });
export const fillPrompt = (s) => [
  `On this AIMEAT, use the skill aimeat-package-fill (aimeat_skill_get).`,
  `The package "${s.name}" made my shared place ${placeNames(s)} and put example rows in it.`,
  'Replace the example rows with my own details: ask me for them one list at a time, use what you already know about my business, and never invent a detail.',
  `The install is listed by aimeat_package_instances under sets, set_id "${s.set_id}".`,
].join('\n');

/** What a removal takes away and what stays, in the page's language, from the plan the server made. */
export function removalWords(s) {
  const r = s.removal;
  const goes = [
    r.packages ? countOf('removePackages', r.packages) : '',
    r.example_rows ? countOf('exampleRows', r.example_rows) : '',
    r.workspaces.length ? p(r.workspaces.length === 1 ? 'removeWorkspace' : 'removeWorkspaces', { names: r.workspaces.map((w) => `"${w.name}"`).join(', ') }) : '',
    r.places.length ? p(r.places.length === 1 ? 'removePlace' : 'removePlaces', { names: r.places.map((pl) => `"${pl.name}"`).join(', ') }) : '',
  ].filter(Boolean);
  const stays = r.kept.filter((k) => !k.workspace).map((k) => {
    if (k.why === 'own_content') {
      const what = [k.own_rows ? countOf('ownRows', k.own_rows) : '', k.own_records ? countOf('ownRecords', k.own_records) : ''].filter(Boolean).join(', ');
      return what ? p('keptOwn', { place: k.place, what }) : p('keptChanged', { place: k.place });
    }
    return p(k.why === 'other_members' ? 'keptMembers' : k.why === 'other_install' ? 'keptInstall' : 'keptWorkspaces', { place: k.place });
  });
  return {
    goes: goes.length ? p('removeTakes', { list: goes.join(', ') }) : p('removeNothing'),
    stays: stays.length ? `${stays.join(' ')} ${p('keptThen')}` : '',
  };
}

/** The install's state in a few words, for the row and the panel. */
function fillWords(s) {
  if (s.fill === 'none') return { short: p('fillNoneShort'), long: p('fillNone') };
  if (s.fill === 'examples') return { short: p('fillExamplesShort'), long: p('fillExamples', { n: s.examples_left }) };
  if (s.fill === 'partly') return { short: p('fillPartlyShort'), long: p('fillPartly', { left: s.examples_left, own: s.own_rows + s.own_records }) };
  if (s.fill === 'empty') return { short: p('fillEmptyShort'), long: p('fillEmpty') };
  return { short: p('fillFilledShort'), long: p('fillFilled', { own: s.own_rows + s.own_records }) };
}

/* ── An installed package that made a place ───────────────────────────────────────────────────── */

export function setRow(ctx, s) {
  const key = 's:' + s.set_id;
  const open = ctx.expanded === key;
  const places = s.places.filter((pl) => pl.exists);
  const first = places[0];
  const gone = places.length === 0;
  const words = fillWords(s);
  const pulled = ctx.pulledByGroup?.[s.group_id]?.upstream || null;
  const source = ctx.offerByGroup[s.group_id] || ctx.ownByGroup[s.group_id] || null;
  const who = pulled ? `${x('byAuthor', { author: String(pulled.authorGhii || pulled.node).split('@')[0] })} · ${x('cap.fromHost', { host: sourceHost(pulled) })}`
    : source?.system ? x('bySystem') : source ? x('byAuthor', { author: source.author }) : x('packageGone');
  const toggle = () => ctx.toggle(key, s);
  const wsCount = workspacesOf(places).filter((w) => w.exists).length;
  return html`
    <${Row} key=${key} open=${open}>
      <${Name} dot=${gone ? 'inactive' : 'active'}
        meta=${[gone ? p('goneShort') : words.short, x('installedOn', { date: dateWord(s.installed_at) })].join(' · ')}>${s.install_name || first?.name || s.name}<//>
      <${Desc} lines=${4} marks=${gone ? null : [places.length === 1 ? p('markPlace') : p('markPlaces', { n: places.length }), wsCount === 1 ? p('markWorkspace') : p('markWorkspaces', { n: wsCount })]}>
        ${gone ? p('gone') : p('rowDesc', { place: placeNames(s), state: words.long })}
      <//>
      <${Who} sub=${who}>
        ${x('fromPackage')} <${Action} tone="link" onClick=${() => ctx.jumpTo(s.group_id)}>${packageText(s.group_id, 'title', source?.title) || s.name}<//>
      <//>
      <${Doors}>
        <${Action} small row expanded=${open} onClick=${toggle}>${open ? x('close') : x('open')}<//>
        ${first ? html`<${Action} small row soft href=${first.open_path}>${p('openPlace')}<//>` : null}
      <//>
      ${open ? setOpen(ctx, s, places, words, key) : null}
    <//>`;
}

function setOpen(ctx, s, places, words, key) {
  const removal = removalWords(s);
  const canFill = s.fill === 'examples' || s.fill === 'partly' || s.fill === 'empty';
  const first = places[0];
  const doors = html`
    ${first ? html`<${Action} small href=${first.open_path}>${p('openPlace')}<//>` : null}
    <${Action} small soft tone="danger" disabled=${!!ctx.busy} onClick=${() => ctx.removeSet(s)}>${x('removeInstance')}<//>
    <${Action} small soft onClick=${() => ctx.toggle(key, s)}>${x('close')}<//>`;
  const spaceLine = (sp) => {
    const what = sp.kind === 'rows' ? countOf('rows', sp.count) : countOf(sp.kind === 'documents' ? 'documents' : 'records', sp.count);
    const ex = sp.kind === 'rows' && sp.example_rows ? (sp.examples_left ? p('ofThemExamples', { n: sp.examples_left }) : p('noExamplesLeft')) : '';
    return `${spaceName(sp)}: ${what}${ex ? `, ${ex}` : ''}`;
  };
  return html`
    <${Panel} doors=${doors}>
      <${Note} kind="lead">${p('lead', { date: dateWord(s.installed_at), name: s.name })} ${words.long}<//>
      <${Facts} rows=${[
        places.length && {
          k: p('madeK'),
          v: places.map((pl) => html`
            <${FactLine} key=${pl.id} sub=${p('placeYours', { n: pl.members })}>${p('makesPlace', { name: pl.name })} <${Action} tone="link" href=${pl.open_path}>${x('open')}<//><//>
            ${pl.workspaces.filter((w) => w.exists).map((w) => html`
              <${FactLine} key=${w.id} sub=${w.spaces.map(spaceLine).join(' · ')}>${p('makesWorkspace', { name: w.name })} <${Action} tone="link" href=${w.open_path}>${x('open')}<//><//>`)}`),
        },
        canFill && {
          k: p('nextK'),
          v: sayLine(s),
          sub: p('nextSub'),
          actions: html`<${Action} small copy=${fillPrompt(s)} copiedLabel=${x('copied')}>${t('common.copyForAi')}<//>`,
        },
        s.fill === 'filled' && { k: p('nextK'), v: p('nextFilled'), sub: p('nextFilledSub') },
        // Some rows are the person's own and some examples are left: the examples go with one press.
        s.fill === 'partly' && {
          k: p('clearK'), v: countOf('clearLeft', s.examples_left), sub: p('clearSub'),
          actions: html`<${Action} small soft disabled=${!!ctx.busy} onClick=${() => ctx.clearExamples(s)}>${p('clearBtn')}<//>`,
        },
        { k: p('removeK'), v: removal.goes, sub: removal.stays || p('removeAllSub') },
      ]} />
    <//>`;
}
