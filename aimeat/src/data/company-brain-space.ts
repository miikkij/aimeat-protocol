/**
 * @file company-brain-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the company brain app finds the workspace of the company it is open for: a part of
 *   the app's own script, which company-brain-app.ts puts in its place.
 *
 *   GENERATED FILE — do not edit by hand. Edit packages/company-brain/app-brain-space.js and re-run
 *   `node packages/build-company-brain-pkg.mjs`.
 * @version-history
 *   v1.1.0 - 2026-12-26 - In the linked place too, a brain that another account made opens after a yes.
 *   v1.0.0 - 2026-12-26 - Moved out of the page. A linked company's own place only, and a question
 *     before a brain found elsewhere is opened.
 */
import { WORKSPACE_CHOICE } from './package-workspace-choice.js';

export const BRAIN_SPACE = `    // Which workspace is this company's brain. Written into the app's script by
    // packages/build-company-brain-pkg.mjs, where app-brain.html has its APP-BRAIN-SPACE line.

${WORKSPACE_CHOICE}
    // ── finding, or making, the space that holds the knowledge ──────────────
    var WS_KEY = 'company-brain';

    async function open(co) {
      company = co;
      $('co-name').textContent = co.name;
      busy('looking');
      var found;
      try {
        found = await findWorkspace(co);
      } catch {
        // The answer "nothing is there" and the answer "it could not be read" lead to different
        // screens: a setup offered after a failed read would make a second brain.
        return show(function () { renderNotRead(co); });
      }
      if (!found) return show(renderSetup);
      if (found.others) return show(function () { renderMaker(co, found.others); });
      if (found.ask) return show(function () { renderFound(co, found); });
      CTX = { org: found.org, ws: found.ws };
      await load();
    }

    /** Does this workspace declare the brain contract? A workspace that cannot be read is a refusal. */
    async function holdsBrain(org, ws) {
      var read = await AIMEAT.organism.read(org, ws);
      var types = (read && read.manifest && read.manifest.objectTypes) || [];
      return types.some(function (o) { return o && o.contract === CONTRACT; });
    }

    /**
     * The brains of one organism, as a list. One that the person has said yes to (\`kept\`), or else one
     * of their own, comes alone; only when there is neither, those of other accounts. Refuses when a
     * workspace of the first two kinds could not be read, since it can be the brain, and when nothing
     * was found and something could not be read.
     */
    async function brainsIn(org, kept) {
      var list = (await AIMEAT.organism.workspaces(org.id)).filter(function (w) { return w.access !== 'none'; })
        .map(function (w) { return Object.assign(wsOf(org, w), { label: w.name || w.id, place: org.name || org.id }); });
      var known = [];
      kept.forEach(function (k) { known = known.concat(list.filter(function (c) { return c.org === k.orgId && c.ws === k.wsId; })); });
      known = known.concat(list.filter(function (c) { return wsMine(c) && known.indexOf(c) === -1; }));
      var others = list.filter(function (c) { return known.indexOf(c) === -1; });
      var found = [], failed = null;
      async function holds(c) {
        try { return await holdsBrain(c.org, c.ws); } catch (e) { failed = failed || e || new Error('not read'); return false; }
      }
      for (var i = 0; i < known.length; i++) if (await holds(known[i])) return [known[i]];
      if (failed) throw failed;
      for (var j = 0; j < others.length; j++) if (await holds(others[j])) found.push(others[j]);
      if (!found.length && failed) throw failed;
      return found;
    }

    /**
     * The workspace is found by CONTRACT, not by a stored id: a workspace whose manifest declares
     * \`contract: 'brain'\`. Two companies must not share one brain, so:
     *
     * - A company that points at an organism has its brain there, and only that one is searched. When
     *   it cannot be read this refuses, and never goes on to another organism. Any member can make a
     *   workspace with the contract, so those of other accounts come back as \`others\`, to be asked about.
     * - A company with no organism has the workspace this copy was set up with, when it names the
     *   same company. Any other brain among the person's organisms can be somebody else's, so it
     *   comes back with \`ask\`, and the person says whether it is this company's.
     */
    async function findWorkspace(co) {
      var kept = await wsKept(WS_KEY);
      var state = await AIMEAT.brain.state(session).catch(function () { return null; });
      var own = state && state.brain;
      if (own && !(own.company === co.name && own.org && own.ws)) own = null;
      if (co.organismId) {
        // The setup record is written after a setup or a yes, so it comes before the other answers.
        var found = await brainsIn({ id: co.organismId }, own ? [{ orgId: own.org, wsId: own.ws }].concat(kept) : kept);
        if (!found.length) return null;
        var one = found[0];
        // \`by\` is empty only when the node does not say who made a workspace; then there is nothing to ask about.
        if (wsMine(one) || (own && own.ws === one.ws) || wsAgreed(kept, one) || (found.length === 1 && !one.by)) return one;
        return { others: found };
      }
      var taken = companies.filter(function (c) { return c.id !== co.id && c.organismId; }).map(function (c) { return c.organismId; });
      if (own && taken.indexOf(own.org) === -1) {
        if (await holdsBrain(own.org, own.ws).catch(function () { return false; })) return { org: own.org, ws: own.ws };
      }
      var orgs = await AIMEAT.organism.list();
      for (var i = 0; i < orgs.length; i++) {
        if (taken.indexOf(orgs[i].id) !== -1) continue;
        var hits = await brainsIn(orgs[i], kept).catch(function () { return []; });
        if (hits.length) return Object.assign(hits[0], { ask: true });
      }
      return null;
    }

    function renderNotRead(co) {
      say('<h2 class="text-lg font-bold mb-2">' + h('notReadTitle') + '</h2>' +
        '<p class="opacity-70 mb-3">' + h('notReadText') + '</p>' +
        '<button class="btn btn-primary px-4" id="try-again">' + h('tryAgain') + '</button> ' +
        '<a class="btn btn-ghost px-4" href="' + nodePage('/v1/profile?tab=companies') + '" target="_top">' + h('openCompanies') + '</a>');
      $('try-again').onclick = function () { open(co); };
    }

    /** A brain was found in a place the company is not linked to: the person says whose it is. */
    function renderFound(co, found) {
      say('<h2 class="text-lg font-bold mb-2">' + h('foundTitle', { co: co.name }) + '</h2>' +
        '<p class="opacity-70 mb-4">' + h('foundText', { co: co.name, place: found.place }) +
        (wsMine(found) || !found.by ? '' : ' ' + h('foundMaker', { who: found.by })) + '</p>' +
        '<div class="mb-4"><button class="btn btn-primary px-4" id="use-found">' + h('foundUse') + '</button>' +
        '<p class="opacity-70 text-sm mt-1">' + h('foundUseHint', { co: co.name, place: found.place }) + '</p></div>' +
        '<div><button class="btn btn-outline px-4" id="not-found">' + h('foundNew') + '</button>' +
        '<p class="opacity-70 text-sm mt-1">' + h('foundNewHint', { co: co.name }) + '</p></div>');
      $('not-found').onclick = function () { show(renderSetup); };
      $('use-found').onclick = async function () {
        busy('reading');
        // Stored on the company, so the question is asked once. A link that could not be stored
        // leaves the answer good for this visit, and useBrain remembers it.
        await linkCompany(found.org);
        await useBrain(co, found);
      };
    }

    /** The linked place has a brain that another account made: the person says whether to open it. */
    function renderMaker(co, others) {
      say(wsQuestion(others[0]));
      $('ws-yes').onclick = function () { busy('reading'); return useBrain(co, others[0]); };
      $('ws-no').onclick = function () {
        show(others.length > 1 ? function () { renderMaker(co, others.slice(1)); } : renderSetup);
      };
    }

    /** Open the brain the person said yes to, and remember it: in their own memory and in the setup record. */
    async function useBrain(co, c) {
      await wsKeep(WS_KEY, c);
      await AIMEAT.brain.configure(session, { company: co.name, org: c.org, ws: c.ws }).catch(function () { return null; });
      CTX = { org: c.org, ws: c.ws };
      await load();
    }

    /**
     * Point the company at its organism, so the next copy and every finance record agree on where
     * this company's things live. PUT, and only this one field: the route merges what it is sent and
     * leaves the rest of the record alone. Sending the whole company back would be the same act with
     * a much larger blast radius, since a stale copy of the identity fields would overwrite whatever
     * the owner changed while this page was open.
     */
    async function linkCompany(org) {
      await session.fetch('/v1/companies/' + encodeURIComponent(company.id), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organism_id: org }),
      }).catch(function () { /* the brain still works; the link is a convenience */ });
    }
`;
