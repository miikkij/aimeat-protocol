/**
 * @file package-workspace-choice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose workspace a package page opens: the script that the pages of digital-signage,
 *   businesslauncher and company-brain share, as a part of each page's own script.
 *
 *   GENERATED FILE — do not edit by hand. Edit packages/shared/workspace-choice.js and re-run
 *   `node packages/build-digital-signage-pkg.mjs`, `node packages/build-businesslauncher-pkg.mjs` and
 *   `node packages/build-company-brain-pkg.mjs`.
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
export const WORKSPACE_CHOICE = `    // ── whose workspace is opened ───────────────────────────────────────────
    // The one rule of the package pages that find their workspace by the contract in its manifest.
    // The file is packages/shared/workspace-choice.js; the builder of each package writes it into the
    // page, where the page has its WORKSPACE-CHOICE line. Any member of an organism can make a
    // workspace with the same contract, so a page opens without a question only a workspace that the
    // signed-in account made or has said yes to. The page gives \`t\`, \`esc\` and AIMEAT.organism.

    /** A workspace of the node's list as the page keeps it. */
    function wsOf(org, w) {
      return { org: org.id, ws: w.id, access: w.access, by: w.created_by || '', label: (org.name || org.id) + ' / ' + (w.name || w.id) };
    }

    function wsMine(c) { return c.access === 'owner'; }

    /** The workspaces of other accounts that this person has said yes to, from their own memory. */
    async function wsKept(appKey) {
      try {
        var kept = await AIMEAT.organism.recallList(appKey);
        return (kept && kept.list) || [];
      } catch { return []; }
    }

    function wsAgreed(kept, c) {
      return kept.some(function (k) { return k.orgId === c.org && k.wsId === c.ws; });
    }

    /** Remember the yes, so that it is asked once. When it cannot be stored, it holds for this visit. */
    async function wsKeep(appKey, c) {
      if (wsMine(c)) return;
      var kept = await wsKept(appKey);
      if (wsAgreed(kept, c)) return;
      try { await AIMEAT.organism.rememberList(appKey, kept.concat([{ orgId: c.org, wsId: c.ws }]), null); } catch { /* asked again next time */ }
    }

    /** What the page does with what it found: 'none', 'open' the one, 'ask' about the one, or 'pick'. */
    function wsNext(found, kept) {
      if (!found.length) return 'none';
      if (found.length > 1) return 'pick';
      return wsMine(found[0]) || wsAgreed(kept, found[0]) ? 'open' : 'ask';
    }

    /** Every readable workspace of the person's organisms with an object type that \`fits\` accepts. */
    async function wsFind(fits) {
      var out = [];
      var orgs = await AIMEAT.organism.list().catch(function () { return []; });
      for (var i = 0; i < orgs.length; i++) {
        var wss = await AIMEAT.organism.workspaces(orgs[i].id).catch(function () { return []; });
        for (var j = 0; j < wss.length; j++) {
          if (wss[j].access === 'none') continue;
          var read = await AIMEAT.organism.read(orgs[i].id, wss[j].id).catch(function () { return null; });
          var types = (read && read.manifest && read.manifest.objectTypes) || [];
          if (types.some(function (o) { return o && fits(o); })) out.push(wsOf(orgs[i], wss[j]));
        }
      }
      return out;
    }

    /** The workspace that the address names (#aimeat-ws=<org>/<ws>), or null. A link can come from anybody. */
    async function wsLinked(hash) {
      var m = /[#&]aimeat-ws=([^/&]+)\\/([^&]+)/.exec(hash || '');
      if (!m) return null;
      var id, ws;
      try { id = decodeURIComponent(m[1]); ws = decodeURIComponent(m[2]); } catch { return null; }
      var orgs = await AIMEAT.organism.list().catch(function () { return []; });
      var org = orgs.filter(function (o) { return o.id === id; })[0] || { id: id };
      var wss = await AIMEAT.organism.workspaces(id).catch(function () { return []; });
      var w = wss.filter(function (x) { return x.id === ws; })[0] || { id: ws };
      return wsOf(org, w);
    }

    /** Who made it, for a list to choose from; nothing for one's own. */
    function wsMadeBy(c) { return wsMine(c) ? '' : ' (' + t('wsMadeBy', { who: c.by || t('wsOther') }) + ')'; }

    /** The question about the workspace of another account. Its buttons are #ws-yes and #ws-no. */
    function wsQuestion(c) {
      var v = { place: c.label, who: c.by || t('wsOther') };
      return '<h2 class="text-lg font-bold mb-2">' + esc(t('wsTitle')) + '</h2>' +
        '<p class="opacity-70 mb-4">' + esc(t('wsText', v)) + '</p>' +
        '<div class="mb-4"><button class="btn btn-primary px-4" id="ws-yes">' + esc(t('wsYes')) + '</button>' +
        '<p class="opacity-70 text-sm mt-1">' + esc(t('wsYesHint')) + '</p></div>' +
        '<div><button class="btn btn-outline px-4" id="ws-no">' + esc(t('wsNo')) + '</button>' +
        '<p class="opacity-70 text-sm mt-1">' + esc(t('wsNoHint')) + '</p></div>';
    }
`;
