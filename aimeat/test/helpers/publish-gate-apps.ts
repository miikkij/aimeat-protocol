/**
 * @file test/helpers/publish-gate-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sample apps the publish gate suite sends: one that follows the build specification, and one
 *   for each defect the gate has to find. APPFILE stands for the filename and app() fills it in.
 * @structure
 *   - GOOD_APP: follows the specification
 *   - app(): an app source with its filename filled in
 *   - DEAD_URL_APP, BROKEN_JS_APP, HARDCODED_THEME_APP: GOOD_APP with one defect each
 * @usage
 *   import { app, BROKEN_JS_APP } from './helpers/publish-gate-apps.js';
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved unchanged out of its suite, which passed the line limit.
 */
/** An app that follows the spec: real library URLs, platform theme, the head declarations. */
export const GOOD_APP = [
    '<!DOCTYPE html><html lang="en"><head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content">',
    '<meta name="aimeat-app" content="APPFILE">',
    '<meta name="aimeat-scopes" content="memory:read memory:write">',
    '<meta name="aimeat-locales" content="en fi">',
    '<link rel="stylesheet" href="/lib/aimeat-theme.css">',
    '<style>.card{background:var(--color-base-200);display:grid;grid-template-columns:minmax(0,1fr)}.card>*{min-width:0}</style>',
    '</head><body style="overflow-x:clip"><div id="login"></div><div class="card">ok</div>',
    '<script src="/v1/libs/aimeat-auth.js"></' + 'script>',
    '<script>',
    'AIMEAT.auth.mountLoginButton("#login", { onLogin: start });',
    'async function start() {',
    '  const { items } = await AIMEAT.data.list({ prefix: "gate.", ownerScope: true, meta: true });',
    '  await AIMEAT.data.set("gate.seen", items.length);',
    '}',
    '</' + 'script></body></html>',
].join('\n');

export const app = (filename: string, html = GOOD_APP) => html.split('APPFILE').join(filename);

/** The first defect from the incident: a library URL that does not exist on this node. */
export const DEAD_URL_APP = GOOD_APP.replace('/v1/libs/aimeat-auth.js', '/lib/aimeat-auth.js');

/** An inline script the browser would stop at. */
export const BROKEN_JS_APP = GOOD_APP.replace('const { items } =', 'const { items = =');

/** The second defect: its own light/dark, past the platform tokens. */
export const HARDCODED_THEME_APP = GOOD_APP
    .replace('<link rel="stylesheet" href="/lib/aimeat-theme.css">', '')
    .replace('<style>.card{background:var(--color-base-200);',
        '<style>:root{--bg:#ffffff;--fg:#111111;--card:#f4f4f4;--line:#dddddd;--brand:#2266cc}'
        + '@media (prefers-color-scheme: dark){:root{--bg:#121212;--fg:#eeeeee;--card:#1e1e1e}}'
        + 'body{background:#ffffff;color:#111111}.card{background:#f4f4f4;');
