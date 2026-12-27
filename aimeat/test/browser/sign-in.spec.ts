/**
 * @file test/browser/sign-in.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The way in and out through the pages: a new account, a wrong password, and a sign-out that
 *   ends the session for the page and for the node.
 * @version-history
 *   2026-12-27 — The dialog draws itself again while the password is typed, and the password stays in its field.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { api, expect, fillSignIn, newOwner, openTab, PASSWORD, signedIn, test, uniqueName, visitor } from './kit.js';

test('a new person makes an account in the dialog and sees their own profile', async ({ browser }) => {
    const name = uniqueName('carol');
    const page = await visitor(browser);
    await page.goto('/v1/home');
    await page.getByRole('button', { name: 'Sign in or register' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: 'Create account' }).click();
    await dialog.getByRole('textbox', { name: 'Username' }).fill(name);
    await dialog.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Welcome to your own AIMEAT' })).toBeVisible();

    await page.goto('/v1/profile');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1, name: 'Settings & Controls' })).toBeVisible();
    await expect(main.getByText(new RegExp(`${name}@\\S+`)).first()).toBeVisible();
});

test('a wrong password is refused in words, and the right one then signs in', async ({ browser }) => {
    const bob = await newOwner('bob');
    const page = await visitor(browser);
    await page.goto('/v1/home');
    // The page's own button, not the one in the top bar: it has to open the same dialog.
    await page.getByRole('main').getByRole('button', { name: 'Sign in', exact: true }).click();
    await fillSignIn(page, { name: bob.name, password: 'not-the-password' });
    await expect(page.getByRole('dialog').getByRole('alert').filter({ hasText: 'do not match an account here' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Log out' })).toHaveCount(0);

    await fillSignIn(page, bob);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('main').getByText(new RegExp(`${bob.name}@\\S+`)).first()).toBeVisible();
});

test('the dialog gets its words while the password is typed, and every character stays in the password field', async ({ browser }) => {
    const bob = await newOwner('bob');
    const page = await visitor(browser);
    // The dialog opens with the words it has and draws itself again when the page's language file comes.
    let wordsMayCome!: () => void;
    const typing = new Promise<void>(r => { wordsMayCome = r; });
    await page.goto('/v1/home');
    await page.route('**/locales/en.json*', async route => { await typing; await route.continue(); });
    await page.getByRole('button', { name: 'Sign in or register' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Username or email' }).fill(bob.name);
    const password = dialog.getByRole('textbox', { name: 'Password' });
    await password.click();
    await page.keyboard.type(bob.password.slice(0, 4));
    const drawnBefore = await password.elementHandle();
    wordsMayCome();
    await expect.poll(() => drawnBefore!.evaluate(el => el.isConnected), 'the dialog draws itself again').toBe(false);
    await page.keyboard.type(bob.password.slice(4));
    await expect(password).toHaveValue(bob.password);
    await expect(dialog.getByRole('textbox', { name: 'Username or email' })).toHaveValue(bob.name);
});

test('after a sign-out a private page is not readable, and the session is dead on the node', async ({ browser }) => {
    const bob = await newOwner('bob');
    const secret = await api('/v1/memory', { method: 'POST', token: bob.token, body: { key: 'diary.monday', value: { text: 'x' }, visibility: 'private' } });
    expect(secret.status).toBe(201);
    const page = await signedIn(browser, bob);
    let bearer = '';
    page.on('request', r => { bearer = r.headers().authorization ?? bearer; });
    await openTab(page, 'memory', 'Memory');
    const space = page.getByRole('main').getByRole('button', { name: 'diary', exact: true });
    await expect(space).toBeVisible();
    const token = bearer.replace(/^Bearer /, '');
    expect((await api('/v1/memory/diary.monday', { token })).status).toBe(200);

    await page.getByRole('button', { name: 'Log out' }).click();
    const refusal = page.getByRole('main').getByRole('heading', { level: 1, name: 'This page is yours. Sign in to see it.' });
    await expect(refusal).toBeVisible();
    await expect(space).toHaveCount(0);
    await page.reload();
    await expect(refusal).toBeVisible();
    await expect(space).toHaveCount(0);
    // The page's own token, used outside the page: a sign-out that only empties the browser would still answer it.
    const after = await api('/v1/memory/diary.monday', { token });
    expect(after.status, JSON.stringify(after.body)).toBe(401);
});
