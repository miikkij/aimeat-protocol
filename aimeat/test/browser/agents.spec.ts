/**
 * @file test/browser/agents.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent asks for access and its owner answers on the Agents page: approved, it stands in
 *   the list and its token works; refused, it gets no token.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Page } from '@playwright/test';
import { api, expect, newOwner, openTab, signedIn, test, type Answer } from './kit.js';

/** What an agent does first: it asks for access to the owner's account and gets a code to wait with. */
async function askForAccess(owner: string, agent: string): Promise<{ code: string; deviceCode: string }> {
    const r = await api('/v1/agents/device-authorize', { method: 'POST', body: { agent_name: agent, owner } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return { code: r.body.data.user_code, deviceCode: r.body.data.device_code };
}

const fetchToken = (deviceCode: string): Promise<Answer> => api('/v1/agents/device-token', {
    method: 'POST', body: { device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' },
});

/** The request's card on the Agents page, found by the code the agent shows its owner. */
const card = (page: Page, code: string) => page.locator('.agent-consent-card').filter({ hasText: code });

test('the owner approves an agent on the page: it is in the list, and its token works', async ({ browser }) => {
    const bob = await newOwner('bob');
    const page = await signedIn(browser, bob);
    await openTab(page, 'agents', 'Your Agents');
    const main = page.getByRole('main');
    await expect(main.getByText('You have no agents yet.')).toBeVisible();

    // The page is open already: the request has to arrive on it by itself.
    const ask = await askForAccess(bob.name, 'gardener');
    const request = card(page, ask.code);
    await expect(request).toContainText('gardener');
    await request.getByRole('button', { name: 'Approve' }).click();
    await request.getByRole('button', { name: 'Confirm & Approve' }).click();
    await expect(request).toHaveCount(0);
    await expect(main.getByRole('button', { name: /gardener/ }).first()).toBeVisible();

    const granted = await fetchToken(ask.deviceCode);
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    const token = granted.body.token ?? granted.body.access_token ?? granted.body.data?.token;
    const write = await api('/v1/memory', { method: 'POST', token, body: { key: 'garden.note', value: { text: 'Water the tomatoes' }, visibility: 'private' } });
    expect(write.status, JSON.stringify(write.body)).toBe(201);
    const read = await api('/v1/memory/garden.note', { token });
    expect(read.body.data?.value?.text).toBe('Water the tomatoes');
});

test('the owner refuses an agent on the page: it gets no token and is not in the list', async ({ browser }) => {
    const bob = await newOwner('bob');
    const ask = await askForAccess(bob.name, 'stranger');
    const page = await signedIn(browser, bob);
    await openTab(page, 'agents', 'Your Agents');
    const request = card(page, ask.code);
    await request.getByRole('button', { name: 'Deny' }).click();
    await expect(request).toHaveCount(0);
    await expect(page.getByRole('main').getByText('You have no agents yet.')).toBeVisible();

    const refused = await fetchToken(ask.deviceCode);
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body.error).toBe('access_denied');
    const agents = await api('/v1/agents', { token: bob.token });
    expect(agents.status).toBe(200);
    expect(JSON.stringify(agents.body.data)).not.toContain('stranger');
});
