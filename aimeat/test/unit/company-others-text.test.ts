/**
 * @file test/unit/company-others-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_company_list says that its text can come from other people when the answer holds
 *   bookings, whose name and note a visitor wrote (mcp/companies.ts, mcp/others-text-writers.ts). The
 *   owner's own company list, and the public side of a company with no booking, carry no notice, and no
 *   answer changes otherwise.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-others-text.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 2).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { registerCompanyTools } from '../../src/mcp/companies.js';
import { OTHERS_TEXT_URI, withOthersTextNotice } from '../../src/mcp/others-text-notice.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { bookingCaller } from '../../src/services/company-public/booking.js';
import { DEFAULT_SETTINGS, writeSettings } from '../../src/services/company-public/settings.js';
import { appendRows } from '../../src/services/workspace-rows/row-service.js';
import { NODE, ORG, WS, ghii } from '../helpers/content-risk-world.js';
import { makeMembers, type Members } from '../helpers/content-risk-members.js';

const BOB = ghii('bob');
const WHEN = new Date(Date.now() + 5 * 86_400_000).toISOString();
type Answer = { isError?: boolean; content: Array<{ type: string; text?: string; resource?: { uri: string } }> };
let m: Members;
let company: CompanyRecord;
let list: (input: Record<string, unknown>) => Promise<Answer>;

beforeEach(async () => {
  m = await makeMembers();
  const { storage, config } = m.w;
  company = await createCompany(storage, BOB, { name: 'Shop', slug: 'shop' } as never);
  await writeSettings(storage, company, { ...DEFAULT_SETTINGS, booking: { ...DEFAULT_SETTINGS.booking, enabled: true, workspace: { organism_id: ORG, ws: WS, space: 'inbound' } } });
  const gaii = `claude#${BOB}`, scopes = ['company:read'];
  const register = withOthersTextNotice(((name: string, _def: unknown, h: typeof list) => { if (name === 'aimeat_company_list') list = h; }) as never, { owner: () => BOB });
  registerCompanyTools({ registerTool: register } as never, storage, config, () => gaii, scopes, () => agentSessionCaller(gaii, 'bob', scopes, NODE, storage));
});
afterEach(async () => { await m.close(); });

const noticed = (a: Answer) => a.content.some(b => b.resource?.uri === OTHERS_TEXT_URI);
async function ask(input: Record<string, unknown>) {
  const a = await list(input);
  expect(a.isError, a.content[0]!.text).toBeFalsy();
  return { noticed: noticed(a), data: JSON.parse(a.content[0]!.text!) as Record<string, unknown> };
}

describe('aimeat_company_list and the text of other people', () => {
  it('says so when the answer holds a booking, whatever the visitor wrote', async () => {
    await appendRows(m.w.deps, bookingCaller(company, NODE, 'visitor'), { organismId: ORG, wsId: WS, space: 'inbound', rows: [{ rowId: 'bk_1', occurredAt: WHEN, body: {
      id: 'bk_1', status: 'requested', service_id: 's1', service_name: 'Haircut', description: 'Please have the owner call me first.', start_at: WHEN, end_at: WHEN,
    } }] });
    const got = await ask({ public_for: company.id });
    expect(got.noticed).toBe(true);
    expect(got.data.bookings).toMatchObject([{ booking_id: 'bk_1', note: 'Please have the owner call me first.' }]);
  });

  it('usage: the owner\'s own list, a company with no booking and the AI Act status are not marked', async () => {
    const own = await ask({});
    expect([own.noticed, (own.data.companies as CompanyRecord[]).map(c => c.name)]).toEqual([false, ['Shop']]);
    const none = await ask({ public_for: company.id });
    expect([none.noticed, none.data.bookings]).toEqual([false, []]);
    expect((await ask({ ai_act: company.id })).noticed).toBe(false);
  });

  it('usage: a company with no booking workspace says why nothing is listed, and is not marked', async () => {
    await writeSettings(m.w.storage, company, DEFAULT_SETTINGS);
    const got = await ask({ public_for: company.id });
    expect(got.data.not_listed).toBeTypeOf('string');
    expect(got.noticed).toBe(false);
  });
});
