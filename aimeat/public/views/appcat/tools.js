/**
 * @file public/views/appcat/tools.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts between the masthead and the lists (features.md F25–F30, F73, F76, F96,
 *   F162): the small line with the own apps' count on a node the store sold, the one search with the
 *   order row at its foot, and the Active Extensions bar (the node's active public extensions,
 *   folded by default, each a tile that opens its popup). The bar reads with an anonymous token, as
 *   the old page did (F244, F245). Drawn with Note, SearchLine big, Tabs, Card and CardGrid; no
 *   class here.
 * @structure CatBand({ counts, n }) · CatTools({ q, onQuery, sort, onSort }) · CortexBar() · loadCortex()
 * @usage html`<${CatBand} …/><${CatTools} …/><${CortexBar} />`
 * @version-history
 *   v1.2.2 — 2026-12-26 — Two extensions with one short name are two tiles that name their accounts, and
 *     each opens its own popup (js/component-address.js).
 *   v1.2.1 — 2026-11-28 — The extensions bar reads with the person's own session when signed in (the
 *     anonymous token holds no scope outside anonymous mode, so on such a node the bar was hidden
 *     from everyone and every visit logged a 403); a visitor is asked only where anonymous reads work.
 *   v1.2.0 — 2026-11-28 — Usability review: the band of four red figures is gone (the shell draws the
 *     "Something missing" box in its place, gaps.js GapBox); CatBand is the buyer's small line only.
 *     The Active Extensions button says what it does in words, "Show 3 extensions" or "Hide the
 *     extensions", in place of "▶ toggle".
 *   v1.1.0 — 2026-10-31 — On a node the store sold the band is one small line, "n sovellusta ·
 *     avattu m kertaa" (Jouni's review of v31, K39).
 *   v1.0.0 — 2026-09-27 — Initial (appcat, the shell).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { SearchLine } from '/components/List.js';
import { Tabs } from '/components/Tabs.js';
import { Card, CardGrid } from '/components/Card.js';
import { Action } from '/components/Action.js';
import { Row, Space } from '/components/Layout.js';
import { SubHeading } from '/components/SubHeading.js';
import { onLocaleChange } from '/js/i18n.js';
import { addressOf, callName, isShared, sharedNames } from '/js/component-address.js';
import { x, xn } from '/views/appcat/i18n.js';
import { openDialog } from '/views/appcat/dialogs/host.js';
import { anonymousToken } from '/views/appcat/dialogs/app-io.js';
import { getSession } from '/js/services/auth.js';
import { fmtNum } from '/views/appcat/model.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);

/** The id of the open view's search field (Ctrl/Cmd+K brings the focus to it, F172). */
export const SEARCH_ID = 'appcat-search';

/**
 * The small line on a node the store sold (F25): how many apps and how often they were opened. The
 * red band of four figures it replaced repeated the index's state rows and asked for nothing, so
 * the other nodes show what waits for the person instead (gaps.js GapBox).
 * @param {{ counts: { opens: number }, n: number }} props
 */
export function CatBand({ counts, n }) {
  return html`<${Note} kind="meta">${x('band.buyerLine', { n, opens: fmtNum(counts.opens) })}<//>`;
}

/**
 * The search and the order (F27, F28, F73, F76): typing filters every list at once; the order is
 * shared by the three lists and is not remembered.
 * @param {{ q: string, onQuery: (q: string) => void, sort: string, onSort: (s: string) => void }} props
 */
export function CatTools({ q, onQuery, sort, onSort }) {
  return html`<${SearchLine} big text id=${SEARCH_ID} value=${q} placeholder=${x('search.ph')} label=${x('search.ph')}
    onInput=${(e) => onQuery(e.currentTarget.value)}>
    <${Tabs} tone="line" caption=${x('sort.label')} label=${x('sort.label')} value=${sort} onSelect=${onSort} items=${[
      { value: 'newest', label: x('sort.newest') },
      { value: 'opens', label: x('sort.opens') },
      { value: 'name', label: x('sort.name') },
    ]} />
  <//>`;
}

/**
 * The node's active public extensions (F245): read with the person's own session when signed in,
 * else with the anonymous token (F244) where the node gives it read scopes; otherwise not asked.
 */
export async function loadCortex() {
  const own = getSession()?.jwt || null;
  const token = own || await anonymousToken();
  if (!token) return { token: null, list: [] };
  const resp = await fetch('/v1/cortex?status=active&visibility=public', { headers: { Authorization: 'Bearer ' + token } });
  if (!resp.ok) return { token: null, list: [] };
  const json = await resp.json();
  return { token, list: (json && json.data && json.data.extensions) || [] };
}

/**
 * The Active Extensions bar (F29, F30, F96): hidden unless the node has one; its tiles are folded
 * until "▶ toggle" is pressed; a tile opens the extension's popup. Read again on a language change (F86).
 */
let cached = null; // read once per page, and again on a language change (the old page's rhythm)
let barOpen = false; // folded by default; stays as the person left it while they switch views

export function CortexBar() {
  const [data, setData] = useState(cached || { token: null, list: [] });
  const [open, setOpenState] = useState(barOpen);
  const setOpen = (v) => { barOpen = v; setOpenState(v); };
  useEffect(() => {
    let live = true;
    const load = () => loadCortex().then((d) => { cached = d; if (live) setData(d); }, () => { /* the bar stays hidden, as before */ });
    if (!cached) load();
    const off = onLocaleChange(load);
    // The extension editor's Save & Re-install says the bar is stale; it is read again.
    window.addEventListener('appcat-cortex-changed', load);
    return () => { live = false; off?.(); window.removeEventListener('appcat-cortex-changed', load); };
  }, []);
  if (!data.list.length) return null;
  const shared = sharedNames(data.list);
  return html`<${Space} below="section" inset="section">
    <${Row} justify="between" below="medium">
      <${SubHeading} level=${3} quiet>${x('cortex.active')}<//>
      <${Action} tone="plain" expanded=${open} onClick=${() => setOpen(!open)}>${open ? x('cortex.hide') : xn('cortex.show', data.list.length)}<//>
    <//>
    ${open ? html`<${CardGrid} cols="strip">
      ${data.list.map((ext) => {
        const types = ext.component_types || [];
        const libs = types.filter((tp) => tp === 'lib').length;
        const schemas = types.filter((tp) => tp === 'schema').length;
        // Two accounts' extensions with one short name: the tile and what it opens name the account.
        const called = callName(ext, shared);
        return html`<${Card} key=${addressOf(ext)} tone="framed" name=${'📦 ' + (isShared(ext, shared) ? called : ext.short_name || ext.name)}
          meta=${x('cortex.chipMeta', { libs, schemas })} openLabel=${called}
          onOpen=${() => openDialog('cortex', { name: called, token: data.token })} />`;
      })}
    <//>` : null}
  <//>`;
}
