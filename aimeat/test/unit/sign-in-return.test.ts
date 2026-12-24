/**
 * @file test/unit/sign-in-return.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent connect pages sign nobody in, and the front page returns a person only to
 *   those two pages. A person with no account once typed an address into the form on the MCP consent
 *   page and waited for a mail that never came (Jouni, 2026-11-04). The return address comes from a
 *   URL anyone can write, so its refusals are tested as a browser reads the address.
 * @version-history
 *   v1.1.0 — 2026-12-23 — The backup approval page is a return address.
 *   v1.0.0 — 2026-11-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signInAddress, signInReturnTarget } from '../../public/js/sign-in-return.js';

const ORIGIN = 'https://node.example.test';
const page = (name: string) => readFileSync(join(__dirname, '..', '..', 'public', name), 'utf-8');
const target = (raw: string) => signInReturnTarget(`?sign_in_return=${encodeURIComponent(raw)}`, ORIGIN);

describe('the return address on the front page', () => {
  it('takes the two connect pages, with their requests', () => {
    expect(target('/v1/oauth/consent?client_id=c&state=s%20t')).toBe('/v1/oauth/consent?client_id=c&state=s%20t');
    expect(target('/v1/agents/verify?code=ABCD-1234')).toBe('/v1/agents/verify?code=ABCD-1234');
  });

  it('takes the page that allows a computer to back up the account, with its request', () => {
    expect(target('/v1/backup-computers/approve?name=Desk&port=50123&state=s')).toBe('/v1/backup-computers/approve?name=Desk&port=50123&state=s');
    expect(target('/v1/backup-computers')).toBeNull();
  });

  it('takes the page that allows a home computer to join, with its request', () => {
    const r = 'A'.repeat(700);
    expect(target(`/v1/home-computers/approve?r=${r}`)).toBe(`/v1/home-computers/approve?r=${r}`);
    expect(target(`/v1/home-computers/account?r=${r}`)).toBe(`/v1/home-computers/account?r=${r}`);
    expect(target('/v1/home-computers')).toBeNull();
  });

  it('takes the Apps page with its view and entry, so an app\'s page opens again after the sign-in', () => {
    expect(target('/v1/appcat?view=get&entry=tosite%3A%3Aalice')).toBe('/v1/appcat?view=get&entry=tosite%3A%3Aalice');
    expect(target('/v1/appcat/../profile')).toBeNull();
  });

  it('survives the address the connect page builds', () => {
    const path = '/v1/oauth/consent?client_id=c&redirect_uri=http%3A%2F%2F127.0.0.1%3A63855%2Fcb&resource=https%3A%2F%2Fa%2Fmcp';
    const search = signInAddress(path, 'fi').split('?').slice(1).join('?');
    expect(signInReturnTarget(`?${search}`, ORIGIN)).toBe(path);
    expect(new URLSearchParams(search).get('lang')).toBe('fi');
  });

  it('says nothing when the address names no return', () => {
    expect(signInReturnTarget('', ORIGIN)).toBeNull();
    expect(signInReturnTarget('?wish=x', ORIGIN)).toBeNull();
  });

  it.each([
    ['another site', 'https://evil.example/v1/oauth/consent'],
    ['a protocol-relative address', '//evil.example/v1/oauth/consent'],
    ['a backslash a browser reads as a slash', '/\\evil.example/v1/oauth/consent'],
    ['a tab a browser drops', '/\t/evil.example/v1/oauth/consent'],
    ['a script address', 'javascript:alert(1)'],
    ['another page of this node', '/v1/profile'],
    ['a path that climbs out', '/v1/oauth/consent/../../profile'],
    ['a path under a connect page', '/v1/oauth/consent/more'],
  ])('refuses %s', (_name, raw) => {
    expect(target(raw)).toBeNull();
  });
});

describe('the connect pages', () => {
  it.each(['oauth-consent.html', 'agent-consent.html'])('%s holds no sign-in form and sends a person to the front page', (name) => {
    const html = page(name);
    expect(html).not.toContain('id="loginForm"');
    expect(html).not.toContain('id="linkForm"');
    expect(html).not.toContain('/v1/ghii/login');
    expect(html).not.toContain('/v1/ghii/magic-link');
    expect(html).toContain('location.replace(signInAddress(');
  });

  it.each(['oauth-consent.html', 'agent-consent.html'])('%s says which account is signed in and offers another', (name) => {
    const html = page(name);
    expect(html).toContain('accountLineHtml()');
    expect(html).toContain('useAnotherAccount(');
  });

  it('the device page reads the session for each press, not a stored token', () => {
    const html = page('agent-consent.html');
    expect(html).not.toContain("localStorage.getItem('aimeat_session')");
    expect(html.match(/const jwt = await freshJwt\(\);/g)?.length).toBe(2);
  });
});

describe('what an AI reads before it connects', () => {
  const bootstrap = readFileSync(join(__dirname, '..', '..', 'src', 'routes', 'bootstrap.ts'), 'utf-8');

  it('says to leave a command-line login running, and never to ask for a password in chat', () => {
    expect(bootstrap).toContain('choose_the_path');
    expect(bootstrap).toContain('Never ask the person for a password');
    expect(bootstrap).toContain('that program stops with the command');
    expect(bootstrap).toContain('browser_cannot_reach_127_0_0_1');
  });

  it('no longer tells a person to copy credentials from a page that shows none', () => {
    expect(bootstrap).not.toContain('copy my credentials from the approval page');
  });
});
