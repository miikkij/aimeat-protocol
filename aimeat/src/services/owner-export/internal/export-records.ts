/**
 * @file src/services/owner-export/internal/export-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of the GDPR export (GET /v1/owners/:name/export, export.ts) that it did
 *   not carry until 2026-11-19 (feature audit 2026-11-19, item 4.2): the person's message threads
 *   and contacts, their companies and bookkeeping (invoices, vouchers, fiscal years), their outbound
 *   contacts and the mail sent to them, their agents' tasks with each task's events, their
 *   schedules, capabilities, installed packages, help questions, sharing groups, decision-model
 *   results and account events. The feature list promised "everything an account holds", and
 *   erasure already knew these stores (storage/erased-account-records.ts); the export did not.
 *
 *   SHAPE. Each record is given as the store holds it, because the export is for the person and for
 *   a program that takes their data elsewhere, and a renamed copy would drop whatever a later field
 *   adds. A message thread is the thread's summary with its messages; a task carries its events; a
 *   company carries its sending identity, its register checks, its signatories and its e-invoice account.
 *
 *   WHAT STAYS OUT. A company's mail password (only whether one is set, as every read shows it) and the
 *   key of its e-invoice account. A
 *   message attachment's bytes, like a stored file's: the attachment is named with its size and
 *   storage key, and the bytes are downloaded from their own endpoint.
 *
 *   SCOPE. Every read names the account's own GHII as the owner, so another account's rows are never
 *   read. A thread is the person's own mailbox copy (the other side keeps theirs).
 * @structure exportAccountRecords(storage, ghii, principals, name) · paged()
 * @usage
 *   const records = ghii ? await exportAccountRecords(storage, ghii, [ghii, ...agentGaiis], name) : null;
 * @version-history
 *   2026-12-26 — A company has its register checks, signatories and e-invoice account id (security review
 *     portion 79).
 *   2026-12-25 — ai_decisions holds every decision: the read asked 500 a page of a store that answers
 *     200 and stopped after the first page, and its time cursor skipped rows of one millisecond
 *     (security review portion 61a, F-3ab503a057).
 *   2026-12-23 — scheduled_jobs has the held instruction of a schedule (security review portion 40, C7).
 *   2026-12-22 — capabilities holds the rows the person's agents made as well (security review portion 33, C3).
 *   2026-12-13 — scheduled_jobs reads every schedule the account erasure deletes (scope or maker is the
 *     account), not only those scoped to the GHII (decision 4 of the M4 security review).
 *   2026-11-26 — Moved from routes/owners/ to services/owner-export/, unchanged: the export's sections
 *     are read by a service now (account-sections.ts), and a service imports no route file.
 *   v1.0.0 — 2026-11-19 — Initial (feature audit 2026-11-19, item 4.2).
 */
import type { Storage } from '../../../storage/interface.js';
import { toPublicSmtp } from '../../../models/company-smtp-schemas.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { HELD_KINDS, readInstructionHold } from '../../schedule/instruction-hold.js';

/** Rows read per page. */
const PAGE = 500;
/** The most AI decisions the store answers in one page (its limit is capped at 200). */
const DECISION_PAGE = 200;
/** A ceiling on pages, so a store that ignores the offset cannot loop for ever. */
const MAX_PAGES = 2000;

/**
 * Every row of an offset-paged listing. The offset moves by what came back and the loop ends on an
 * empty page, so a store that caps a page below PAGE still gives every row.
 */
async function paged<T>(read: (limit: number, offset: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await read(PAGE, out.length);
    if (rows.length === 0) break;
    out.push(...rows);
  }
  return out;
}

/** The person's mailbox: each thread's summary and its messages, both directions. */
async function messageThreads(storage: Storage, ghii: string) {
  const out = [];
  for (const c of await storage.listConversations(ghii)) {
    const messages = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { messages: rows, total } = await storage.listConversation(ghii, c.conversationId, { page, perPage: PAGE });
      messages.push(...rows);
      if (rows.length < PAGE || page * PAGE >= total) break;
    }
    out.push({ ...c, messages });
  }
  return out;
}

/** Companies, each with its sending identity without the password, its register checks and signatories, and its e-invoice account without the key. */
async function companies(storage: Storage, ghii: string) {
  const rows = await paged((limit, offset) => storage.listCompanies({ ownerGhii: ghii, limit, offset }));
  const out = [];
  for (const company of rows) {
    const [smtp, checked, einvoice] = await Promise.all([
      storage.getCompanySmtp(company.id), storage.getCompanyVerification(company.id), storage.getCompanyEinvoiceAccount(company.id),
    ]);
    out.push({
      ...company, smtp: smtp ? toPublicSmtp(smtp) : null,
      verification: checked?.verification ?? null, signatories: checked?.signatories ?? null, einvoice_account_id: einvoice?.accountId ?? null,
    });
  }
  return out;
}

/** The agents' tasks (filed under the owner), each with its events. */
async function agentTasks(storage: Storage, ghii: string) {
  const tasks = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { tasks: rows, total } = await storage.listAgentTasksByOwner(ghii, { page, perPage: PAGE });
    tasks.push(...rows);
    if (rows.length < PAGE || page * PAGE >= total) break;
  }
  const out = [];
  for (const task of tasks) {
    const events = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { events: rows, total } = await storage.listTaskEvents(task.id, { page, perPage: PAGE });
      events.push(...rows);
      if (rows.length < PAGE || page * PAGE >= total) break;
    }
    out.push({ ...task, events });
  }
  return out;
}

/** The decision model's results for the account, newest first (cursor-paged by time). */
async function aiDecisions(storage: Storage, ghii: string) {
  const out = [];
  let after: { before: string; beforeId: string } | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    // The store answers at most DECISION_PAGE rows, so a page of PAGE read as the last one and the
    // export stopped after 200; the cursor names the last row's id too, so a page boundary inside one
    // millisecond skips none (F-3ab503a057).
    const { items } = await storage.listAiDecisions({ ownerGhii: ghii, limit: DECISION_PAGE, ...(after ?? {}) });
    out.push(...items);
    if (items.length < DECISION_PAGE) break;
    const last = items[items.length - 1];
    after = { before: last.createdAt, beforeId: last.id };
  }
  return out;
}

/** Sharing groups and the shares made to them, for the person and each agent. */
async function sharing(storage: Storage, principals: string[]) {
  const groups = [];
  const shares = [];
  for (const p of principals) {
    groups.push(...await storage.listSharingGroups(p));
    shares.push(...await storage.listGroupSharesByOwner(p));
  }
  return { groups, shares };
}

/**
 * Every schedule that acts in this account, by the account erasure's own rule (services/owner/
 * erasure.ts, step scheduled_jobs): its scope names the account, or the person made it. Until
 * 2026-12-13 the export read the GHII scope only, and a job filed under the bare name or made by the
 * person in another scope was erased without having been exported.
 *
 * A schedule whose new instruction waits for the person says so in `held_instruction`: who gave it, when,
 * and the instruction the schedule had before, which the node keeps outside the schedule
 * (services/schedule/instruction-hold.ts).
 */
async function scheduledJobs(storage: Storage, ghii: string, name: string) {
  const jobs = (await storage.listScheduledJobs({})).filter(j => j.createdBy === ghii || j.createdBy === name
    || j.ownerScope === ghii || j.ownerScope === name);
  const nodeId = parseGaiiLoose(ghii).node;
  return Promise.all(jobs.map(async j => {
    const hold = HELD_KINDS.has(j.type) ? await readInstructionHold(storage, nodeId, j.id) : null;
    return hold ? { ...j, held_instruction: { by: hold.by, at: hold.at, previous_input: hold.previous_input } } : j;
  }));
}

/** The account-level records the export did not carry before 2026-11-19. */
export async function exportAccountRecords(storage: Storage, ghii: string, principals: string[], name: string) {
  const share = await sharing(storage, principals);
  return {
    message_threads: await messageThreads(storage, ghii),
    contacts: await storage.listContacts(ghii),
    companies: await companies(storage, ghii),
    invoices: await paged((limit, offset) => storage.listInvoices({ ownerGhii: ghii, limit, offset })),
    quotes: await paged((limit, offset) => storage.listQuotes({ ownerGhii: ghii, limit, offset })),
    vouchers: await paged((limit, offset) => storage.listVouchers({ ownerGhii: ghii, limit, offset })),
    fiscal_years: await storage.listFiscalYears(ghii),
    outbound_contacts: await paged((limit, offset) => storage.listOutboundContacts({ ownerGhii: ghii, limit, offset })),
    outbound_messages: await paged((limit, offset) => storage.listOutboundMessages({ ownerGhii: ghii, limit, offset })),
    agent_tasks: await agentTasks(storage, ghii),
    scheduled_jobs: await scheduledJobs(storage, ghii, name),
    // The account's own rows and its agents': what the erasure's step `capabilities` deletes.
    capabilities: await storage.listCapabilitiesOfAccount(ghii),
    package_instances: await paged(async (limit, offset) => (await storage.listInstances({ ownerGhii: ghii, limit, offset })).instances),
    help_questions: await storage.listHelpQuestionsByOwner(ghii, { limit: 100_000 }),
    sharing_groups: share.groups,
    group_shares: share.shares,
    ai_decisions: await aiDecisions(storage, ghii),
    account_events: [
      ...await paged((limit, offset) => storage.listAccountEvents({ ownerGhii: ghii, limit, offset })),
      ...await paged((limit, offset) => storage.listAccountEventArchive({ ownerGhii: ghii, limit, offset })),
    ],
  };
}
