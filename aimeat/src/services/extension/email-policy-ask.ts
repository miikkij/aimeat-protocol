/**
 * @file src/services/extension/email-policy-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's `emailPolicy: 'unrestricted'` is the operator's grant: it lifts
 *   ctx.email's recipient check, so the extension's code mails any address under this node's mail
 *   identity (services/extension/internal/email.ts). The operator in person and the operator's agent holding
 *   operator:admin set it at once. Anyone else who may manage the extension ASKS, and the change
 *   waits for an operator's one-press answer under the approval standard
 *   (services/permission/approval-standard.ts); the extension keeps the policy it has until then.
 *
 *   WHY ASK AND NOT REFUSE (secaudit2026oct22; Jouni, 2026-10-25). Round 6 answered such a caller
 *   403 OPERATOR_REQUIRED, and a script change by it dropped the grant. The developer rejected both:
 *   a fix makes a use safe and never forbids it. So:
 *     - a request for 'unrestricted' through the config route, its MCP twin or a manifest the caller
 *       installs or redeploys files a question to the operators; nothing about the policy changes;
 *     - a new script written by such a caller holds the grant back from the new code (the extension
 *       mails under the normal recipient rules meanwhile) and asks the operators to confirm it;
 *     - an install or update from a manifest does the same on every path (emailGrantAfterWrite), also
 *       when the new manifest does not name emailPolicy: the update removes the grant either way, so
 *       the answer says it. An operator's own update that removes it answers a warning.
 *   A narrowing (any other value) is not a grant and is set at once.
 *
 *   WHAT AN APPROVAL CONFIRMS. That extension, installed by that account, at that version and with
 *   those action scripts (their digest): code written after the question was asked is not what the
 *   operator saw, and the request ends `outdated` (publish-decisions/internal/apply-extension-email-policy.ts).
 * @structure EMAIL_POLICY_KEY · UNRESTRICTED_EMAIL · grantsUnrestrictedEmail · actionCodeDigest ·
 *   EmailPolicyAsk · askOperatorsForEmailPolicy · EmailGrantAnswer · emailGrantAfterWrite
 * @usage
 *   const asked = await askOperatorsForEmailPolicy({ storage, config }, ext, requesterOf(ctx, caller), 'asked');
 *   const grant = await emailGrantAfterWrite(ctx, { written, before, manifestYaml, isOperator, requester });
 * @version-history
 *   2026-12-30 — The manifest is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   2026-12-30 — The question names the version it is about, and an approval that names an earlier one's
 *     revision is refused (publish-requests/revision.ts; security review portion 98, F1).
 *   2026-12-29 — A question is about the code stored when it is asked, an operator's update moves a
 *     waiting one too, and "held it before" is read from the record the write replaced (change proof).
 *   2026-12-29 — A question that still waits moves to every later version of the code, whoever of the
 *     account writes it, so an approval lands on the code that runs; the script PATCH asks
 *     emailGrantAfterWrite too.
 *   2026-12-29 — emailGrantAfterWrite: PUT, POST, aimeat_extension_install and the ZIP upload ask one
 *     function, which also asks when the update removed the grant and the manifest does not name it, and
 *     warns an operator whose update removed it (appdev pitfall ext/extension-update-drops-email-policy).
 *     manifestAsksUnrestrictedEmail is part of it now.
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, leads 294 and 354 reworked; the approval standard).
 */
import { createHash } from 'node:crypto';
import { readYaml } from '../../utils/read-yaml.js';
import type { ExtensionRecord } from '../../storage/interface.js';
import { accountGhii, fileAsk, publishRequestedBody } from '../publish-requests/ask.js';
import {
  effectiveState, listPublishRequests, sameRequester,
  type PublishRequest, type PublishRequester, type PublishStoreCtx,
} from '../publish-requests/store.js';
import { stableStringify } from '../../utils/stable-json.js';
import { logger } from '../../utils/logger.js';

export const EMAIL_POLICY_KEY = 'emailPolicy';
export const UNRESTRICTED_EMAIL = 'unrestricted';
/** The request kind of the operators' question. */
const EMAIL_POLICY_KIND = 'extension-email-policy';
/** The locale key of a question about code that changed (the other words are `approval_email_policy`). */
const CODE_CHANGED_WORDS = 'approval_email_policy_code';

/** Does this config hold the operator's grant? Only 'unrestricted' lifts the recipient check. */
export function grantsUnrestrictedEmail(config: Record<string, unknown> | undefined): boolean {
  return config?.[EMAIL_POLICY_KEY] === UNRESTRICTED_EMAIL;
}

/** The digest of the extension's action scripts, by action id: the code an operator confirms. */
export function actionCodeDigest(actions: ExtensionRecord['actions'] | undefined): string {
  const code = (actions ?? []).map(a => ({ id: a.id, script: a.scriptContent ?? '' })).sort((x, y) => x.id.localeCompare(y.id));
  return createHash('sha256').update(stableStringify(code)).digest('hex');
}

/**
 * The emailPolicy this manifest names, or undefined when it names none. Read from the YAML the caller
 * sent, because the builder strips the key for a caller that is not an operator (manifest.ts
 * stripNodeOwnedConfig). A descriptor (`emailPolicy: { default: unrestricted }`) and a bare value
 * both count.
 */
function manifestEmailPolicy(manifestYaml: unknown): unknown {
  if (typeof manifestYaml !== 'string' || !manifestYaml.includes(EMAIL_POLICY_KEY)) return undefined;
  try {
    const cfg = (readYaml(manifestYaml) as { config?: Record<string, unknown> } | null)?.config;
    const raw = cfg?.[EMAIL_POLICY_KEY];
    return (raw && typeof raw === 'object' && 'default' in raw ? (raw as { default: unknown }).default : raw) ?? undefined;
  } catch (err) {
    // The builder refused this manifest already, with the parser's own words.
    logger.warn('emailPolicy ask: the manifest does not parse', { error: String(err) });
    return undefined;
  }
}

/** What a route adds to its answer: the filed question, or why none was filed. */
export type EmailPolicyAsk =
  | { approval_request: ReturnType<typeof publishRequestedBody> }
  | { warnings: Array<{ code: 'APPROVAL_NOT_ASKED'; message: string }> };

/**
 * Ask the operators to let `ext` (as it is stored now) mail any address. `reason` says why: the
 * caller asked for it, or the caller wrote new code for an extension that held the grant. Files one
 * question per (asker, extension); a second ask names the newest code. Never throws.
 */
export async function askOperatorsForEmailPolicy(
  ctx: PublishStoreCtx, ext: ExtensionRecord, requester: PublishRequester, reason: 'asked' | 'code-changed',
): Promise<EmailPolicyAsk> {
  const why = reason === 'code-changed'
    ? `The code of ${ext.name} changed, it is now version ${ext.version}, and the permission to email any address belonged to its earlier code. `
      + 'Until an operator confirms it for the new code, the extension emails only the addresses the normal rules allow.'
    : `The question is about version ${ext.version} of ${ext.name}. `
      + 'Emailing any address goes out under this node\'s own mail identity, so an operator of the node decides it. '
      + 'Until then the extension emails only the addresses the normal rules allow.';
  try {
    const filed = await fileAsk(ctx, ext.installedBy, requester, {
      kind: EMAIL_POLICY_KIND,
      // `digest` and `version` bind the code; they are left out of the fingerprint, so a second ask
      // about the same extension moves the standing question to the newest code (store.ts).
      target: { extension: ext.name, installer: ext.installedBy, version: ext.version, digest: actionCodeDigest(ext.actions) },
      title: `the extension ${ext.name} emailing any address`,
      name: ext.name,
      change: { field: EMAIL_POLICY_KEY, from: reason === 'code-changed' ? 'held back from new code' : (ext.config?.[EMAIL_POLICY_KEY] ?? null), to: UNRESTRICTED_EMAIL },
      approval: {
        approver: 'operators',
        asks: `let the extension ${ext.name} email any address`,
        why,
        // The answered notice says where an operator changes it later: the extensions page of administration.
        change: { link: '/v1/admin?tab=extensions', key: 'approval_change.extensions' },
        i18n: { key: reason === 'code-changed' ? CODE_CHANGED_WORDS : 'approval_email_policy', vars: { extension: ext.name, account: ext.installedBy, version: ext.version } },
      },
    });
    if (filed.ok) return { approval_request: publishRequestedBody(ctx, filed) };
    return { warnings: [{ code: 'APPROVAL_NOT_ASKED', message: `The operators were not asked, so ${ext.name} emails only the addresses the normal rules allow: ${filed.message}` }] };
  } catch (err) {
    logger.warn('emailPolicy ask: the question could not be filed', { extension: ext.name, error: String(err) });
    return { warnings: [{ code: 'APPROVAL_NOT_ASKED', message: `The operators could not be asked, so ${ext.name} emails only the addresses the normal rules allow. Try again in a moment.` }] };
  }
}

/** What an install or update answers about the grant: `answer` is spread into the body, `warnings` joins its list. */
export interface EmailGrantAnswer {
  answer: {
    approval_request?: Extract<EmailPolicyAsk, { approval_request: unknown }>['approval_request'];
    approval_warnings?: Extract<EmailPolicyAsk, { warnings: unknown }>['warnings'];
  };
  warnings: string[];
}

/**
 * Asked by every path that writes an extension's code, after the write: PUT and POST /v1/extensions,
 * aimeat_extension_install, the ZIP upload and the PATCH of one script. New code never carries the grant
 * over (config-write.ts newCode), so when the record written does not hold it and either the manifest
 * asks for it or the record the write replaced (`before`, null on an install or a no-op) held it:
 *   - a caller that is not an operator caller: the operators are asked, about the code just stored;
 *   - an operator caller whose update removed the grant: a warning that says so and how to set it
 *     again, since an operator needs nobody's approval.
 * A question about this extension that still waits moves to the code just stored, also when another
 * principal of the account asked it or the manifest is silent: an approval binds a version and its
 * scripts, so one left on the earlier code would end outdated. A question the operators answered is not
 * asked again by a silent manifest. The script route (PATCH) asks this too, with no manifest.
 * An operator's update moves a waiting question the same way and files none of its own; the script
 * PATCH of an operator leaves it (`moveWaiting: false`), so an approval pressed after it is outdated.
 * A manifest that names a narrower emailPolicy declines the grant itself, so nothing is asked or said.
 *
 * Every question is about the extension as it is STORED when it is asked, not about `written`: an
 * earlier update that finishes after a later one would otherwise put the question on code that no
 * longer runs.
 */
export async function emailGrantAfterWrite(
  ctx: PublishStoreCtx,
  write: {
    written: ExtensionRecord; before: ExtensionRecord | null; manifestYaml: unknown; isOperator: boolean; requester: PublishRequester;
    /** False: a waiting question stays on the code it names. */
    moveWaiting?: boolean;
  },
): Promise<EmailGrantAnswer> {
  const { before, isOperator } = write;
  const nothing: EmailGrantAnswer = { answer: {}, warnings: [] };
  const stored = await storedNow(ctx, write.written);
  if (!stored) return nothing;
  const named = manifestEmailPolicy(write.manifestYaml);
  const asks = named === UNRESTRICTED_EMAIL;
  // The manifest declines the grant itself.
  if (!asks && named !== undefined) return nothing;
  const held = grantsUnrestrictedEmail(stored.config);
  const removed = !held && grantsUnrestrictedEmail(before?.config);
  // Nothing waits to be said to a caller that is not an operator once the running code holds the grant.
  if (held && !isOperator) return nothing;

  const standing = write.moveWaiting === false ? [] : await standingEmailQuestions(ctx, stored);
  const own = isOperator ? undefined : standing.find(q => sameRequester(q.requested_by, write.requester));
  let mine: EmailPolicyAsk | null = null;
  if (!isOperator && (asks || removed || own)) {
    mine = await askAboutStored(ctx, stored, write.requester, removed ? 'code-changed' : own ? reasonOf(own) : 'asked');
  }
  // Another principal's question about this extension moves to the new code under its own asker, who hears the answer.
  let theirs: EmailPolicyAsk | null = null;
  for (const q of standing) {
    if (q === own) continue;
    const moved = await askAboutStored(ctx, stored, q.requested_by, reasonOf(q));
    theirs ??= moved;
  }
  if (isOperator) return removed ? { answer: {}, warnings: [removedByOperator(stored.name)] } : nothing;
  const asked = mine ?? theirs;
  if (!asked) return nothing;
  return { answer: 'approval_request' in asked ? { approval_request: asked.approval_request } : { approval_warnings: asked.warnings }, warnings: [] };
}

const removedByOperator = (name: string): string =>
  `emailPolicy: the permission to email any address belonged to the earlier code of ${name} and was removed with this update. `
  + `${name} now emails only the addresses the normal rules allow. To give the permission to the new code, call aimeat_extension_config_set `
  + `with name "${name}" and config { "${EMAIL_POLICY_KEY}": "${UNRESTRICTED_EMAIL}" }, or send the same config to PATCH /v1/extensions/${encodeURIComponent(name)}/config.`;

/** The extension as it is stored now; null when it is gone or another account's. A failed read answers `ext`. */
async function storedNow(ctx: PublishStoreCtx, ext: ExtensionRecord): Promise<ExtensionRecord | null> {
  try {
    const now = await ctx.storage.getExtension(ext.name);
    return now && now.installedBy === ext.installedBy ? now : null;
  } catch (err) {
    logger.warn('emailPolicy ask: the stored extension could not be read', { extension: ext.name, error: String(err) });
    return ext;
  }
}

/** How many times a question is moved again because other code was stored while it was filed. */
const ASK_ATTEMPTS = 5;

/** Ask about the stored code, and again when other code was stored while the question was filed. */
async function askAboutStored(
  ctx: PublishStoreCtx, stored: ExtensionRecord, requester: PublishRequester, reason: 'asked' | 'code-changed',
): Promise<EmailPolicyAsk> {
  let about = stored;
  for (let attempt = 1; ; attempt++) {
    const asked = await askOperatorsForEmailPolicy(ctx, about, requester, reason);
    const now = attempt < ASK_ATTEMPTS ? await storedNow(ctx, about) : null;
    if (!now || (now.version === about.version && actionCodeDigest(now.actions) === actionCodeDigest(about.actions))) return asked;
    about = now;
  }
}

/** The questions about this extension's grant that still wait for the operators, whoever of the account asked. */
async function standingEmailQuestions(ctx: PublishStoreCtx, ext: ExtensionRecord): Promise<PublishRequest[]> {
  try {
    const all = await listPublishRequests(ctx.storage, accountGhii(ext.installedBy, ctx.config.nodeId));
    return all.filter(r => r.kind === EMAIL_POLICY_KIND && effectiveState(r) === 'awaiting_owner'
      && r.target.extension === ext.name && r.target.installer === ext.installedBy);
  } catch (err) {
    // The code is stored already; the update answers without the waiting question.
    logger.warn('emailPolicy ask: the waiting questions could not be read', { extension: ext.name, error: String(err) });
    return [];
  }
}

/** Why a waiting question was asked, kept when it moves to newer code. */
function reasonOf(question: PublishRequest): 'asked' | 'code-changed' {
  return question.approval?.i18n.key === CODE_CHANGED_WORDS ? 'code-changed' : 'asked';
}
