/**
 * @file sitemaps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's two sitemaps. `/sitemap.xml` is the page registry a crawler should
 *   index; `/sitemap-index.xml` is the sitemapindex that tells a crawler the per-app hosts exist
 *   at all, which is the one thing nothing on the apex said before.
 *
 *   Extracted from bootstrap.ts unchanged when that file passed the 800-line ceiling. A pure move:
 *   the handlers, their comments and their behaviour are the same, and the tests that proved them
 *   still do.
 *
 * @structure
 *   - mountSitemapRoutes(router, config, storage, siteService?) — registers the sitemap GET endpoints
 * @usage mountSitemapRoutes(router, config, storage, siteService);
 * @version-history
 *   2026-12-26 — sitemap-portfolios.xml reads its people from listSearchableMembers
 *     (services/portfolio/members.ts), the list of the /v1/members page, which reads the settings in
 *     three queries and keeps them for a minute. It had read the settings and the whole page of every
 *     account at each request (security review portion 64, F-96b84dd024).
 *   v1.6.0 — 2026-12-01 — The sitemap index names an app's sitemap at its primary own address when it
 *     has one (services/app-domains/).
 *   v1.5.0 — 2026-11-12 — sitemap.xml lists each language version of the operator's front page
 *     template at its own address, with the hreflang set on each.
 *   v1.0.0 — 2026-08-16 — Extracted from bootstrap.ts (line ceiling), sitemap-index.xml included
 *   v1.0.1 — 2026-09-26 — The app owner comes from localAccountName (utils/gaii.ts), which keeps an
 *     identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-10-01 — The app sitemaps follow seo.announce_apps.
 *   v1.2.0 — 2026-11-01 — /sitemap-datasets.xml lists the public data packages at their public page,
 *     and the sitemap index names it (plan doc-mvwxcas3dom3, D1.4).
 *   v1.2.1 — 2026-11-02 — A dataset's lastmod is escaped like its loc (secaudit2026nov02d round 13).
 *   v1.4.0 — 2026-11-09 — sitemap.xml leaves out the pages handed to the main node (seo.primary_node_url),
 *     and sitemap-datasets.xml leaves out a copy of another public data package (TARGET-094).
 *   v1.3.0 — 2026-11-06 — The sitemap index lists an app only when it also has a description of its
 *     own (appSeoListable, TARGET-089 Y2).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { indexedPages } from '../data/public-pages.js';
import { apexOnly } from './agent-docs.js';
import { appSeoListable } from '../services/app/seo.js';
import { listSearchableMembers } from '../services/portfolio/members.js';
import { localAccountName } from '../utils/gaii.js';
import { primaryDomainOf } from '../services/app-domains-record/registry.js';
import { indexedDatasetPages } from '../services/datapackage/copy-origin.js';
import { escapeHtml } from '../utils/html-escape.js';
import { signedInOnly } from '../config/visibility.js';
import type { SiteService } from '../services/site/site.js';
import { templateAddress, templateAlternates } from '../services/site/template-languages.js';

/** Register `/sitemap.xml` and `/sitemap-index.xml` on the given router. */
export function mountSitemapRoutes(router: Router, config: AimeatConfig, storage: Storage, siteService?: SiteService): void {
  // Indexable HTML pages only, from the shared registry (src/data/public-pages.ts). The API
  // endpoints this list used to carry — /v1/spec (YAML), /v1/catalogue and /v1/health (JSON) —
  // are discoverable through the RFC 9727 API catalog, the Link headers on every GET, llms.txt
  // and the bootstrap response. A sitemap advertises pages a crawler should index, and a JSON
  // endpoint listed there only invites HTML checks it can never satisfy.
  // apexOnly, which it was not until now, and the omission is observable on production today:
  // `https://apps.aimeat.io/sitemap.xml` answers with the APEX sitemap, every <loc> naming a
  // different host. A cross-host sitemap is invalid unless the referencing host's robots.txt names
  // it, which no app origin's does — so the document was both wrong and useless. It also swallowed
  // the app origin's own refusal: an app whose owner has not asked to be found returns 404 here,
  // and without this guard that 404 fell through and answered with the node's list instead.
  router.get('/sitemap.xml', apexOnly, async (_req, res) => {
    const b = config.baseUrl;
    const now = new Date().toISOString().split('T')[0];
    // A front page the operator stored as one page per language: every language's address is
    // listed, each with the whole hreflang set, which is how sitemaps.org pairs translations.
    const versions = siteService && config.siteEnabled && !signedInOnly(config)
      ? await siteService.templateVersions() : null;
    const alternates = versions ? templateAlternates(b, versions) : [];
    const links = alternates
      .map(a => `<xhtml:link rel="alternate" hreflang="${escapeHtml(a.hreflang)}" href="${escapeHtml(a.href)}"/>`).join('');
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${links ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : ''}>`,
      // The pages handed to the main node (seo.primary_node_url) are its to list, not this node's.
      ...indexedPages(config).flatMap(p => {
        const tail = `<lastmod>${now}</lastmod><changefreq>${p.changefreq}</changefreq><priority>${p.priority}</priority>`;
        if (p.path !== '/') return [`  <url><loc>${b}${p.path}</loc>${tail}</url>`];
        return [
          `  <url><loc>${b}/</loc>${tail}${links}</url>`,
          ...(versions?.languages ?? []).map(lang =>
            `  <url><loc>${escapeHtml(templateAddress(b, lang))}</loc>${tail}${links}</url>`),
        ];
      }),
      '</urlset>',
    ].join('\n');
    res.type('application/xml').send(xml);
  });

  // Every published app lives on its own host and already serves a valid sitemap.xml there, with a
  // robots.txt naming it. What was missing is the only thing a crawler needs BEFORE any of that:
  // somewhere on the apex that says those hosts exist at all. A sitemapindex is the mechanism
  // sitemaps.org defines for exactly this, and cross-host entries are legitimate here because each
  // listed host's own robots.txt names the sitemap being referenced.
  //
  // /sitemap.xml stays what it is. It is submitted through IndexNow, named in robots.txt, read by
  // external readiness scanners and asserted by e2e-agent-readiness to hold exactly the page
  // registry. Turning it into an index would break four things to gain one.
  router.get('/sitemap-index.xml', apexOnly, async (_req, res) => {
    const b = config.baseUrl.replace(/\/$/, '');
    const now = new Date().toISOString().split('T')[0];
    const sitemaps = [`${b}/sitemap.xml`];

    // seo.announce_apps off leaves the app hosts out of the index. Each app still serves its own
    // sitemap and robots.txt; the node just stops pointing a crawler at them (aimeat.io, 2026-10-01,
    // while Bing held the domain at "Discovered but not crawled").
    if (config.appHost && config.seoAnnounceApps) {
      // The anonymous view: no viewerGhii and no adminView, so parked and operator-hidden apps are
      // already excluded by storage.
      const [{ apps }, sites] = await Promise.all([
        storage.listApps({ limit: 1000, sort: 'newest' }),
        storage.listSubdomainSites(),
      ]);
      const subFor = new Map<string, string>();
      for (const s of sites) {
        if (s.enabled && s.kind === 'app' && s.target) subFor.set(s.target, s.subdomain);
      }
      for (const app of apps) {
        // The gate that used to be written out here moved into appSeoIndexable, along with the
        // three decisions it did not make: the operator's per-app block, the owner's own switch,
        // and the review mode. Four surfaces ask this question and all four must agree, so none of
        // them recomputes it. Its first step is the gated-app rule this line used to be.
        // Listable, not only indexable: an app with no description of its own stays out of the
        // index (TARGET-089 Y2); the operator sees which ones in the SEO status.
        if (!appSeoListable(app, config)) continue;
        const owner = localAccountName(app.ownerGaii);
        // The app's primary own address when it has one (services/app-domains/): the address the
        // app's canonical links name.
        const primary = primaryDomainOf(owner, app.filename);
        if (primary) { sitemaps.push(`https://${primary}/sitemap.xml`); continue; }
        const sub = subFor.get(`${owner}/${app.filename}`);
        if (!sub) continue;
        sitemaps.push(`https://${sub}.${config.appHost}/sitemap.xml`);
      }
    }

    // The people. One sitemap for every portfolio whose owner asked to be findable, listed here
    // rather than inline because it is one document per node rather than one per person.
    sitemaps.push(`${b}/sitemap-portfolios.xml`);
    // The public data packages, one page each (services/datapackage/catalogue-facts.ts).
    sitemaps.push(`${b}/sitemap-datasets.xml`);

    res.type('application/xml').send([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...sitemaps.map((u) => `  <sitemap><loc>${u}</loc><lastmod>${now}</lastmod></sitemap>`),
      '</sitemapindex>',
    ].join('\n'));
  });

  /**
   * The portfolios their owners asked to have found.
   *
   * A page carrying somebody's name and their work is the one place where "listed on this node"
   * and "listed in Google" are genuinely different questions, so they are two switches: `enabled`
   * publishes the portfolio and puts it on the member showcase, `seoIndex` lets a search engine
   * list it. Off until asked, like an app.
   *
   * Empty rather than absent when nobody has asked. A 404 here would read to a crawler as a broken
   * reference from the index that names it.
   */
  router.get('/sitemap-portfolios.xml', apexOnly, async (_req, res) => {
    const b = config.baseUrl.replace(/\/$/, '');
    const now = new Date().toISOString().split('T')[0];
    // The same list the /v1/members page names, read from the page settings alone and kept for a
    // minute: this answers without a sign-in, so it must not read every account's page each time.
    const members = config.seoIndexing === 'off' ? [] : await listSearchableMembers(storage, config);
    const urls = members.map((m) => `${b}/v1/portfolio/${encodeURIComponent(m.username)}`);
    res.type('application/xml').send([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map((u) => `  <url><loc>${u}</loc><lastmod>${now}</lastmod><changefreq>weekly</changefreq><priority>0.6</priority></url>`),
      '</urlset>',
    ].join('\n'));
  });

  /**
   * The public data packages, each at its public page, with the day its newest version was published.
   * A package is public because its owner published it so, which is the consent a search engine
   * listing needs; a members, organism or private package and a withdrawn one are never here. Empty
   * when node-wide discovery is off or the node shows its content to signed-in accounts only.
   */
  router.get('/sitemap-datasets.xml', apexOnly, async (_req, res) => {
    // A copy of another public package is left out: its page names the original (TARGET-094).
    const urls = await indexedDatasetPages(config, storage);
    res.type('application/xml').send([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map((u) => `  <url><loc>${escapeHtml(u.loc)}</loc><lastmod>${escapeHtml(u.lastmod)}</lastmod><changefreq>weekly</changefreq><priority>0.5</priority></url>`),
      '</urlset>',
    ].join('\n'));
  });
}
