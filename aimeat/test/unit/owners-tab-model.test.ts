/**
 * @file owners-tab-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The arithmetic behind the admin Owners page, held to the numbers the page prints:
 *   the figures under the first section, the counts behind the five filter chips, the search, the
 *   reading order, and which doors a row may draw. The door rules matter most — the node refuses a
 *   self-revoke, the last operator and a self-deactivation, and this is what keeps the page from
 *   drawing a word it would be refused for. The node's own refusals are proved in
 *   test/e2e-admin-doors-2.ts; this is the page's fold over the list it already fetches.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owners-tab-model.test.ts
 * @version-history
 *   2026-12-27 — The read-only state: who can have it, the filter and the count.
 *   2026-12-27 — Whose limits a row may open, and what the limits dialog sends.
 *   2026-12-22 — Stop and lift of a deactivated account's paid contracts.
 *   2026-11-15 — Invented fixture names in place of real account names.
 *   v1.0.0 — 2026-09-12 — Initial (the Owners page in the poster face).
 */
import { describe, it, expect } from 'vitest';
import { decorate, summarise, counts, search, FILTERS, PAGE } from '../../public/views/admin/owners-tab.model.js';
// @ts-expect-error -- a browser module, with no declaration file
import { limitChanges } from '../../public/views/admin/owners-tab.limits.model.js';

const NOW = Date.parse('2026-09-12T08:00:00.000Z');
const DAYS = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

const OWNERS = [
  { name: 'jouni', display_name: 'jouni', roles: ['owner', 'operator'], agents: [{ gaii: 'a' }, { gaii: 'b' }], created_at: DAYS(180) },
  { name: 'happydude500001', display_name: 'happydude500001', roles: ['owner', 'operator'], agents: [{ gaii: 'c' }], created_at: DAYS(179) },
  { name: 'anonymous', display_name: 'Anonymous Node', roles: ['owner'], agents: [{ gaii: 'd' }], created_at: DAYS(182) },
  { name: 'kate', display_name: 'kate', roles: ['owner'], agents: [], created_at: DAYS(40) },
  { name: 'trent', display_name: 'trent', roles: ['owner'], agents: [], created_at: DAYS(30), disabled_at: DAYS(3) },
  { name: 'heidi', display_name: 'heidi', roles: ['owner'], agents: [], created_at: DAYS(2), managed_by: 'conn-entra-1' },
];

describe('the rows', () => {
  it('reads oldest registration first, whatever order the node served', () => {
    expect(decorate(OWNERS, 'jouni').map((r) => r.name))
      .toEqual(['anonymous', 'jouni', 'happydude500001', 'kate', 'trent', 'heidi']);
  });

  it('keeps a display name only when it differs from the name', () => {
    const rows = decorate(OWNERS, 'jouni');
    expect(rows.find((r) => r.name === 'anonymous')!.display).toBe('Anonymous Node');
    expect(rows.find((r) => r.name === 'kate')!.display).toBeNull();
  });

  it('survives a list the node served without the optional fields', () => {
    const rows = decorate([{ name: 'bare' }], 'jouni');
    expect(rows[0]).toMatchObject({ name: 'bare', display: null, roles: [], operator: false, agents: 0, disabledAt: null, managedBy: null });
  });

  it('is empty for nothing at all', () => {
    expect(decorate(undefined, 'jouni')).toEqual([]);
    expect(decorate([], null)).toEqual([]);
  });
});

describe('the limits of one account', () => {
  const limits = {
    agents: { own: 40, min: 0, max: 1000 }, files_mb: { own: null, min: 1, max: 1000 }, ai_monthly_usd: { own: null, min: 0, max: 100 },
  };

  it('opens on another account only: an operator has no limit of agents', () => {
    expect(decorate(OWNERS, 'jouni').filter((r: { canLimit: boolean }) => !r.canLimit)).toMatchObject([{ name: 'jouni' }]);
  });

  it('sends the changed fields alone: a number, or null for an emptied one', () => {
    expect(limitChanges(limits, { agents: '', files_mb: ' 50 ', ai_monthly_usd: '2,5' }))
      .toEqual({ changes: { agents: null, files_mb: 50, ai_monthly_usd: 2.5 }, errors: {} });
    expect(limitChanges(limits, { agents: '40', files_mb: '' })).toEqual({ changes: {}, errors: {} });
  });

  it('names the field whose text the limit does not take', () => {
    expect(limitChanges(limits, { agents: '1.5', files_mb: '0', ai_monthly_usd: 'much' }))
      .toEqual({ changes: {}, errors: { agents: true, files_mb: true, ai_monthly_usd: true } });
  });
});

describe('the doors a row may draw', () => {
  const rows = decorate(OWNERS, 'jouni');
  const row = (name: string) => rows.find((r) => r.name === name)!;

  it('draws nothing on your own row: the node refuses both acts there', () => {
    expect(row('jouni')).toMatchObject({ you: true, canRevoke: false, canGrant: false, canDisable: false, canEnable: false });
  });

  it('offers revoke on another operator, because one operator is left after it', () => {
    expect(row('happydude500001')).toMatchObject({ operator: true, canRevoke: true, canGrant: false, canDisable: true });
  });

  it('offers no revoke when a single operator holds the node, even to a session that does not know its own name', () => {
    const alone = decorate([OWNERS[0], OWNERS[2]], null);
    expect(alone.find((r) => r.name === 'jouni')!.canRevoke).toBe(false);
  });

  it('offers grant on an ordinary owner and never on a deactivated one', () => {
    expect(row('kate')).toMatchObject({ canGrant: true, canDisable: true, canEnable: false });
    expect(row('trent')).toMatchObject({ canGrant: false, canDisable: false, canEnable: true });
  });

  it('keeps both doors on a directory-managed account, which the operator may still offboard', () => {
    expect(row('heidi')).toMatchObject({ managedBy: 'conn-entra-1', canGrant: true, canDisable: true });
  });
});

describe('the read-only state of an account', () => {
  type Row = { name: string; canReadOnly: boolean };
  const rows = decorate([...OWNERS, { name: 'mallory', roles: ['owner'], created_at: DAYS(5), read_only_at: DAYS(1), read_only_reason: 'The invoice is open.' }], 'jouni');
  const row = (name: string) => rows.find((r: Row) => r.name === name)!;

  it('is offered on an ordinary active account, never on an operator, on your own or on a deactivated one', () => {
    expect(rows.filter((r: Row) => r.canReadOnly).map((r: Row) => r.name)).toEqual(['anonymous', 'kate', 'heidi']);
    expect(row('kate')).toMatchObject({ readOnlyAt: null, readOnlyReason: null, canWrite: false });
  });

  it('is lifted from the row that has it, which the filter finds and counts', () => {
    expect(row('mallory')).toMatchObject({ readOnlyAt: DAYS(1), readOnlyReason: 'The invoice is open.', canReadOnly: false, canWrite: true });
    expect(counts(rows).readonly).toBe(1);
    expect(search(rows, 'readonly', '').map((r: Row) => r.name)).toEqual(['mallory']);
  });
});

describe('the paid contracts of a deactivated account (Jouni, 2026-12-22)', () => {
  const at = (paid?: boolean, disabled = true, name = 'trent') => decorate(
    [{ name, created_at: DAYS(30), ...(disabled ? { disabled_at: DAYS(3) } : {}), ...(paid === undefined ? {} : { paid_contracts_stopped: paid }) }], 'jouni')[0]!;

  it('offers the stop while they run on, and the lift once they are stopped, never both', () => {
    expect(at(false)).toMatchObject({ contractsStopped: false, canStopContracts: true, canRunContracts: false });
    expect(at(true)).toMatchObject({ contractsStopped: true, canStopContracts: false, canRunContracts: true });
  });

  it('offers neither on an open account, on your own row, or when the node did not say', () => {
    expect(at(true, false)).toMatchObject({ contractsStopped: false, canStopContracts: false, canRunContracts: false });
    expect(at(false, true, 'jouni')).toMatchObject({ canStopContracts: false, canRunContracts: false });
    expect(at()).toMatchObject({ contractsStopped: false, canStopContracts: false, canRunContracts: false });
  });
});

describe('the figures', () => {
  const s = summarise(decorate(OWNERS, 'jouni'), NOW);

  it('counts what the strip prints', () => {
    expect(s.total).toBe(6);
    expect(s.operators).toBe(2);
    expect(s.withAgents).toBe(3);
    expect(s.quiet).toBe(3);
    expect(s.off).toBe(1);
  });

  it('counts a week from the newest registration backwards, and nothing older', () => {
    expect(s.joinedWeek).toBe(1);
  });

  it('names the operators in reading order', () => {
    expect(s.operatorRows.map((r) => r.name)).toEqual(['jouni', 'happydude500001']);
  });

  it('ignores an unparsable registration date rather than counting it as today', () => {
    expect(summarise(decorate([{ name: 'x', created_at: 'not a date' }], null), NOW).joinedWeek).toBe(0);
  });
});

describe('the filters and the search', () => {
  const rows = decorate(OWNERS, 'jouni');

  it('counts every chip, and the chips cover the list twice over', () => {
    const c = counts(rows);
    expect(c).toEqual({ all: 6, operators: 2, agents: 3, quiet: 3, readonly: 0, off: 1 });
    expect(c.agents + c.quiet).toBe(c.all);
    expect(FILTERS).toEqual(['all', 'operators', 'agents', 'quiet', 'readonly', 'off']);
  });

  it('leaves the rows each chip names', () => {
    expect(search(rows, 'operators', '').map((r) => r.name)).toEqual(['jouni', 'happydude500001']);
    expect(search(rows, 'quiet', '').map((r) => r.name)).toEqual(['kate', 'trent', 'heidi']);
    expect(search(rows, 'off', '').map((r) => r.name)).toEqual(['trent']);
    expect(search(rows, 'all', '').length).toBe(6);
  });

  it('matches the name and the display name, ignoring case and surrounding space', () => {
    expect(search(rows, 'all', '  H ').map((r) => r.name)).toEqual(['happydude500001', 'heidi']);
    expect(search(rows, 'all', 'anonymous node').map((r) => r.name)).toEqual(['anonymous']);
    expect(search(rows, 'all', 'nobody')).toEqual([]);
  });

  it('applies the chip before the term', () => {
    expect(search(rows, 'operators', 'happy').map((r) => r.name)).toEqual(['happydude500001']);
  });

  it('shows a first page an operator can read without scrolling past it', () => {
    expect(PAGE).toBe(20);
  });
});
