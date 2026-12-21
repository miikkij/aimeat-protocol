/**
 * @file src/services/app/error-report-script.ts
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
 *   person. An error from a browser extension and the bare "Script error." of a script on another
 *   origin (which carries nothing) are not sent.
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
 * @structure ERRORS_MARK · MAX_PER_PAGE · MAX_FAILED_LOADS · appErrorReportsOn · servedErrorReportsOn · errorReportSnippet
 * @usage if (servedErrorReportsOn(config, app.manifest)) html += errorReportSnippet(config.baseUrl, ownerGhii, filename);
 * @version-history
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

/** A value made safe to sit inside a script element as a JSON string literal. */
const literal = (v: string): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028|\u2029/g, '');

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
function foreign(s){return /^(chrome|moz|safari|ms-browser)-extension:/i.test(String(s||''))}
function send(k,m,s,l,c,st){try{
m=String(m||'').slice(0,600);if(!m)return;
if(/^Script error\\.?$/i.test(m)&&!s)return;
if(foreign(s)||/(chrome|moz|safari)-extension:\\/\\//i.test(String(st||'')))return;
var key=k+'|'+m+'|'+bare(s)+'|'+(l||'');if(seen[key]||n>=${MAX_PER_PAGE})return;seen[key]=1;n++;
var lines=String(st||'').split('\\n').slice(0,8),out=[];
for(var i=0;i<lines.length;i++)out.push(lines[i].replace(/(https?:\\/\\/[^\\s?#)]+)[?#][^\\s)]*/g,'$1').slice(0,300));
var body=JSON.stringify({o:O,a:A,k:k,m:m,s:bare(s),l:typeof l==='number'?l:null,c:typeof c==='number'?c:null,st:out.join('\\n'),
si:who(),fl:loads(),off:navigator.onLine===false?1:0});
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
