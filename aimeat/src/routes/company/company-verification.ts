/**
 * @file src/routes/company/company-verification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's checked details and signatories over REST (NextGen 2026-12 #17). Thin:
 *   every rule is in services/company-verification/ (checks.ts, signatories.ts, statement.ts), which
 *   the MCP tool aimeat_company_update calls too.
 *
 *   Identity is the owner account behind the session, as on the other company routes
 *   (routes/companies.ts): the owner, their agent with the company words, or a granted app. An absent
 *   company and another owner's company answer the same 404. The three changes of the signatory list
 *   (confirm, remove, name an account) are the owner's own, in person: the service refuses an agent,
 *   an app and a personal access token with 403 PERSON_REQUIRED.
 *
 *   The register check is limited per owner in the service, and per caller here.
 * @structure companyVerificationRouter
 * @usage app.use(companyVerificationRouter(config, storage)) in routes-loader
 * @version-history
 *   2026-12-24 — PUT /v1/companies/:id/signatories/visibility: the owner's switch for showing the confirmed
 *     signatories to an obliged organisation that knows the business id.
 *   2026-12-16 — The proposal and statement limits are named ('companies.signatories-proposal',
 *     'companies.statement'), so aimeat_company_update counts those actions in them over MCP (security review
 *     portion 17, F-9a84c76d70). The register check keeps its service count, which both surfaces take.
 *   2026-12-10 — The rate limit reads its setting (rate_limits.company_register, rate_limits.companies; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   v1.0.1 — 2026-12-06 — Moved from src/routes/company-verification.ts into the company domain folder;
 *     nothing else changed.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { callerOf } from '../../middleware/caller.js';
import { emitChange } from '../../services/event-bus.js';
import { CompanyError, requireOwnCompany } from '../../services/company-record/own-company.js';
import { verifyCompany } from '../../services/company-verification/checks.js';
import {
  proposeSignatories, confirmSignatories, discardProposal, removeSignatory, linkSignatoryAccount, setSignatoriesShown,
} from '../../services/company-verification/signatories.js';
import { issueCompanyStatement } from '../../services/company-verification/statement.js';
import { verificationWire } from '../../services/company-verification/view.js';

const ProposalBody = z.object({ storage_key: z.string().min(1).max(1024) }).strict();
const ConfirmBody = z.object({
  proposal_id: z.string().min(1).max(80),
  signatories: z.array(z.object({
    name: z.string().min(2).max(200),
    role: z.string().max(200).nullish(),
    rule: z.enum(['alone', 'together']),
    account: z.string().max(200).nullish(),
  }).strict()).min(1).max(20),
}).strict();
const AccountBody = z.object({ account: z.string().max(200).nullable() }).strict();
const VisibilityBody = z.object({ shown: z.boolean() }).strict();
const StatementBody =z.object({ include_signatories: z.boolean().optional() }).strict();

export function companyVerificationRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const owner = (req: Request): string => `${req.auth!.owner}@${config.nodeId}`;
  const id = (req: Request): string => req.params.id as string;
  const R = [requireAuth(), requireScope('company:read')] as const;
  const W = [requireAuth(), requireScope('company:write')] as const;
  // A check calls two public registers: the service counts ten per owner in ten minutes for REST and
  // MCP together and says so in words (checks.ts); this is the outer bound per caller. A proposal
  // costs a model call, and a statement signs a record that stays.
  const lookupLimit = rateLimit(usageLimitOptions(config, 'companyRegister', { factor: 3 }));
  // Named, so aimeat_company_update's proposal and statement count in the same stores (mcp/area-rate-limit.ts).
  const proposalLimit = rateLimit(usageLimitOptions(config, 'companies', { factor: 2 }), undefined, 'companies.signatories-proposal');
  const statementLimit = rateLimit(usageLimitOptions(config, 'companies'), undefined, 'companies.statement');

  const sendErr = (res: Response, e: unknown): void => {
    if (e instanceof CompanyError) { res.status(e.statusCode).json(error(config.nodeId, e.code, e.message)); return; }
    throw e;
  };
  /** Answer the company's whole view after a change, and tell the open pages. */
  const answer = async (req: Request, res: Response, company: Parameters<typeof verificationWire>[1], extra: Record<string, unknown> = {}): Promise<void> => {
    emitChange('companies', owner(req));
    res.json(success(config.nodeId, { company_id: company.id, verification: await verificationWire(deps, company), ...extra }));
  };

  router.get('/v1/companies/:id/verification', ...R, async (req, res) => {
    try {
      const company = await requireOwnCompany(storage, owner(req), id(req));
      res.json(success(config.nodeId, { company_id: company.id, verification: await verificationWire(deps, company) }));
    } catch (e) { sendErr(res, e); }
  });

  // Check the business id with YTJ and the VAT number with VIES. A register that does not answer
  // is a state in the answer ("not_checked"), never an error.
  router.post('/v1/companies/:id/verification', ...W, lookupLimit, async (req, res) => {
    try {
      const { company } = await verifyCompany(deps, owner(req), id(req));
      await answer(req, res, company);
    } catch (e) { sendErr(res, e); }
  });

  // A trade register extract in the caller's storage: a model reads a proposal, a person confirms it.
  router.post('/v1/companies/:id/signatories/proposal', ...W, proposalLimit, async (req, res) => {
    const parsed = ProposalBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    try {
      const { company } = await proposeSignatories(deps, callerOf(req, config.nodeId, storage), id(req), parsed.data);
      await answer(req, res, company, { confirm_url: `${config.baseUrl}/v1/profile?tab=companies&open=${encodeURIComponent(company.id)}` });
    } catch (e) { sendErr(res, e); }
  });

  router.delete('/v1/companies/:id/signatories/proposal', ...W, async (req, res) => {
    try {
      const { company } = await discardProposal(deps, callerOf(req, config.nodeId, storage), id(req));
      await answer(req, res, company);
    } catch (e) { sendErr(res, e); }
  });

  // The owner confirms the list, in person (403 PERSON_REQUIRED for an agent, an app or a token).
  router.post('/v1/companies/:id/signatories/confirm', ...W, async (req, res) => {
    const parsed = ConfirmBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    try {
      const { company } = await confirmSignatories(deps, callerOf(req, config.nodeId, storage), id(req), parsed.data);
      await answer(req, res, company);
    } catch (e) { sendErr(res, e); }
  });

  // Whether an obliged organisation that knows the business id sees the confirmed signatories.
  router.put('/v1/companies/:id/signatories/visibility', ...W, async (req, res) => {
    const parsed = VisibilityBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    try {
      const { company } = await setSignatoriesShown(deps, callerOf(req, config.nodeId, storage), id(req), parsed.data.shown);
      await answer(req, res, company);
    } catch (e) { sendErr(res, e); }
  });

  router.patch('/v1/companies/:id/signatories/:sid', ...W, async (req, res) => {
    const parsed = AccountBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    try {
      const { company } = await linkSignatoryAccount(deps, callerOf(req, config.nodeId, storage), id(req), req.params.sid as string, parsed.data.account);
      await answer(req, res, company);
    } catch (e) { sendErr(res, e); }
  });

  router.delete('/v1/companies/:id/signatories/:sid', ...W, async (req, res) => {
    try {
      const { company } = await removeSignatory(deps, callerOf(req, config.nodeId, storage), id(req), req.params.sid as string);
      await answer(req, res, company);
    } catch (e) { sendErr(res, e); }
  });

  // The company statement: the node signs what it checked; anyone verifies it at /v1/attestations/:id.
  router.post('/v1/companies/:id/statement', ...W, statementLimit, async (req, res) => {
    const parsed = StatementBody.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    try {
      const statement = await issueCompanyStatement(deps, owner(req), id(req), { includeSignatories: parsed.data.include_signatories === true });
      emitChange('companies', owner(req));
      res.status(201).json(success(config.nodeId, { statement }, [
        { description: 'Anyone verifies the statement here', method: 'GET', url: `/v1/attestations/${statement.id}` },
      ]));
    } catch (e) { sendErr(res, e); }
  });

  return router;
}
