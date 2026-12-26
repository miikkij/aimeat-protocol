/**
 * @file test/browser/admin.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's pages open for the operator, with the node's own figures, and are refused to
 *   an ordinary owner on the page and on the API the page reads. The Statistics page shows the figures of
 *   the period the operator picks.
 * @version-history
 *   v1.1.0 — 2026-12-26 — The period of the Statistics page.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Locator } from '@playwright/test';
import { ownerToken } from '../helpers/owner-login.js';
import { API, api, expect, newOwner, OPERATOR, signedIn, test } from './kit.js';

test('the operator page opens for the operator and is refused to an ordinary owner', async ({ browser }) => {
    const bob = await newOwner('bob');
    const operator = await signedIn(browser, OPERATOR);
    await operator.goto('/v1/admin?tab=ghii');
    const main = operator.getByRole('main');
    await expect(main.getByRole('navigation', { name: 'Operator menu' })).toBeVisible();
    await expect(main.getByText(bob.name).first()).toBeVisible();

    const page = await signedIn(browser, bob);
    await page.goto('/v1/admin?tab=ghii');
    await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Access Denied' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Operator menu' })).toHaveCount(0);
    await expect(page.getByRole('main').getByText(OPERATOR.name)).toHaveCount(0);
    const direct = await api('/v1/admin/dashboard', { token: bob.token });
    expect(direct.status, JSON.stringify(direct.body)).toBe(403);
});

/** The day `back` days before today, as the page and the API write it (UTC). */
const day = (back: number): string => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);

/** The memory records written in a period, as the API answers it. */
async function writesAnswered(token: string, from: string, to: string): Promise<number> {
    const answer = await api(`/v1/stats?from=${from}&to=${to}`, { token });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body.data.memory_writes ?? 0;
}

/** The same figure on the page, read once the page says that its figures are of this period. */
async function writesShown(main: Locator, from: string, to: string): Promise<number> {
    await expect(main.getByText(`${from} → ${to} · counted from the day tallies`)).toBeVisible();
    const row = await main.getByText(/^[\d,]+ · [\d,]+ read · [\d,]+ written$/).innerText();
    return Number(/([\d,]+) written$/.exec(row)![1].replaceAll(',', ''));
}

test('the Statistics page shows the figures of the period the operator picks', async ({ browser }) => {
    // Three records written today. Nothing was written before this node started, which was today.
    const bob = await newOwner('bob');
    for (const name of ['soup', 'bread', 'tea']) {
        const written = await api('/v1/memory', { method: 'POST', token: bob.token, body: { key: `recipes.${name}`, value: name, visibility: 'private' } });
        expect(written.status, JSON.stringify(written.body)).toBe(201);
    }
    const token = await ownerToken(API, OPERATOR.name, OPERATOR.password);
    const page = await signedIn(browser, OPERATOR);
    // The page also reads its figures again on every live update, and other paths write all the time.
    // Without the live stream, only the control can bring the figures of the new period.
    await page.route('**/v1/events/**', route => route.abort());
    await page.goto('/v1/admin?tab=stats');
    const main = page.getByRole('main');
    const [first, last, today] = [day(20), day(14), day(0)];

    /** Other paths write at the same time, so today's figure is between what the API answers before and after. */
    const expectToday = async (from: string, pick?: () => Promise<void>): Promise<void> => {
        const before = await writesAnswered(token, from, today);
        expect(before).toBeGreaterThanOrEqual(3);
        await pick?.();
        const shown = await writesShown(main, from, today);
        expect(shown).toBeGreaterThanOrEqual(pick ? before : 3);
        expect(shown).toBeLessThanOrEqual(await writesAnswered(token, from, today));
    };

    await expectToday(day(6));

    await main.getByRole('button', { name: 'Pick two dates' }).click();
    await main.getByLabel('First day').fill(first);
    await main.getByLabel('Last day').fill(last);
    await main.getByRole('button', { name: 'Show', exact: true }).click();
    expect(await writesShown(main, first, last)).toBe(0);
    expect(await writesAnswered(token, first, last)).toBe(0);

    await expectToday(today, () => main.getByRole('radio', { name: 'today', exact: true }).click());
});
