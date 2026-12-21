import { describe, it, expect } from 'vitest';
import {
    verificationEmailHtml,
    magicLinkEmailHtml,
    notificationEmailHtml,
    keyInviteEmailHtml,
} from '../../src/services/email/templates.js';

// Unit review 2026-12-10, F-e078e63c11: a link address is escaped where it is printed, so a quote in
// it cannot close the attribute and add markup to the node's own mail.
describe('keyInviteEmailHtml escapes its link address', () => {
    it('a quote and a tag in the landing address are printed as text, in the button and the fallback line', () => {
        const { html } = keyInviteEmailHtml({ code: 'Key-1234-x', landingUrl: 'https://node.test/a"><b>x</b>', orgName: 'Org', inviterName: 'alice' });
        expect(html).not.toContain('"><b>x</b>');
        expect(html).toContain('href="https://node.test/a&quot;&gt;&lt;b&gt;x&lt;/b&gt;"');
    });
    it('an ordinary address stays usable, its & written as &amp;', () => {
        const { html } = keyInviteEmailHtml({ code: 'Key-1234-x', landingUrl: 'https://node.test/welcome?a=1&b=2', orgName: 'Org', inviterName: 'alice' });
        expect(html).toContain('href="https://node.test/welcome?a=1&amp;b=2"');
    });
});

// Only a code of 20 characters or more signs in alone (services/owner/code-key-lookup.ts): the route
// passes the username for a shorter one, and the mail is then the holder's one place to read it.
describe('keyInviteEmailHtml names the username only when given one', () => {
    const base = { code: 'Key-1234-x', landingUrl: 'https://node.test/', orgName: 'Org', inviterName: 'alice' };
    it('with a username, the mail gives it and says to sign in with both, in HTML and text', () => {
        const { html, text } = keyInviteEmailHtml({ ...base, username: 'carol<b>' }, 'fi');
        expect(text).toContain('Käyttäjätunnuksesi: carol<b>');
        expect(text).toContain('Kirjaudu tällä käyttäjätunnuksella ja kutsukoodilla.');
        expect(html).toContain('carol&lt;b&gt;');
        expect(html).not.toContain('carol<b>');
    });
    it('without one, the mail names no username', () => {
        const { html, text } = keyInviteEmailHtml({ ...base, username: null });
        expect(text).not.toContain('Your username');
        expect(html).not.toContain('Your username');
        expect(text).toContain('Your invitation code: Key-1234-x');
    });
});

describe('verificationEmailHtml', () => {
    it('produces HTML containing the verification code', () => {
        const { html, text } = verificationEmailHtml('123456');
        expect(html).toContain('123456');
        expect(text).toContain('123456');
    });

    it('produces valid HTML structure', () => {
        const { html } = verificationEmailHtml('999999');
        expect(html).toContain('<!DOCTYPE html>');
        expect(html).toContain('<html');
        expect(html).toContain('<body>');
        expect(html).toContain('</body>');
        expect(html).toContain('</html>');
        expect(html).toContain('AIMEAT');
    });

    it('uses English text by default', () => {
        const { html, text } = verificationEmailHtml('123456');
        expect(html).toContain('Email Verification');
        expect(text).toContain('Email Verification');
        expect(html).toContain('expires in 15 minutes');
    });

    it('uses Finnish text when locale is fi', () => {
        const { html, text } = verificationEmailHtml('123456', 'fi');
        expect(html).toContain('Sähköpostivahvistus');
        expect(text).toContain('Sähköpostivahvistus');
        expect(html).toContain('lang="fi"');
    });
});

describe('magicLinkEmailHtml', () => {
    const testUrl = 'https://example.com/login?token=abc123';

    it('produces HTML containing the login URL', () => {
        const { html, text } = magicLinkEmailHtml(testUrl);
        expect(html).toContain(testUrl);
        expect(text).toContain(testUrl);
    });

    it('includes a sign-in button link', () => {
        const { html } = magicLinkEmailHtml(testUrl);
        expect(html).toContain(`href="${testUrl}"`);
        expect(html).toContain('Sign In');
    });

    it('uses Finnish button text when locale is fi', () => {
        const { html } = magicLinkEmailHtml(testUrl, 'fi');
        expect(html).toContain('Kirjaudu');
        expect(html).toContain('lang="fi"');
    });
});

describe('notificationEmailHtml', () => {
    it('produces HTML with custom subject and body', () => {
        const { html, text } = notificationEmailHtml('Test Subject', 'Test body content');
        expect(html).toContain('Test Subject');
        expect(html).toContain('Test body content');
        expect(text).toContain('Test Subject');
        expect(text).toContain('Test body content');
    });

    it('includes AIMEAT footer', () => {
        const { html, text } = notificationEmailHtml('Subject', 'Body');
        expect(html).toContain('Sent by AIMEAT Protocol');
        expect(text).toContain('Sent by AIMEAT Protocol');
    });
});
