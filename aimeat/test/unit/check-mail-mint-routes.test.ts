/**
 * @file test/unit/check-mail-mint-routes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description check:mail-mint-routes (scripts/check-mail-mint-routes.ts, scripts/inventory/mail-mint-routes.ts)
 *   on a planted tree: a public route that sends mail and asks all three questions passes, one that
 *   skips a question is refused until the list names the skip, a route behind a credential is not
 *   read, and a listed skip the route no longer needs fails as stale.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-mail-mint-routes.test.ts
 * @version-history
 *   2026-12-15 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ts from 'typescript';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { analyseMailMintRoutes, type MailMintRoute } from '../../scripts/inventory/mail-mint-routes.js';
import { judge, PLACEHOLDER } from '../../scripts/check-mail-mint-routes.js';

let root = '';
let routes: MailMintRoute[] = [];

const ROUTES = `
import { sendMail } from '../services/mail-gate.js';
import { twoStepCovers } from '../services/sign-in/sign-in-policy.js';
import { issueJWT } from '../auth/jwt.js';
declare const router: { post: (...a: unknown[]) => void };
declare function rateLimit(o: unknown): unknown;
declare function requireAuth(): unknown;
type Req = { owner?: { disabledAt?: string } };

// Asks all three: the owner's disabledAt, the two-step policy, a rate limiter in the chain.
router.post('/v1/complete', rateLimit({}), async (req: Req) => {
  if (req.owner?.disabledAt) return;
  if (twoStepCovers()) return;
  await sendMail();
});

// Planted: mails, and no rate limiter. A tool limit or a purchase limit in a name is not one.
function forgetToolLimitNotice(): void { return; }
function endPurchaseLimit(): void { return; }
router.post('/v1/no-limiter', async (req: Req) => {
  forgetToolLimitNotice();
  endPurchaseLimit();
  if (req.owner?.disabledAt) return;
  if (twoStepCovers()) return;
  await sendMail();
});

// Planted: mints through a helper, and asks nothing about deactivation.
async function mintFor(): Promise<string> { return issueJWT(); }
router.post('/v1/no-deactivation', rateLimit({}), async () => {
  if (twoStepCovers()) return;
  await mintFor();
});

// Behind a credential: not read, whatever it skips.
router.post('/v1/signed-in', requireAuth(), async () => { await sendMail(); });

// Public, mails nothing and mints nothing: not read.
router.post('/v1/quiet', async () => { return 1; });
`;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mail-mint-')));
  const put = (path: string, text: string): string => {
    const full = join(root, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
    return full;
  };
  const files = [
    put('src/services/mail-gate.ts', 'export async function sendMail(): Promise<void> { return; }\n'),
    put('src/services/sign-in/sign-in-policy.ts', 'export function twoStepCovers(): boolean { return false; }\n'),
    put('src/auth/jwt.ts', 'export async function issueJWT(): Promise<string> { return "t"; }\n'),
    put('src/routes/planted.ts', ROUTES),
  ];
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true, skipLibCheck: true, types: [],
  });
  const sources = program.getSourceFiles().filter(f => !f.isDeclarationFile && f.fileName.startsWith(root.split('\\').join('/')));
  routes = analyseMailMintRoutes(program, sources, root);
});

afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

describe('check:mail-mint-routes on a planted tree', () => {
  it('reads the public routes that mail or mint, and only those', () => {
    expect(routes.map(r => r.id).sort()).toEqual(['POST /v1/complete', 'POST /v1/no-deactivation', 'POST /v1/no-limiter']);
    expect(routes.find(r => r.id === 'POST /v1/no-deactivation')).toMatchObject({ mints: true, mails: false });
  });

  it('passes the route that asks all three questions', () => {
    expect(routes.find(r => r.id === 'POST /v1/complete')).toMatchObject({ mails: true, missing: [] });
  });

  it('refuses a planted route that skips a question, until the list names the skip', () => {
    const empty = judge(routes, { note: '', skips: {} });
    expect(empty.ok).toBe(false);
    expect(empty.fresh.map(f => `${f.route}: ${f.question}`).sort()).toEqual(['POST /v1/no-deactivation: deactivated', 'POST /v1/no-limiter: limiter']);
    const listed = judge(routes, { note: '', skips: { 'POST /v1/no-limiter': { limiter: PLACEHOLDER }, 'POST /v1/no-deactivation': { deactivated: 'ANSWER — a reason' } } });
    expect(listed).toMatchObject({ ok: true, open: 1, answered: 1 });
  });

  it('fails on a listed skip the route no longer has, so the list only shrinks', () => {
    const v = judge(routes, { note: '', skips: {
      'POST /v1/no-limiter': { limiter: PLACEHOLDER },
      'POST /v1/no-deactivation': { deactivated: PLACEHOLDER },
      'POST /v1/complete': { 'two-step': PLACEHOLDER },
      'POST /v1/gone': { limiter: PLACEHOLDER },
    } });
    expect(v.ok).toBe(false);
    expect(v.stale.map(s => s.route).sort()).toEqual(['POST /v1/complete', 'POST /v1/gone']);
  });
});
