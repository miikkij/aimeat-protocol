/**
 * @file public/components/NodeUpdateNotice.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The header's new-version notice, for an operator only: a sun tag that says a newer
 *   AIMEAT is out, and the dialog it opens: which version, when it was released, what is new in it,
 *   the prompt that updates the node for Claude Code or Codex, and where the notice is switched off.
 *
 *   One read of GET /v1/admin/node-update when an operator's header mounts. The node asks once a
 *   day and keeps the answer, so a page load costs nothing more. No update, the check switched off or
 *   the check failing all render nothing: a notice that can only say "nothing to see" is noise.
 *
 *   The prompt is the node's (services/node-update-prompt.ts), not written here, so the dialog and
 *   the aimeat_admin_node_update MCP tool hand out the same words.
 *
 *   `/v1/admin?nodeUpdate=1` opens the dialog on load: the served header library
 *   (/v1/libs/aimeat-header.js) links there, because it has no dialog of its own.
 * @structure NodeUpdateNotice({ session, onNavigate, onShown }) · entryText(value)
 * @usage html`<${NodeUpdateNotice} session=${session} onNavigate=${(p) => navigate(p)} onShown=${setShown} />`
 * @version-history
 *   v1.2.0 — 2026-12-29 — The version the asked server runs, what it recommends, and what this server
 *     tells it (node 5.0.0).
 *   v1.1.0 — 2026-09-30 — After the browser check: the dialog's parts stand apart (Stack), the prompt
 *     is folded (one scroll area on a phone), the tag keeps one line, and closing takes ?nodeUpdate=1
 *     out of the address.
 *   v1.0.0 — 2026-09-30 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { date } from '/js/format.js';
import { getNodeUpdate } from '/js/services/admin.js';
import { swallowed } from '/js/swallowed.js';
import { parseUrl } from '/js/parse-url.js';
import { Modal } from '/components/Modal.js';
import { Mark, Label, Code } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { ChangeLog } from '/components/ChangeLog.js';
import { Note } from '/components/Note.js';
import { Action, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { Collapsible } from '/components/Collapsible.js';

const html = htm.bind(h);

/** The setting that switches the check off, as the Config tab's search finds it. */
const CONFIG_PATH = '/v1/admin?tab=config&q=node.update_check';

/** A change-log title or body: a plain string, or one string per language. */
export function entryText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value[getLocale()] || value.en || Object.values(value)[0] || '';
}

const isOperator = (session) => !!(session && Array.isArray(session.roles) && session.roles.includes('operator'));

export function NodeUpdateNotice({ session, onNavigate, onShown }) {
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [toldOpen, setToldOpen] = useState(false);
  const operator = isOperator(session);
  const shown = !!(operator && status && status.enabled && status.updateAvailable);

  // The header measures whether its bar overflows into the burger menu; the tag appearing after the
  // read changes that, so the header is told.
  useEffect(() => { onShown?.(shown); }, [shown, onShown]);

  const load = useCallback(async (refresh = false) => {
    try { setStatus((await getNodeUpdate(refresh)).data || null); }
    catch (e) { swallowed('NodeUpdateNotice: check', e); }
  }, []);

  useEffect(() => {
    if (!operator) { setStatus(null); return; }
    load();
    // The served header library links here with ?nodeUpdate=1 to open the dialog.
    if (new URLSearchParams(location.search).get('nodeUpdate') === '1') setOpen(true);
  }, [operator, load]);

  if (!shown) return null;

  const again = async () => { setChecking(true); await load(true); setChecking(false); };
  // Closing takes ?nodeUpdate=1 out of the address, so a reload does not open the dialog again.
  const close = () => {
    setOpen(false);
    const url = new URL(location.href);
    if (url.searchParams.has('nodeUpdate')) { url.searchParams.delete('nodeUpdate'); history.replaceState(history.state, '', url); }
  };
  const go = (e, path) => { e?.preventDefault?.(); close(); onNavigate?.(path); };
  // The server that was asked, as people name it: aimeat.io. A package registry has no version to show.
  const asked = status.sourceRunning ? parseUrl(status.source)?.host || null : null;
  const advice = status.recommended;
  const told = status.report?.to ? status.report.last?.report : null;
  const news = Array.isArray(status.whatsNew) ? status.whatsNew : null;

  const footer = html`
    <${Action} onClick=${close}>${t('common.close')}<//>
    <${Loud} control copy=${status.prompt} copiedLabel=${t('nodeUpdate.copied')}>${t('nodeUpdate.copy')}<//>`;

  return html`
    <${Mark} tone="sun" title=${t('nodeUpdate.pillTitle')} onClick=${() => setOpen(true)}>${t('nodeUpdate.pill', { version: status.latest })}<//>
    <${Modal} open=${open} onClose=${close} size="lg" title=${t('nodeUpdate.title', { version: status.latest })} footer=${footer}>
      <${Stack} gap="large">
        <${Facts} rows=${[
          { k: t('nodeUpdate.running'), v: status.current, mono: true },
          { k: t('nodeUpdate.newest'), v: status.latest, mono: true },
          ...(asked ? [{ k: t('nodeUpdate.askedRuns', { host: asked }), v: status.sourceRunning, mono: true }] : []),
          { k: t('nodeUpdate.released'), v: status.releasedAt ? date(status.releasedAt) : t('nodeUpdate.releasedUnknown') },
          { k: t('nodeUpdate.installed'), v: t(`nodeUpdate.method.${status.install?.method || 'unknown'}`) },
        ]} />
        ${advice?.needs_node_js ? html`<${Note} kind="aside">${t('nodeUpdate.needsNode', { n: advice.needs_node_js, version: status.latest })}<//>` : null}
        ${(advice?.notes || []).map((n, i) => html`<${Note} key=${i} kind="aside">${entryText(n)}<//>`)}

        <${Stack}>
          <${Label} ruled>${t('nodeUpdate.whatsNew')}<//>
          ${news === null
            ? html`<${Note} kind="quiet">${t('nodeUpdate.whatsNewUnknown', { version: status.latest })}<//>`
            : news.length === 0
              ? html`<${Note} kind="quiet">${t('nodeUpdate.whatsNewNone', { version: status.latest })}<//>`
              : html`<${ChangeLog} entries=${news.map((e, i) => ({
                  key: i,
                  version: e.version || '',
                  date: e.date,
                  summary: html`<strong>${entryText(e.title)}</strong>${e.body ? html`<br />${entryText(e.body)}` : null}`,
                }))} />`}
        <//>

        <${Stack}>
          <${Label} ruled>${t('nodeUpdate.howTo')}<//>
          <${Note} kind="caption" size="body">${t('nodeUpdate.howToText')}<//>
          <!-- Folded: the loud action copies it, and an open block of forty lines inside a
               scrolling dialog is a scroll area inside a scroll area on a phone. -->
          <${Collapsible} title=${t('nodeUpdate.showPrompt')} open=${promptOpen} onToggle=${() => setPromptOpen((o) => !o)}>
            <${Code} block>${status.prompt}<//>
          <//>
        <//>

        <${Stack}>
          <${Note} kind="aside" size="small">
            ${t('nodeUpdate.stopText')}${' '}
            <${Action} tone="link" href=${CONFIG_PATH} onClick=${(e) => go(e, CONFIG_PATH)}>${t('nodeUpdate.openConfig')}<//>
          <//>
          ${told ? html`<${Collapsible} title=${t('nodeUpdate.told', { host: asked || status.report.to })} open=${toldOpen} onToggle=${() => setToldOpen((o) => !o)}>
            <${Note} kind="caption" size="body">${t('nodeUpdate.toldText')}<//>
            <${Code} block>${JSON.stringify(told, null, 2)}<//>
          <//>` : null}
          <div><${Action} small disabled=${checking} onClick=${again}>${checking ? t('nodeUpdate.checking') : t('nodeUpdate.checkAgain')}<//></div>
        <//>
      <//>
    <//>`;
}

export default NodeUpdateNotice;
