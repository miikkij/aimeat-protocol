/**
 * @file public/views/appcat/sections/errors.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Errors": the errors that happened in the owner's app in people's
 *   browsers, as the node's reporter sent them (services/app-record/error-report-script.ts). Each distinct
 *   error is one row: what it said, where in the app, how often, when, and in which versions. The
 *   owner empties the list after a fix.
 *
 *   ONE SOURCE. GET /v1/apps/errors?filename=<file> answers the list, DELETE on the same address
 *   empties it; the MCP tool aimeat_app_manage (errors, errors_clear) runs the same service. The list
 *   is read again on the page's live event for the signals domain, so an error that arrives while the
 *   section is open shows up. Owner only: the record is the owner's own.
 *
 *   THE SWITCH. "Collect errors from this app" is the app's marks.errorReports (PATCH /v1/apps/<file>,
 *   the marks endpoint), answered back in the read's `collecting`; when the node's operator switched
 *   the reporter off for every app (AIMEAT_APP_ERRORS), the switch is shown off and cannot be changed.
 * @structure meta · browsersText · whoText · failedText · ErrorRow · default export ErrorsSection({ d })
 * @usage const mod = await import('./sections/errors.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   v1.2.0 — 2026-12-21 — Each error also says the browsers it was seen in, whether the page was
 *     signed in or the owner's own, how many reports came offline, and what had failed to load.
 *   v1.1.0 — 2026-12-20 — The switch "Collect errors from this app" (marks.errorReports); the node's own
 *     switch shown when it is off.
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Note } from '/components/Note.js';
import { Action, Actions } from '/components/Action.js';
import { List, Row, Name } from '/components/List.js';
import { Mark } from '/components/Mark.js';
import { Check } from '/components/Check.js';
import { x } from '/views/appcat/i18n.js';
import { dateText, errorText, noticeKind, patchApp } from '/views/appcat/sections/app-write.js';

const html = htm.bind(h);

export const meta = { id: 'errors', title: 'errors.title', show: (d) => !!(d && d.app && d.isOwn) };

/** The versions an error was seen in, newest first: "v7: 3, v6: 1". */
function versionsText(versions) {
  const list = Object.entries(versions || {}).sort((a, b) => Number(b[0]) - Number(a[0]));
  return list.map(([v, n]) => `v${v}: ${n}`).join(', ');
}

/** The page address an error came from, without the scheme and host of the app's own origin. */
function shortSource(source) {
  if (!source) return '';
  try {
    const u = new URL(source);
    const path = u.pathname + u.search;
    // The app's own front page says nothing a line number does not: only another page is named.
    return path === '/' ? '' : path;
  } catch (err) {
    // A source that is not an address (an inline script's name) is shown as the reporter sent it.
    swallowed('appcat errors: source', err);
    return source;
  }
}

/** The browsers an error was seen in, most first: "Chrome 131 · Windows · desktop: 2, Safari 18 · iOS · phone: 1". */
function browsersText(browsers) {
  return Object.entries(browsers || {}).sort((a, b) => b[1] - a[1]).map(([label, n]) => `${label}: ${n}`).join(', ');
}

/** Who had the page open, by sign-in state: "signed out 2 · you 1". */
function whoText(who) {
  return ['signed_out', 'signed_in', 'owner', 'unknown']
    .filter((k) => who && who[k] > 0)
    .map((k) => x(`errors.who.${k}`, { n: who[k] }))
    .join(' · ');
}

/** The page's scripts and stylesheets that had not loaded, address and status: "shop.apps.example/v1/libs/aimeat-auth.js (no answer)". */
function failedText(failed) {
  return (failed || []).map((f) => {
    const status = f.status == null ? x('errors.status.unknown') : f.status === 0 ? x('errors.status.none') : String(f.status);
    // The host stays: a library from the app's own address and one from a CDN fail for different reasons.
    return `${String(f.url).replace(/^https?:\/\//, '')} (${status})`;
  }).join(', ');
}

/** One distinct error: what it said, where, how often, when, in which versions, browsers and sign-in states, and what had failed to load. */
function ErrorRow({ item }) {
  const page = shortSource(item.source);
  const where = item.line != null
    ? (page ? x('errors.where', { source: page, line: item.line }) : x('errors.line', { line: item.line }))
    : page;
  const seen = x('errors.seen', { count: item.count, last: dateText(item.last_seen), first: dateText(item.first_seen) });
  const versions = versionsText(item.versions);
  const browsers = browsersText(item.browsers);
  const who = whoText(item.who);
  const failed = failedText(item.failed_loads);
  const below = html`
    ${versions ? html`<${Note} kind="meta">${x('errors.versions', { list: versions })}<//>` : null}
    ${browsers ? html`<${Note} kind="meta">${x('errors.browsers', { list: browsers })}<//>` : null}
    ${who ? html`<${Note} kind="meta">${x('errors.whoLine', { list: who })}<//>` : null}
    ${item.offline > 0 ? html`<${Note} kind="meta">${x('errors.offline', { n: item.offline })}<//>` : null}
    ${failed ? html`<${Note} kind="meta">${x('errors.failed', { list: failed })}<//>` : null}
    ${item.stack ? html`<${Note} kind="meta" mono>${item.stack}<//>` : null}`;
  const tag = html`<${Mark} tone=${item.kind === 'rejection' ? 'dim' : 'coral'}>${x(`errors.kind.${item.kind}`)}<//>`;
  return html`
    <${Row} below=${below}>
      <${Name} tag=${tag} desc=${where} meta=${seen}>${item.message}<//>
    <//>`;
}

export default function ErrorsSection({ d }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const path = `/v1/apps/errors?filename=${encodeURIComponent(d.filename)}`;

  const load = () => {
    apiGet(path).then((r) => { setData((r && r.data) || null); setFailed(false); })
      .catch((err) => { swallowed('appcat errors: read', err); setFailed(true); });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the app on purpose
  useEffect(() => { setData(null); load(); }, [d.ref]);
  useEffect(() => {
    // detail.domains is a Set (lib/live-updates.js relayLiveUpdates).
    const onLive = (e) => { const ds = e.detail?.domains; if (ds && !ds.has('signals') && !ds.has('apps')) return; load(); };
    window.addEventListener('aimeat-live-update', onLive);
    return () => window.removeEventListener('aimeat-live-update', onLive);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) return html`<${Note} kind="hint" chapter>${x('errors.loadFailed')}<//>`;
  if (!data) return html`<${Note} kind="loading" />`;

  const clear = async () => {
    setBusy(true);
    try {
      await apiDelete(path);
      d.notice(x('errors.clearDone'), 'success');
      load();
    } catch (err) {
      swallowed('appcat errors: clear', err);
      const said = errorText(err, x('errors.clearFailed'));
      d.notice(said, noticeKind(said));
    } finally { setBusy(false); }
  };

  // Whether new errors arrive: the node's switch (AIMEAT_APP_ERRORS) and this app's own (marks.errorReports).
  const collecting = data.collecting || { node: true, app: true };
  const setCollect = async (on) => {
    if (busy) return;
    setBusy(true);
    try {
      const a = await patchApp(d.filename, { marks: { errorReports: !!on } });
      const said = a.note || x('errors.saved');
      d.notice(said, noticeKind(said));
      load();
    } catch (err) {
      swallowed('appcat errors: switch', err);
      const said = errorText(err, x('errors.saveFailed'));
      d.notice(said, noticeKind(said));
    } finally { setBusy(false); }
  };

  const items = Array.isArray(data.items) ? data.items : [];
  return html`
    <${Note} kind="hint" chapter>${x('errors.intro', { app: d.filename })}<//>
    <${Check} checked=${collecting.node && collecting.app} disabled=${busy || !collecting.node} onChange=${setCollect}>${x('errors.collect')}<//>
    ${collecting.node ? null : html`<${Note} kind="meta">${x('errors.nodeOff')}<//>`}
    <${Note} kind="state" tone=${items.length ? 'attention' : undefined}>${items.length
      ? x('errors.counts', { distinct: data.distinct ?? items.length, total: data.total ?? 0 })
      : x('errors.none')}<//>
    ${items.length ? html`
      <${List} cols="name">${items.map((item) => html`<${ErrorRow} key=${item.sig} item=${item} />`)}<//>
      <${Actions}>
        <${Action} small disabled=${busy} onClick=${clear}>${x('errors.clear')}<//>
      <//>` : null}`;
}
