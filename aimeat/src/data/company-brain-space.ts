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
 *   v1.0.0 - 2026-12-26 - Moved out of the page. A linked company's own place only, and a question
 *     before a brain found elsewhere is opened.
 */
export const BRAIN_SPACE = `    // Which workspace is this company's brain. Written into the app's script by
    // packages/build-company-brain-pkg.mjs, where app-brain.html has its APP-BRAIN-SPACE line.

    // ── finding, or making, the space that holds the knowledge ────────────────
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

    /** The brain of one organism, or null. Refuses when no brain was found and something could not be read. */
    async function brainIn(org) {
      var wss = await AIMEAT.organism.workspaces(org);
      var failed = null;
      for (var j = 0; j < wss.length; j++) {
        if (wss[j].access === 'none') continue;
        try {
          if (await holdsBrain(org, wss[j].id)) return { org: org, ws: wss[j].id };
        } catch (e) { failed = failed || e || new Error('not read'); }
      }
      if (failed) throw failed;
      return null;
    }

    /**
     * The workspace is found by CONTRACT, not by a stored id: a workspace whose manifest declares
     * \`contract: 'brain'\`. Two companies must not share one brain, so:
     *
     * - A company that points at an organism has its brain there, and only that one is searched. When
     *   it cannot be read this refuses, and never goes on to another organism.
     * - A company with no organism has the workspace this copy was set up with, when it names the
     *   same company. Any other brain among the person's organisms can be somebody else's, so it
     *   comes back with \`ask\`, and the person says whether it is this company's.
     */
    async function findWorkspace(co) {
      if (co.organismId) return brainIn(co.organismId);
      var taken = companies.filter(function (c) { return c.id !== co.id && c.organismId; }).map(function (c) { return c.organismId; });
      var state = await AIMEAT.brain.state(session).catch(function () { return null; });
      var own = state && state.brain;
      if (own && own.company === co.name && own.org && own.ws && taken.indexOf(own.org) === -1) {
        if (await holdsBrain(own.org, own.ws).catch(function () { return false; })) return { org: own.org, ws: own.ws };
      }
      var orgs = await AIMEAT.organism.list();
      for (var i = 0; i < orgs.length; i++) {
        if (taken.indexOf(orgs[i].id) !== -1) continue;
        var hit = await brainIn(orgs[i].id).catch(function () { return null; });
        if (hit) return { org: hit.org, ws: hit.ws, place: orgs[i].name || orgs[i].id, ask: true };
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
        '<p class="opacity-70 mb-4">' + h('foundText', { co: co.name, place: found.place }) + '</p>' +
        '<div class="mb-4"><button class="btn btn-primary px-4" id="use-found">' + h('foundUse') + '</button>' +
        '<p class="opacity-70 text-sm mt-1">' + h('foundUseHint', { co: co.name, place: found.place }) + '</p></div>' +
        '<div><button class="btn btn-outline px-4" id="not-found">' + h('foundNew') + '</button>' +
        '<p class="opacity-70 text-sm mt-1">' + h('foundNewHint', { co: co.name }) + '</p></div>');
      $('not-found').onclick = function () { show(renderSetup); };
      $('use-found').onclick = async function () {
        busy('reading');
        // Stored on the company, so the question is asked once. A link that could not be stored
        // leaves the answer good for this visit, and the setup record below remembers it.
        await linkCompany(found.org);
        await AIMEAT.brain.configure(session, { company: co.name, org: found.org, ws: found.ws }).catch(function () { return null; });
        CTX = { org: found.org, ws: found.ws };
        await load();
      };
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
