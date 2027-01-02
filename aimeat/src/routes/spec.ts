/**
 * @file src/routes/spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Serves the canonical OpenAPI contract and interactive API docs — GET /v1/spec returns
 *   openapi.yaml as text/yaml; GET /v1/docs renders a Swagger UI page pointed at /v1/spec, with the
 *   Swagger UI bundle and stylesheet the node vendors under /lib/swagger-ui-dist@<version>/.
 *
 * @structure
 *   - specRouter(): mounts GET /v1/spec (locates + serves openapi.yaml) and GET /v1/docs (Swagger UI)
 *   - GET /v1/specs/:name: a public record contract as text/markdown; GET /docs/specs/:name redirects there
 *
 * @version-history
 *   2027-01-02 — /v1/spec on a deployment without the file answers the response envelope (Core 2027-01, HTTP-01).
 *   v1.7.0 — 2026-12-20 — /v1/docs for the keyboard and screen readers (ACCESSIBILITY.md): a skip link
 *     and one main region, one h1 (the hidden one goes when Swagger UI draws its own), a name on the
 *     server choice, a focus ring on every control, and contrast and target sizes at WCAG 2.2 AA, all
 *     in the page's own styles over the vendored Swagger UI.
 *   v1.6.2 — 2026-12-11 — /v1/docs styles its endpoint index and hides its h1 as its class says, and when the Swagger bundle does not load
 *     (Safari before 16.4 cannot parse its regular expressions) the index stays and says so.
 *   v1.6.1 — 2026-12-11 — Swagger UI 5.36.0 (/lib/swagger-ui-dist@5.36.0/).
 *   v1.6.0 — 2026-11-09 — /v1/docs and its markdown: the canonical address comes from canonicalPageUrl (data/public-pages.ts): the main node's for a page this node repeats (seo.primary_node_url, TARGET-094).
 *   v1.5.0 — 2026-11-01 — /v1/docs loads Swagger UI 5.34.1 from the node's own /lib/ instead of
 *     unpkg.com by the range @5 with no integrity, and its CSP names no outside host
 *     (secaudit2026oct31w2 round 10b, W2-5).
 *   v1.4.0 — 2026-10-11 — GET /v1/specs/:name serves the public record contracts that signals,
 *     visibility and tracked-response records name in their `spec` field, and the old
 *     /docs/specs/:name address those records carried redirects to it.
 *   v1.3.0 — 2026-09-28 — The file is found by services/node-docs/openapi-file.ts, which also looks where a
 *     packaged install keeps it (dist/openapi.yaml); every packaged node answered 404 here.
 *   v1.2.0 — 2026-09-24 — /v1/docs carries the operation index as HTML (services/node-docs/api-index.ts) until
 *     Swagger UI has drawn; Bingbot read 25 words on this page.
 *   v1.1.0 — 2026-07-28 — The /v1/docs shell carries the head metadata every other public page has
 *     — lang, description, og:*, canonical, JSON-LD, one h1 — plus the agent-footer links. It had
 *     none of it, which made the page an agent is most likely to land on the worst-described on the
 *     node (agent-readability phases 06 + 08)
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router } from 'express';
import { readFileSync } from 'node:fs';
import type { AimeatConfig } from '../config.js';
import { canonicalPageUrl, findPublicPage } from '../data/public-pages.js';
import { prefersMarkdown, sendMarkdown } from '../services/node-docs/markdown-negotiation.js';
import { renderPageMarkdown } from './markdown-mirrors.js';
import { apiIndexHtml } from '../services/node-docs/api-index.js';
import { findOpenApiFile } from '../services/node-docs/openapi-file.js';
import { findContractDoc, PUBLIC_CONTRACTS } from '../services/node-docs/contract-docs.js';
import { error } from '../middleware/envelope.js';

/** The vendored Swagger UI (public/lib/VENDORED.md). A new version is a new directory. */
const SWAGGER_UI = '/lib/swagger-ui-dist@5.36.0';

export function specRouter(config: AimeatConfig): Router {
  const router = Router();

  // GET /v1/spec — serve the OpenAPI spec
  router.get('/v1/spec', (_req, res) => {
    const path = findOpenApiFile();
    if (path) {
      res.type('text/yaml').send(readFileSync(path, 'utf-8'));
      return;
    }

    res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'OpenAPI spec not found'));
  });

  // GET /v1/specs/:name — a public record contract, the address a self-describing record's `spec`
  // field names (services/node-docs/contract-docs.ts). Open: any node or AI reading such a record fetches it.
  router.get('/v1/specs/:name', (req, res) => {
    const path = findContractDoc(req.params.name as string);
    if (!path) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No contract named ${req.params.name as string}. This node serves: ${PUBLIC_CONTRACTS.join(', ')}.`));
      return;
    }
    res.set('Access-Control-Allow-Origin', '*');
    res.type('text/markdown; charset=utf-8').send(readFileSync(path, 'utf-8'));
  });

  // GET /docs/specs/:name — the address records stored before 2026-10-11 carry. It never resolved;
  // it now redirects to the served contract, so those records describe themselves too.
  router.get('/docs/specs/:name', (req, res) => {
    const name = req.params.name as string;
    if (!findContractDoc(name)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No contract named ${name}.`));
      return;
    }
    res.redirect(301, `/v1/specs/${encodeURIComponent(name)}`);
  });

  // GET /v1/docs — Swagger UI from the node's own /lib/; the CSP names no outside host
  router.get('/v1/docs', (_req, res) => {
    const nonce = (res.locals.cspNonce as string) || '';
    // Markdown for Agents: the Swagger shell is an empty div until scripts run, so a client that
    // prefers markdown gets the authored page rendering instead of a document with no content.
    res.vary('Accept');
    const docsPage = findPublicPage('/v1/docs');
    if (docsPage?.markdown && (prefersMarkdown(_req) || _req.query.format === 'md')) {
      res.set('Link', `<${canonicalPageUrl(docsPage, config)}>; rel="canonical"`);
      sendMarkdown(res, renderPageMarkdown(docsPage, config));
      return;
    }

    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; '));
    // This shell is not the SPA, so it gets none of the SPA's head metadata. Left bare it was the
    // worst-described page on the node — no language, no description, no headings — which is
    // unfortunate for the one page an agent looking for the API is most likely to land on.
    const page = findPublicPage('/v1/docs');
    const b = config.baseUrl;
    const title = page?.title ?? 'AIMEAT API documentation';
    const desc = page?.description ?? 'Browsable reference for every AIMEAT endpoint.';
    // The main node's address when this node repeats its pages (seo.primary_node_url, TARGET-094).
    const canonical = canonicalPageUrl(page ?? { path: '/v1/docs' }, config);
    res.type('text/html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <title>${title}</title>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <meta name="description" content="${desc}"/>
  <meta property="og:title" content="${title}"/>
  <meta property="og:description" content="${desc}"/>
  <meta property="og:type" content="website"/>
  <meta property="og:url" content="${canonical}"/>
  <link rel="canonical" href="${canonical}">
  <link rel="alternate" type="text/markdown" href="${b}/v1/docs.md">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/css/theme.css">
  <link rel="stylesheet" href="${SWAGGER_UI}/swagger-ui.css" />
  <style>
    .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
      clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    #api-index { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      max-width: 960px; margin: 0 auto; padding: 24px 20px 48px; line-height: 1.5; color: #1b1b1f; }
    #api-index h2 { font-size: 1.25rem; margin: 2rem 0 0.25rem; }
    #api-index p { margin: 0 0 0.5rem; color: #4a4b52; }
    #api-index ul { margin: 0; padding-left: 1.25rem; }
    #api-index code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.875em;
      background: #f2f2f5; padding: 1px 4px; border-radius: 3px; }
    #api-index .api-index-note { padding: 12px 16px; background: #fff8e1; border: 1px solid #e8d48a; border-radius: 6px;
      color: #1b1b1f; }
    /* Accessibility (ACCESSIBILITY.md): the page's own rules over the vendored Swagger UI, which is not
       edited. A skip link past the top bar, a focus ring on every control, and text and links that
       meet WCAG 2.2 AA (contrast 4.5:1, a target of at least 24 px). */
    .skip-link { position: fixed; left: 12px; top: -200px; z-index: 10000; padding: 10px 16px; background: #1b1b1f;
      color: #fff; font-weight: 600; text-decoration: none; border: 3px solid #e8564a; }
    .skip-link:focus { top: 12px; }
    #content:focus { outline: none; }
    .swagger-ui button:focus-visible, .swagger-ui a:focus-visible, .swagger-ui select:focus-visible,
    .swagger-ui input:focus-visible, .swagger-ui textarea:focus-visible, .swagger-ui summary:focus-visible {
      outline: 3px solid #c2362b !important; outline-offset: 2px; }
    .swagger-ui .info .title small pre, .swagger-ui .info .title small.version-stamp pre { color: #fff; }
    .swagger-ui .info .title small { background: #4a4b52; }
    .swagger-ui .info .title small.version-stamp { background: #2f6b3a; }
    .swagger-ui .info__contact a, .swagger-ui .info .link { display: inline-block; min-height: 24px; padding: 2px 0; }
    .swagger-ui a, .swagger-ui .info a, .swagger-ui .info .url, .swagger-ui .info .link { color: #1f5fb8; }
  </style>
  <script type="application/ld+json" nonce="${nonce}">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'TechArticle',
    headline: title, description: desc, url: `${b}/v1/docs`,
    dateModified: new Date().toISOString().split('T')[0],
  })}</script>
</head>
<body>
  <a class="skip-link" href="#content">Skip to content</a>
  ${/* Swagger UI draws its own <main>; when it does not load, the index is the page's main (below). */''}
  <div id="content" tabindex="-1">
  <h1 class="visually-hidden" id="api-title">${title}</h1>
  <div id="swagger-ui"></div>
  <div id="api-index">${apiIndexHtml()}</div>
  </div>
  <footer class="agent-footer">
    <a href="${b}/v1/glossary">Glossary</a>
    <a href="${b}/sitemap.md">Site map</a>
    <a href="${b}/llms.txt">llms.txt</a>
    <a href="${b}/AGENTS.md">AGENTS.md</a>
    <a href="${b}/v1/spec">API contract</a>
  </footer>
  <script src="${SWAGGER_UI}/swagger-ui-bundle.js"></script>
  <script nonce="${nonce}">
    if (typeof SwaggerUIBundle === 'function') {
      SwaggerUIBundle({ url: '/v1/spec', dom_id: '#swagger-ui', deepLinking: true,
        onComplete: function () {
          var i = document.getElementById('api-index'); if (i) i.remove();
          // Swagger UI draws the contract's title as its own h1; the hidden one is for the index only.
          var t = document.getElementById('api-title'); if (t) t.remove();
          // The server choice is a select with a visible "Servers" heading and no label of its own.
          var s = document.getElementById('servers'); if (s && !s.getAttribute('aria-label')) s.setAttribute('aria-label', 'Server');
        } });
    } else {
      // The bundle did not load (Safari before 16.4 cannot parse it): the index stays, and says so.
      var i = document.getElementById('api-index');
      if (i) {
        i.setAttribute('role', 'main');
        var note = document.createElement('p');
        note.className = 'api-index-note';
        var link = document.createElement('a');
        link.href = '/v1/spec';
        link.textContent = '/v1/spec';
        note.appendChild(document.createTextNode('This browser cannot show the interactive API reference, so here is the list of every endpoint. The full contract is at '));
        note.appendChild(link);
        note.appendChild(document.createTextNode('.'));
        i.insertBefore(note, i.firstChild);
      }
    }
  </script>
</body>
</html>`);
  });

  return router;
}
