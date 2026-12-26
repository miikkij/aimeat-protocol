/**
 * @file public/views/appcat/sections/domain-steps.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of an own domain's five steps the server's answer proves done, and whether the DNS
 *   records are the owner's to add now. Pure, no DOM and no words, so a unit test holds it
 *   (test/unit/appcat-domain-steps.test.ts); the section "Own domains" (domains.js) draws it.
 *
 *   A STEP IS DONE ONLY WHEN THE RECORD SAYS SO, never because a later step is the current one: a domain
 *   an operator suspended stands at step 5 from the start, whatever has happened before (services/
 *   app-domains/internal/suspensions.ts), and one whose DNS went away stands there with wrong records.
 *   1 and 2 (the records, the check): the last check saw them right. 3 (the approval): an operator
 *   approved, or, where none is needed, the steps before it are done. 4 (the certificate): there is
 *   one and it has not ended. 5: the domain is live.
 * @structure domainSteps(dom, now) · asksForRecords(dom)
 * @usage import { domainSteps, asksForRecords } from '/views/appcat/sections/domain-steps.js';
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of domains.js, where every step below the current one was done.
 */

/**
 * The five steps of one domain (services/app-domains/view.ts domainToApi). `now` marks the step whose
 * turn it is; it is never done as well.
 * @param {any} dom
 * @param {number} [now] the time to compare the certificate's end with
 * @returns {Array<{ n: number, done: boolean, now: boolean }>}
 */
export function domainSteps(dom, now = Date.now()) {
  const live = dom.state === 'live';
  const dns = dom.dns || {};
  const waitsForDns = dom.state === 'waiting_dns' || dom.state === 'failing';
  const records = live || (!waitsForDns && !!dns.points_here && (!!dns.txt || !!dom.verified_at));
  const approval = dom.approval || {};
  const approved = approval.required ? approval.status === 'approved' : records;
  const cert = dom.certificate || {};
  const certificate = cert.status === 'issued' && (!cert.expires_at || Date.parse(cert.expires_at) > now);
  const done = [records, records, approved, certificate, live];
  const current = live ? 0 : dom.turn.step;
  return done.map((yes, i) => ({ n: i + 1, done: yes && i + 1 !== current, now: i + 1 === current }));
}

/** The owner adds or corrects the records now: the domain waits for them, or the server stopped it because they went wrong. */
export function asksForRecords(dom) {
  return dom.state === 'waiting_dns' || dom.state === 'failing'
    || (dom.state === 'suspended' && !!dom.suspended && dom.suspended.by === 'node');
}
