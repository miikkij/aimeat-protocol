/**
 * @file test/browser/organism.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A shared place from its start to a second person reading in it: one person makes it, writes
 *   and publishes a document and invites; the other accepts in their own browser and reads the document;
 *   a third person, who has the address, is shown nothing.
 * @version-history
 *   2026-12-27 — The title is written while the text editor still loads, and stays in the title field.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Page } from '@playwright/test';
import { api, expect, newOwner, openTab, signedIn, test, uniqueName } from './kit.js';

const TEXT = 'We meet on Tuesdays at noon.';

/** From the list of shared places to the document "First meeting" of the place's workspace. */
async function openDocument(page: Page, place: string): Promise<void> {
    const main = page.getByRole('main');
    await main.getByRole('button', { name: place, exact: true }).click();
    await main.getByRole('button', { name: 'Team handbook', exact: true }).click();
    await main.getByRole('button', { name: 'First meeting', exact: true }).click();
}

test('a shared place: made, filled, an invitation accepted, and read by its members alone', async ({ browser }) => {
    const [alice, bob, carol] = [await newOwner('alice'), await newOwner('bob'), await newOwner('carol')];
    const place = uniqueName('Reading circle');
    const page = await signedIn(browser, alice);
    const main = page.getByRole('main');

    await openTab(page, 'organisms', 'Shared places');
    await main.getByRole('button', { name: '+ Create shared place' }).click();
    await main.getByRole('combobox', { name: 'Starting shape' }).selectOption({ label: 'Team' });
    await main.getByRole('textbox', { name: 'Name', exact: true }).fill(place);
    await main.getByRole('combobox', { name: 'Join policy' }).selectOption({ label: 'Invite only' });
    await main.getByRole('combobox', { name: 'Visibility' }).selectOption({ label: 'Private' });
    await main.getByRole('button', { name: 'Create', exact: true }).click();

    await main.getByRole('button', { name: place, exact: true }).click();
    await main.getByRole('button', { name: 'Team handbook', exact: true }).click();
    // The text editor is a large file that comes after the page. It comes here in the middle of the title,
    // and the rest of the title still goes into the title field.
    let editorMayCome!: () => void;
    const titleBegun = new Promise<void>(r => { editorMayCome = r; });
    await page.route('**/lib/toastui/toastui-editor-all.min.js', async route => { await titleBegun; await route.continue(); });
    await main.getByRole('button', { name: '+ New document' }).click();
    const title = main.getByRole('textbox', { name: 'Document title' });
    await title.click();
    await page.keyboard.type('First ');
    editorMayCome();
    // The editor's text area has no name of its own: it is the one editable area that shows.
    const text = main.locator('[contenteditable="true"]:visible');
    await expect(text).toBeVisible();
    await page.keyboard.type('meeting');
    await expect(title).toHaveValue('First meeting');
    await text.click();
    await page.keyboard.type(TEXT);
    await main.getByRole('button', { name: 'Save draft' }).click();
    await main.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(main.getByRole('term').filter({ hasText: 'Published' })).toBeVisible();

    await main.getByRole('button', { name: place, exact: true }).click();
    await main.getByRole('button', { name: /^Members/ }).click();
    await main.getByRole('button', { name: '+ Add people' }).click();
    await main.getByRole('textbox', { name: 'username or name@example.com' }).fill(bob.name);
    await main.getByRole('checkbox', { name: 'Team handbook' }).check();
    await main.getByRole('checkbox', { name: /^Require acceptance/ }).check();
    await main.getByRole('button', { name: 'Send invitation' }).click();
    await expect(main.getByRole('button', { name: 'Withdraw' })).toBeVisible();

    const guest = await signedIn(browser, bob);
    const guestMain = guest.getByRole('main');
    await openTab(guest, 'organisms', 'Shared places');
    await expect(guestMain.getByRole('button', { name: place, exact: true })).toHaveCount(0);
    await guestMain.getByRole('button', { name: 'Accept' }).click();
    await openDocument(guest, place);
    await expect(guestMain.getByText(TEXT)).toBeVisible();

    const mine = await api('/v1/organisms/tab', { token: alice.token });
    const id = (mine.body.data?.mine as { id: string; name: string }[] | undefined)?.find(o => o.name === place)?.id;
    expect(id, JSON.stringify(mine.body).slice(0, 400)).toBeTruthy();
    const outsider = await signedIn(browser, carol);
    await outsider.goto(`/v1/profile?tab=organisms&org=${id}`);
    await expect(outsider.getByRole('main').getByText('You are not part of any shared places yet.')).toBeVisible();
    await expect(outsider.getByText(place)).toHaveCount(0);
    expect((await api(`/v1/organisms/${id}`, { token: carol.token })).status).toBe(404);
});
