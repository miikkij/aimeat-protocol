/**
 * @file test/unit/appcat-domain-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The five steps the App Catalog shows for an own domain
 *   (public/views/appcat/sections/domain-steps.js): a step is ticked only when the server's answer
 *   proves it. A suspended domain stands at step 5, and the section ticked the four before it for a
 *   name that had no DNS records and no certificate.
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { domainSteps, asksForRecords } from '../../public/views/appcat/sections/domain-steps.js';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const RIGHT = { txt: true, points_here: true };
const NONE = { txt: false, points_here: false };
const CERT = { status: 'issued', expires_at: '2027-03-01T00:00:00.000Z' };
const NO_CERT = { status: 'none', expires_at: null };
const NOT_NEEDED = { required: false, status: 'not_needed' };

type Dom = Record<string, unknown>;
const dom = (over: Dom): Dom => ({ approval: NOT_NEEDED, certificate: NO_CERT, dns: NONE, verified_at: null, suspended: null, ...over });
/** The steps ticked and the current one, e.g. '123>4'. */
const drawn = (d: Dom): string => {
  const steps = domainSteps(d, NOW) as Array<{ n: number; done: boolean; now: boolean }>;
  return `${steps.filter(s => s.done).map(s => s.n).join('')}>${steps.filter(s => s.now).map(s => s.n).join('')}`;
};
const suspended = (by: string, over: Dom = {}): Dom => dom({ state: 'suspended', turn: { step: 5 }, suspended: { by, reason: 'x' }, ...over });

describe('the steps of an own domain', () => {
  it('ticks nothing for a suspended name with no records, no approval and no certificate', () => {
    expect(drawn(suspended('operator'))).toBe('>5');
    expect(drawn(suspended('operator', { dns: null }))).toBe('>5');
    expect(drawn(suspended('operator', { approval: { required: true, status: 'waiting' } }))).toBe('>5');
  });

  it('ticks for a suspended domain what had happened before: all four when it was live, three without a certificate', () => {
    const was = { dns: RIGHT, verified_at: '2026-12-01T00:00:00.000Z' };
    expect(drawn(suspended('oscar@node', { ...was, certificate: CERT }))).toBe('1234>5');
    expect(drawn(suspended('oscar@node', was))).toBe('123>5');
    expect(drawn(suspended('oscar@node', { ...was, certificate: { status: 'issued', expires_at: '2026-12-01T00:00:00.000Z' } }))).toBe('123>5');
    // The proof record may go after the first check; the domain was verified and still points here.
    expect(drawn(suspended('oscar@node', { ...was, dns: { txt: false, points_here: true }, certificate: CERT }))).toBe('1234>5');
  });

  it('does not tick the records of a domain whose DNS went away', () => {
    const away = { dns: { txt: true, points_here: false }, verified_at: '2026-12-01T00:00:00.000Z', certificate: CERT };
    expect(drawn(dom({ state: 'failing', turn: { step: 5 }, ...away }))).toBe('4>5');
    expect(drawn(suspended('node', away))).toBe('4>5');
  });

  it('goes through the steps in order as before', () => {
    expect(drawn(dom({ state: 'waiting_dns', turn: { step: 1 } }))).toBe('>1');
    expect(drawn(dom({ state: 'waiting_dns', turn: { step: 1 }, dns: { txt: true, points_here: false } }))).toBe('>1');
    const right = { dns: RIGHT, verified_at: '2026-12-22T11:00:00.000Z' };
    expect(drawn(dom({ state: 'waiting_approval', turn: { step: 3 }, ...right, approval: { required: true, status: 'waiting' } }))).toBe('12>3');
    expect(drawn(dom({ state: 'waiting_certificate', turn: { step: 4 }, ...right }))).toBe('123>4');
    expect(drawn(dom({ state: 'waiting_certificate', turn: { step: 4 }, ...right, approval: { required: true, status: 'approved' } }))).toBe('123>4');
    expect(drawn(dom({ state: 'live', turn: { step: 5 }, ...right, certificate: CERT }))).toBe('12345>');
  });

  it('ticks an approval given in advance, and never one that was declined or has ended', () => {
    expect(drawn(dom({ state: 'waiting_dns', turn: { step: 1 }, approval: { required: true, status: 'approved' } }))).toBe('3>1');
    expect(drawn(dom({ state: 'declined', turn: { step: 3 }, approval: { required: true, status: 'declined' } }))).toBe('>3');
    expect(drawn(dom({ state: 'ended', turn: { step: 3 }, dns: RIGHT, certificate: CERT, approval: { required: true, status: 'approved' } }))).toBe('124>3');
  });

  it('asks for the records only when they are the owner\'s to add or correct', () => {
    expect(asksForRecords(dom({ state: 'waiting_dns' }))).toBe(true);
    expect(asksForRecords(dom({ state: 'failing' }))).toBe(true);
    expect(asksForRecords(suspended('node'))).toBe(true);
    expect(asksForRecords(suspended('operator'))).toBe(false);
    expect(asksForRecords(dom({ state: 'live' }))).toBe(false);
  });
});
