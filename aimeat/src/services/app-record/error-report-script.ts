/**
 * @file src/services/app-record/error-report-script.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The script the node adds to every served app page so its owner hears of an uncaught
 *   error: a `window` error event or an unhandled promise rejection. Each distinct error is sent once
 *   per page load, at most MAX_PER_PAGE of them, to `POST /v1/signals/errors` with `sendBeacon` (or a
 *   `fetch` with keepalive where the browser has no beacon). The node counts them in one record per
 *   app (error-reports.ts).
 *
 *   WHAT IT SENDS: the error's message, the address of the script it came from with its query cut,
 *   the line and column, the first lines of the stack, the owner and the app. No page content, no
 *   input value, no cookie, no identifier; the node takes out what a message may still carry of a
 *   person. Not sent, because they are the browser's and not the app's: an error from a script on a
 *   scheme no app serves from (a browser extension, an in-app browser's iabjs://), the ResizeObserver
 *   loop notice, and the bare "Script error." of a script on another origin (which carries nothing).
 *   The node applies the same rule (error-reports.ts, notTheApps), also to a page served before it.
 *
 *   AND A NOTICE FOR THE PERSON. When an error comes and one of the page's /v1/libs scripts did not
 *   load (or the error is "AIMEAT is not defined", which only a missing library gives), the page is
 *   in pieces: the script puts one notice at the bottom of the page, in the page's language, with a
 *   button that reloads it (RELOAD_WORDS). Once per page load, never for an error of the app's own
 *   code. It comes with the reporter, so an app whose reports are switched off shows none.
 *
 *   AND WHAT SURROUNDED IT: one number for the page's sign-in (`si`: 0 none, 1 signed in, 2 the app's
 *   owner, -1 storage blocked), read from the session the auth library stores (`aimeat_session`) by
 *   comparing its GHII with the app's owner, so no identity leaves the page; the scripts and
 *   stylesheets that failed to load before the error (`fl`, a capture-phase listener, at most
 *   MAX_FAILED_LOADS, each with the HTTP status the Resource Timing entry gives where the browser
 *   has `responseStatus`, plus any script or stylesheet whose entry says 400 or more, or 0 on the
 *   page's own origin (no answer), which also finds one that failed before this script was in the
 *   page, because the node puts it at the end of the head); and `off` when the browser says it is
 *   offline. An app whose libraries
 *   did not load reports "AIMEAT is not defined" from its own code, and these say why.
 *
 *   Plain ES5, so it runs in every browser an app runs in, written once per served page with the owner
 *   and the app as JSON string literals, as the behaviour script is (visibility/behaviour-script.ts).
 *
 *   TWO SWITCHES. The node's AIMEAT_APP_ERRORS (config.appErrorsEnabled) and the owner's per-app
 *   marks.errorReports; servedErrorReportsOn asks both, for serving and for the report route alike.
 * @structure ERRORS_MARK · MAX_PER_PAGE · MAX_FAILED_LOADS · appErrorReportsOn · servedErrorReportsOn ·
 *   RELOAD_WORDS · errorReportSnippet
 * @usage if (servedErrorReportsOn(config, app.manifest)) html += errorReportSnippet(config.baseUrl, ownerGhii, filename);
 * @version-history
 *   v1.3.0 — 2026-12-21 — An in-app browser's own script and the ResizeObserver loop notice are not
 *     sent; a page whose /v1/libs script did not load tells the person to reload it (Jouni, 2026-12-21).
 *   v1.2.0 — 2026-12-21 — Each report carries the page's sign-in state, its failed loads and whether
 *     the browser was offline (si, fl, off).
 *   v1.1.0 — 2026-12-20 — appErrorReportsOn and servedErrorReportsOn: the node's switch and the owner's
 *     per-app one (marks.errorReports).
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppManifest } from '../../storage/types/apps.js';

/** The owner's per-app switch (marks.errorReports). Absent = on. */
export function appErrorReportsOn(m: AppManifest | undefined | null): boolean {
  return m?.marks?.errorReports !== false;
}

/**
 * Whether the node collects this app's page errors: the node's switch first (AIMEAT_APP_ERRORS), then
 * the owner's per-app one. Serving and the report route ask this one function.
 */
export function servedErrorReportsOn(config: Pick<AimeatConfig, 'appErrorsEnabled'>, m?: AppManifest | null): boolean {
  return config.appErrorsEnabled !== false && appErrorReportsOn(m);
}

/** The attribute the script element carries; services/app/serve-marks-strip.ts takes it back out of a served copy. */
export const ERRORS_MARK = 'data-aimeat-errors';

/** The most errors one page load sends; a page in a loop of errors costs the node this many calls. */
export const MAX_PER_PAGE = 10;

/** The most failed scripts and stylesheets one page load remembers and sends with each error. */
export const MAX_FAILED_LOADS = 5;

/** A value made safe to sit inside a script element as a JSON literal, every character outside ASCII escaped. */
const literal = (v: unknown): string => JSON.stringify(v)
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028|\u2029/g, '')
  .replace(/[^\x20-\x7e]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));

/**
 * The notice a person sees when a /v1/libs script of the page did not load and the app's code then
 * broke (Jouni, 2026-12-21): the page is in pieces and a reload is what mends it. By the page's
 * language (its lang, else the browser's), English otherwise: the text and the button.
 */
export const RELOAD_WORDS: Readonly<Record<'en' | 'fi' | 'es', readonly [string, string]>> = {
  en: ['Part of this page did not load.', 'Reload the page'],
  fi: ['Osa sivusta ei latautunut.', 'Lataa sivu uudelleen'],
  es: ['Una parte de la página no se ha cargado.', 'Recargar la página'],
};

/** The notice's look: neutral, above the node's marks at the bottom, on top of the app. */
const NOTICE_CSS = 'position:fixed;left:12px;right:12px;bottom:calc(var(--aimeat-chrome-bottom,0px) + 12px);z-index:2147483646;'
  + 'display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:center;padding:10px 14px;border-radius:8px;'
  + 'background:#1d1d1f;color:#fff;font:15px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3)';
const BUTTON_CSS = 'font:inherit;padding:6px 12px;border:0;border-radius:6px;background:#fff;color:#1d1d1f;cursor:pointer';

/** The script element for one served app page. */
export function errorReportSnippet(baseUrl: string, ownerGhii: string, filename: string): string {
  const beacon = `${baseUrl.replace(/\/+$/, '')}/v1/signals/errors`;
  return `<script ${ERRORS_MARK}>(function(){try{
if(window.__aimeatErrors)return;window.__aimeatErrors=1;
var B=${literal(beacon)},O=${literal(ownerGhii)},A=${literal(filename)},seen={},n=0,F=[];
function bare(u){u=String(u||'');var q=u.search(/[?#]/);return (q<0?u:u.slice(0,q)).slice(0,300)}
window.addEventListener('error',function(e){try{var t=e&&e.target;if(!t||t===window||t.nodeType!==1)return;
if(t.tagName!=='SCRIPT'&&t.tagName!=='LINK')return;var u=t.src||t.href;if(u&&F.length<${MAX_FAILED_LOADS})F.push(String(u))}catch(_){}},true);
function who(){try{var s=JSON.parse(localStorage.getItem('aimeat_session')||'null');return !s?0:(s.ghii===O?2:1)}catch(_){return -1}}
function loads(){var out=[];for(var i=0;i<F.length;i++){var st=null;try{var en=performance.getEntriesByName(F[i]),x=en&&en[en.length-1];
if(x&&typeof x.responseStatus==='number')st=x.responseStatus}catch(_){}out.push({u:bare(F[i]),s:st})}
try{var r=performance.getEntriesByType('resource');for(var j=0;j<r.length&&out.length<${MAX_FAILED_LOADS};j++){var y=r[j];
if((y.initiatorType==='script'||y.initiatorType==='link')&&(y.responseStatus>=400||(y.responseStatus===0&&String(y.name).indexOf(location.origin+'/')===0))&&F.indexOf(y.name)<0)
out.push({u:bare(y.name),s:y.responseStatus})}}catch(_){}
return out}
function foreign(s){s=String(s||'');return /^[a-z][a-z0-9+.-]*:/i.test(s)&&!/^(https?|blob|data|about|file):/i.test(s)}
function libs(fl,m){for(var i=0;i<fl.length;i++)if(String(fl[i].u).indexOf('/v1/libs/')>=0)return 1;return /AIMEAT is not defined/.test(m)}
var noted=0;
function note(){try{if(noted)return;var d=document,b=d&&d.body;if(!b){if(d&&d.addEventListener)d.addEventListener('DOMContentLoaded',note);return}noted=1;
var L=String((d.documentElement&&d.documentElement.lang)||navigator.language||'').slice(0,2).toLowerCase();
var W=${literal(RELOAD_WORDS)}[L]||${literal(RELOAD_WORDS.en)};
var x=d.createElement('div');x.setAttribute('role','alert');x.setAttribute('data-aimeat-reload','');x.style.cssText=${literal(NOTICE_CSS)};
var t=d.createElement('span');t.textContent=W[0];var k=d.createElement('button');k.type='button';k.textContent=W[1];k.style.cssText=${literal(BUTTON_CSS)};
k.addEventListener('click',function(){location.reload()});x.appendChild(t);x.appendChild(k);b.appendChild(x)}catch(_){}}
function send(k,m,s,l,c,st){try{
m=String(m||'').slice(0,600);if(!m)return;
if(/^Script error\\.?$/i.test(m)&&!s)return;
if(foreign(s)||/(chrome|moz|safari)-extension:\\/\\//i.test(String(st||'')))return;
if(/^(Uncaught )?ResizeObserver loop /i.test(m))return;
var fl=loads();if(libs(fl,m))note();
var key=k+'|'+m+'|'+bare(s)+'|'+(l||'');if(seen[key]||n>=${MAX_PER_PAGE})return;seen[key]=1;n++;
var lines=String(st||'').split('\\n').slice(0,8),out=[];
for(var i=0;i<lines.length;i++)out.push(lines[i].replace(/(https?:\\/\\/[^\\s?#)]+)[?#][^\\s)]*/g,'$1').slice(0,300));
var body=JSON.stringify({o:O,a:A,k:k,m:m,s:bare(s),l:typeof l==='number'?l:null,c:typeof c==='number'?c:null,st:out.join('\\n'),
si:who(),fl:fl,off:navigator.onLine===false?1:0});
if(navigator.sendBeacon)navigator.sendBeacon(B,body);
else if(window.fetch)fetch(B,{method:'POST',body:body,keepalive:true,headers:{'Content-Type':'text/plain'}})['catch'](function(){});
}catch(_){}}
window.addEventListener('error',function(e){if(!e||e.target&&e.target!==window&&e.target.nodeType===1)return;
var er=e.error;send('error',e.message||(er&&er.message),e.filename,e.lineno,e.colno,er&&er.stack)});
window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;
var m=r&&r.message?r.message:(typeof r==='string'?r:(r?String(r):'Unhandled rejection'));
send('rejection',m,'',null,null,r&&r.stack)});
}catch(_){}})();</script>`;
}
