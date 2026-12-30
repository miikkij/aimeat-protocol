/**
 * @file src/services/publish-decisions/internal/appliers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an approved publish request does, per kind of content (plan doc-mvcn6c7e4e5q,
 *   V4.3). Each applier makes one target public AS THE OWNER, through the code path the owner's own
 *   change takes, after checking that the target is still what the owner was asked about: there,
 *   the owner's or one of their agents', and unchanged since the request. If it is not, it answers
 *   why, and the request is settled `outdated` (decide.ts).
 *
 *   A kind without an applier here cannot be approved; its door files no request either.
 *   Each applier lives in its own `apply-<kind>.ts` and takes the PublishApplier shape (store.ts).
 * @structure PUBLISH_APPLIERS
 * @usage const applied = await PUBLISH_APPLIERS[request.kind]?.(ctx, ownerGhii, request);
 * @version-history
 *   v1.29.0 — 2026-12-30 — A public intake form of a workspace (apply-intake-form.ts; Jouni, 2026-12-30).
 *   v1.28.0 — 2026-12-28 — An action in the public catalogue (apply-action.ts; Jouni, 2026-12-28).
 *   v1.27.0 — 2026-12-26 — An app without company:write changing a company's public facts through the
 *     memory routes, allowed by the owner (apply-company-page-write.ts).
 *   v1.26.0 — 2026-12-13 — New content for public records and files, grouped per asking agent or app
 *     (apply-public-update.ts; finding f-portionm2-public-bytes-replace).
 *   v1.25.0 — 2026-12-05 — A member allowing their agent or their AI account to do a step of a workspace
 *     workflow, and the entry a decline leaves (apply-workflow-step.ts).
 *   v1.24.0 — 2026-11-21 — An extension action that is the person's own decision, prepared by an agent
 *     and run as the person once they allow it in person (apply-extension-decision.ts).
 *   v1.23.0 — 2026-11-13 — The balancing test of an app, approved by its owner in person when an agent
 *     or an app asked (apply-lia-approval.ts).
 *   v1.22.0 — 2026-11-02 — Another account's capability running a tool on a remote MCP server with the
 *     account holder's own sign-in, allowed by them (apply-mcp-capability-use.ts; secaudit2026nov02d round 13).
 *   v1.21.0 — 2026-11-01 — A writer without company:write changing a company's page through the file
 *     routes, allowed by the owner (apply-company-page-write.ts; secaudit2026oct31w2 round 11).
 *   v1.20.0 — 2026-10-31 — A living document refreshing itself with the owner's AI, set up by a writer
 *     without ai:use, allowed by the owner (apply-living-ai-spend.ts; secaudit2026oct31w2 round 10).
 *   v1.19.0 — 2026-10-31 — A program a computer holds for an agent, allowed or not allowed by the owner
 *     (apply-connector-program.ts; wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   v1.18.0 — 2026-10-31 — The owner's welcome page may read their memory when they open it, allowed by
 *     the owner for a page a writer without memory:read wrote (apply-portfolio-memory-read.ts; audit H-9).
 *   v1.17.0 — 2026-10-30 — A credit card payment only the seller's account attests, confirmed by the
 *     buyer in person, records them as an adult (apply-card-adult.ts; secaudit2026oct26 round 8c, commerce-07).
 *   v1.16.0 — 2026-10-29 — An older accountant grant the client allowed is confirmed, and one the client
 *     did not allow is removed (PUBLISH_DECLINERS) (apply-accountant-grant.ts; secaudit2026oct26 round 8c).
 *   v1.15.0 — 2026-10-29 — A cortex name's new holder, allowed by the owner of apps that loaded the
 *     earlier library (apply-cortex-holder.ts; secaudit2026oct26 round 8c).
 *   v1.14.0 — 2026-10-29 — Extension code a package brought into an account that may not install it,
 *     allowed by an operator (apply-extension-code.ts; secaudit2026oct26 round 8c).
 *   2026-10-29 — An app by another author publishing through a delegation that names its app by file
 *     name alone, allowed by the channel owner (apply-delegation-binding.ts; secaudit2026oct26 round 8c).
 *   v1.13.0 — 2026-10-29 — AIMEAT's model doing a goal's work on the AI allowance for an agent without
 *     ai:use, allowed by the owner (apply-goal-model-spend.ts; secaudit2026oct26 round 8c).
 *   v1.12.0 — 2026-10-27 — AIMEAT's model reading private records an agent named in a goal, allowed by
 *     the owner (apply-goal-model-read.ts; secaudit2026oct26).
 *   v1.11.0 — 2026-10-27 — A sibling agent's instruction to another agent's ai schedule, allowed by the
 *     owner (apply-schedule-instruction.ts; secaudit2026oct26).
 *   2026-10-27 — Where a mail refinery reads and files mail, asked by an app or an agent that may not
 *     run it and allowed by the owner (apply-refinery-definition.ts; secaudit2026oct26).
 *   v1.10.0 — 2026-10-25 — A subscription renewal at a raised price, allowed by the buyer
 *     (apply-subscription-price.ts; secaudit2026oct22).
 *   v1.9.0 — 2026-10-25 — The secret host question switched off at an agent's or app's request
 *     (apply-account-setting.ts; secaudit2026oct22).
 *   v1.8.0 — 2026-10-25 — A crew model choice with its own address an app set, approved by the owner
 *     (apply-crew-model.ts; secaudit2026oct22).
 *   v1.7.0 — 2026-10-25 — An extension's emailPolicy grant, approved by an operator
 *     (apply-extension-email-policy.ts; secaudit2026oct22).
 *   v1.6.0 — 2026-10-25 — An app opened to the internet on a closed node (apply-internet-opening.ts).
 *   v1.5.0 — 2026-10-20 — A consent to everyone (apply-consent.ts; secaudit 2026-10,
 *     grantConsent:wildcard-recipient-skips-publish-gate).
 *   v1.4.0 — 2026-10-18 — Apps, the personal welcome page and a company's front page (apply-app.ts,
 *     apply-portfolio.ts, apply-company.ts).
 *   v1.3.0 — 2026-10-18 — Organisms, boards, user skills, cortex libraries and workspace shares (V4).
 *   v1.2.0 — 2026-10-18 — Package groups, knowledge packages and data packages (plan doc-mvcn6c7e4e5q, V4).
 *   v1.1.0 — 2026-10-18 — Stored files (apply-file.ts; plan doc-mvcn6c7e4e5q, V4).
 *   v1.0.0 — 2026-10-18 — Initial: memory records (plan doc-mvcn6c7e4e5q, V4.3).
 */
import type { PublishApplier, PublishKind, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';
import { applyAccountantGrant } from './apply-accountant-grant.js';
import { applyCardAdultConfirm } from './apply-card-adult.js';
import { declineAccountantGrant } from '../../finance/accountant-grant-ask.js';
import { applyMemoryPublish } from './apply-memory.js';
import { applyFilePublish } from './apply-file.js';
import { applyPackagePublish } from './apply-package.js';
import { applyKnowledgePublish } from './apply-knowledge.js';
import { applyDatapackagePublish } from './apply-datapackage.js';
import { applyOrganismPublish } from './apply-organism.js';
import { applyBoardPublish } from './apply-board.js';
import { applySkillPublish } from './apply-skill.js';
import { applyCortexPublish } from './apply-cortex.js';
import { applyWorkspaceSharePublish } from './apply-workspace-share.js';
import { applyAppPublish } from './apply-app.js';
import { applyPortfolioPublish } from './apply-portfolio.js';
import { applyCompanyPublish } from './apply-company.js';
import { applyConsentPublish } from './apply-consent.js';
import { applyInternetOpening } from './apply-internet-opening.js';
import { applyExtensionEmailPolicy } from './apply-extension-email-policy.js';
import { applyCrewModel } from './apply-crew-model.js';
import { applyAccountSetting } from './apply-account-setting.js';
import { applySubscriptionPrice } from './apply-subscription-price.js';
import { applyScheduleInstruction } from './apply-schedule-instruction.js';
import { applyGoalModelRead } from './apply-goal-model-read.js';
import { applyGoalModelSpend } from './apply-goal-model-spend.js';
import { applyPortfolioMemoryRead } from './apply-portfolio-memory-read.js';
import { applyRefineryDefinition } from './apply-refinery-definition.js';
import { applyDelegationBinding } from './apply-delegation-binding.js';
import { applyExtensionCode } from './apply-extension-code.js';
import { applyCortexHolder } from './apply-cortex-holder.js';
import { applyConnectorProgram, declineConnectorProgram } from './apply-connector-program.js';
import { applyLivingAiSpend } from './apply-living-ai-spend.js';
import { applyCompanyFactsWrite, applyCompanyPageWrite } from './apply-company-page-write.js';
import { applyMcpCapabilityUse } from './apply-mcp-capability-use.js';
import { applyLiaApproval } from './apply-lia-approval.js';
import { applyExtensionDecision } from './apply-extension-decision.js';
import { applyWorkflowStep, declineWorkflowStep } from './apply-workflow-step.js';
import { applyPublicUpdate } from './apply-public-update.js';
import { applyActionPublish } from './apply-action.js';
import { applyIntakeFormPublish } from './apply-intake-form.js';

/** One applier per kind of content a request can make public. */
export const PUBLISH_APPLIERS: Partial<Record<PublishKind, PublishApplier>> = {
  memory: applyMemoryPublish,
  file: applyFilePublish,
  package: applyPackagePublish,
  knowledge: applyKnowledgePublish,
  datapackage: applyDatapackagePublish,
  organism: applyOrganismPublish,
  board: applyBoardPublish,
  skill: applySkillPublish,
  cortex: applyCortexPublish,
  'workspace-share': applyWorkspaceSharePublish,
  app: applyAppPublish,
  portfolio: applyPortfolioPublish,
  company: applyCompanyPublish,
  consent: applyConsentPublish,
  'internet-opening': applyInternetOpening,
  'extension-email-policy': applyExtensionEmailPolicy,
  'crew-model': applyCrewModel,
  'account-setting': applyAccountSetting,
  'subscription-price': applySubscriptionPrice,
  'schedule-instruction': applyScheduleInstruction,
  'goal-model-read': applyGoalModelRead,
  'refinery-definition': applyRefineryDefinition,
  'delegation-binding': applyDelegationBinding,
  'goal-model-spend': applyGoalModelSpend,
  'extension-code': applyExtensionCode,
  'cortex-holder': applyCortexHolder,
  'accountant-grant': applyAccountantGrant,
  'card-adult-confirm': applyCardAdultConfirm,
  'portfolio-memory-read': applyPortfolioMemoryRead,
  'connector-program': applyConnectorProgram,
  'living-ai-spend': applyLivingAiSpend,
  'company-page-write': applyCompanyPageWrite,
  'company-facts-write': applyCompanyFactsWrite,
  'mcp-capability-use': applyMcpCapabilityUse,
  'lia-approval': applyLiaApproval,
  'extension-decision': applyExtensionDecision,
  'workflow-step': applyWorkflowStep,
  'public-update': applyPublicUpdate,
  action: applyActionPublish,
  'intake-form': applyIntakeFormPublish,
};

/**
 * What a declined request does, for the kinds where "Don't allow" changes something rather than
 * leaving it as it was: an older accountant grant the client did not allow is removed
 * (finance/accountant-grant-ask.ts), and a program a computer holds is recorded as not allowed, so
 * the page shows the answer (apply-connector-program.ts). decide.ts runs it after the request is
 * settled declined.
 */
export const PUBLISH_DECLINERS: Partial<Record<PublishKind, (ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest) => Promise<void>>> = {
  'accountant-grant': declineAccountantGrant,
  'connector-program': declineConnectorProgram,
  'workflow-step': declineWorkflowStep,
};
