/**
 * @file test/unit/email-invite-first-action.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An invitation email has one first action. Its button comes right after what the
 *   invitation is, before the inviter's message, and a message that carries a link of its own gets a
 *   line saying the invitation goes first. An app wrote its start page link into the message, the
 *   message stood above the button, and the reader met two links with nothing saying which one to
 *   press first (chat walk, 2026-12-14).
 * @structure organism invitation (html, text, three languages) · contact invitation · a message without a link
 * @usage pnpm exec vitest run test/unit/email-invite-first-action.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { inviteEmailHtml, contactInviteEmail } from '../../src/services/email/templates.js';

const ACCEPT = 'https://node.test/v1/invite?token=abc123';
const START = 'https://family-start.apps.node.test/?o=org1';
const args = (message: string | null) => ({
  orgName: 'Annan perhe', inviterName: 'Anna', acceptUrl: ACCEPT,
  workspaces: [{ ws: 'ws-1', role: 'contributor', name: 'Koti' }],
  message, expiresLabel: '2026-12-28',
});

describe('the organism invitation has one first action', () => {
  it('the button comes before the inviter\'s message, and a message with a link says the invitation goes first', () => {
    const { html } = inviteEmailHtml(args(`Hei Jari! Avaa tämä linkki: ${START}`), 'en');
    const button = html.indexOf(`href="${ACCEPT.replace(/&/g, '&amp;')}" class="btn"`);
    const message = html.indexOf(START);
    const note = html.indexOf('Accept the invitation first.');
    expect(button).toBeGreaterThan(0);
    expect(message).toBeGreaterThan(button);
    expect(note).toBeGreaterThan(message);
    // The start page is never a second button: the message is the inviter's text, shown as written.
    expect(html.match(/class="btn"/g)).toHaveLength(1);
  });

  it('the plain text names the button\'s words beside the address, before the message', () => {
    const { text } = inviteEmailHtml(args(`Open this link: ${START}`), 'en');
    const action = text.indexOf(`Accept invitation: ${ACCEPT}`);
    expect(action).toBeGreaterThan(0);
    expect(text.indexOf(START)).toBeGreaterThan(action);
    expect(text).toContain('Accept the invitation first. A link in the message works for you once you have joined.');
  });

  it('says it in Finnish and Spanish too', () => {
    expect(inviteEmailHtml(args(`Avaa: ${START}`), 'fi').html).toContain('Hyväksy ensin kutsu.');
    expect(inviteEmailHtml(args(`Abre: ${START}`), 'es').html).toContain('Primero acepta la invitación.');
  });

  it('EDGE: a message without a link gets no note, and no message gets none either', () => {
    expect(inviteEmailHtml(args('Tervetuloa mukaan!'), 'fi').html).not.toContain('Hyväksy ensin kutsu.');
    expect(inviteEmailHtml(args(null), 'fi').html).not.toContain('Hyväksy ensin kutsu.');
  });

  it('no sentence points at a link "below" that is no longer there, and the email has no em-dash', () => {
    for (const locale of ['en', 'fi', 'es']) {
      const { html, text } = inviteEmailHtml(args(null), locale);
      expect(html).not.toMatch(/link below|alla oleva linkki|enlace de abajo/);
      expect(html).not.toContain('—');
      expect(text).not.toContain('—');
    }
  });
});

describe('the contact invitation has the same first action', () => {
  it('the button comes before the message, and the message\'s link gets the note', () => {
    const { html, text } = contactInviteEmail({ inviterName: 'Anna', acceptUrl: ACCEPT, message: `Katso ${START}`, expiresLabel: '2026-12-28' }, 'fi');
    expect(html.indexOf(START)).toBeGreaterThan(html.indexOf('class="btn"'));
    expect(html).toContain('Hyväksy ensin kutsu.');
    expect(text.indexOf(START)).toBeGreaterThan(text.indexOf(`Hyväksy kutsu: ${ACCEPT}`));
  });
});
