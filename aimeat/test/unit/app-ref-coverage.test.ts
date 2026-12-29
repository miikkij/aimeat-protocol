/**
 * @file test/unit/app-ref-coverage.test.ts
 * @description Every input that names a hosted app takes its name without `.html`, and a new input
 *   cannot be added without that being settled: this file fails on one that is not.
 *
 *   WHY. The rule (services/app-record/app-ref.ts) was written on 2026-11-20 and applied to the inputs known
 *   that day. Inputs added or missed since then refused `shop` for `shop.html` again: the `/v1/apps/me/`
 *   routes, the trail's `app` filter, the dependency map's `?app=` and the events ticket. Each time it
 *   was found by a person or a review, never by a gate. This file is that gate, on three surfaces:
 *
 *     PATHS  every route whose path names an app (`:filename`, `:app`) sits where
 *            middleware/app-ref-path.ts rewrites it, or is in PATH_RESOLVED_IN_HANDLER with the file
 *            that resolves it and the E2E test that proves it, or in PATH_NOT_A_HOSTED_APP.
 *     MCP    every catalog tool field that may name an app (by its name or its description) is proven
 *            by RUNNING its row in services/app/app-ref-inputs.ts on `shop`, or is in
 *            MCP_RESOLVED_ELSEWHERE with a file that calls the rule, or in MCP_NOT_A_HOSTED_APP.
 *     REST   every openapi.yaml query parameter and body field that may name an app, likewise:
 *            REST_RESOLVED_ELSEWHERE or REST_NOT_A_HOSTED_APP.
 *
 *   An entry in a list whose field or route no longer exists fails too, so the lists stay true. The
 *   AI budget's `app_id` is its own rule (services/ai/app-id.ts canonicalAiAppId, one id for `shop`
 *   and `shop.html` from the text alone), proven here by running it.
 * @version-history
 *   2026-12-26 — DELETE /v1/extension-permissions/{extension}/space ?part is listed as a part of a space, not an app.
 *   2026-12-24 — A team's app (aimeat_team_tools.app and its route) resolves in services/app-access/open-to.ts.
 *   2026-12-20 — The msc-roles path and tool name an app by its stable id.
 *   2026-12-20 — GET and DELETE /v1/apps/errors ?filename resolve the bare name.
 *   2026-12-19 — GET /v1/prompts/build-app-atelier ?part is listed as a part of the build specification.
 *   2026-12-19 — GET /v1/library-packs/{id} ?part is listed as a part of a library guide, not an app.
 *   2026-12-16 — GET /v1/pub ?filename is listed as a saved file name, not an app.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-12 — The app feedback tools and GET /v1/apps/feedback ?app take the bare name.
 *   v1.0.5 — 2026-12-12 — An AI function's app binding (function.visibility.bindings[].app) resolves in ai-functions/internal/references.ts.
 *   v1.0.4 — 2026-12-08 — The organism path and tool name an app by its stable id.
 *   v1.0.3 — 2026-12-08 — The transfer path and tool name an app by its stable id; the erasure's `apps` map is keyed by the person's own file names.
 *   v1.0.2 — 2026-12-08 — The three row tools' app_id is the stable id too.
 *   v1.0.1 — 2026-12-08 — An app space names its app by the stable id: the path and the seven tools' app_id are not a name.
 *   v1.0.0 — 2026-12-07 — Initial (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';
import { zodShapeFor } from '../../src/tool-catalog/zod-shape.js';
import { APP_REF_INPUTS, normalizeAppRefInput, type AppRefCtx } from '../../src/services/app/app-ref-inputs.js';
import { APP_OWNER_FILENAME_PATHS, CALLER_OWNER_SEGMENT, appRefPathMiddleware } from '../../src/middleware/app-ref-path.js';
import { canonicalAiAppId } from '../../src/services/ai/app-id.js';
import { appNotFoundMessage } from '../../src/services/app-record/app-ref.js';
import { withStoredAppNames } from '../../src/services/compliance-record/register.js';

/** A call to the rule. A file named in a RESOLVED list must make one. */
const CALLS_THE_RULE = /\b(resolveAppFilename|findAppFilename|resolveOwnerAppRef|resolveBindingRef|appFilenameCandidates|publishFilename|normalizeAppRefInput|refFilename|refOwnerFilename|resolveToolManifestId|appDataMapId|withStoredAppNames)\(/;
const callsTheRule = (file: string): boolean => existsSync(file) && CALLS_THE_RULE.test(readFileSync(file, 'utf8'));

// ─── PATHS ──────────────────────────────────────────────────────────────────────────────────────────

/** Path parameters that name an app. */
const APP_PATH_PARAMS = ['filename', 'app', 'appFilename', 'appId'];

/**
 * Routes whose path names an app outside the middleware: the file that resolves it, and the text in
 * test/e2e-app-ref-bare-name.ts that proves it (null only where the E2E runner cannot reach the route).
 */
const PATH_RESOLVED_IN_HANDLER: Record<string, { file: string; e2e: string | null; why: string }> = {
  'PATCH /v1/apps/:filename': {
    file: 'src/routes/apps/fork-manage.ts', e2e: "method: 'PATCH'",
    why: 'The owner may be named in the body (co-development), so the name resolves among that owner\'s apps, after the body is read.',
  },
  'DELETE /v1/apps/:filename': {
    file: 'src/routes/apps/fork-manage.ts', e2e: "method: 'DELETE'",
    why: 'The owner is the caller and the route reads the owner the same way PATCH does.',
  },
  'GET /:owner/:filename': {
    file: 'src/routes/subdomains.ts', e2e: null,
    why: 'Answers only on the app origin (apps.<apex>), which the E2E runner does not serve; the handler resolves the name itself.',
  },
};

/** Route prefixes whose path parameter names something that is not a hosted app. */
const PATH_NOT_A_HOSTED_APP: Record<string, string> = {
  '/v1/ecosystem-apps/:app': 'An ecosystem app (GEAI, `eco:` namespace) by its registered name: a connected program, never a file of the owner\'s.',
  '/v1/apps/:appId/transfer': 'An app by its stable id (`app_<uuidv7>`, routes/apps/transfer.ts), which never changes and is no name; the route lets anything else go on to the apps routers.',
  '/v1/apps/:appId/organism': 'An app by its stable id (`app_<uuidv7>`, routes/apps/organism.ts), which never changes and is no name; the route lets anything else go on to the apps routers.',
  '/v1/apps/:appId/msc-roles': 'An app by its stable id (`app_<uuidv7>`, routes/apps/msc-roles.ts), which never changes and is no name; the route lets anything else go on to the apps routers.',
  '/v1/apps/:appId/space': 'An app by its stable id (`app_<uuidv7>`, routes/apps/app-space.ts), which never changes and is no name: there is no `.html` to resolve, and the route lets anything else go on to the apps routers.',
};

function declaredRoutes(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) {
        for (const m of readFileSync(p, 'utf8').matchAll(/\b(?:router|app)\.(get|post|put|patch|delete|all)\(\s*['"`]([^'"`]+)['"`]/g)) {
          out.push(`${m[1].toUpperCase()} ${m[2]}`);
        }
      }
    }
  };
  for (const r of ['src/routes', 'src/server-bootstrap']) walk(r);
  return [...new Set(out)];
}

const appParamOf = (path: string): string | undefined =>
  APP_PATH_PARAMS.find(p => new RegExp(`/:${p}(?=/|$)`).test(path));

function coveredByMiddleware(path: string, param: string): boolean {
  return APP_OWNER_FILENAME_PATHS.some(prefix =>
    path.startsWith(`${prefix}:owner/:${param}`)
    || (prefix === '/v1/apps/' && path.startsWith(`${prefix}${CALLER_OWNER_SEGMENT}/:${param}`)));
}

describe('PATHS: every route that names an app in its path takes the bare name', () => {
  const routes = declaredRoutes();
  const named = routes.filter(r => appParamOf(r.slice(r.indexOf(' ') + 1)));

  it('is covered by the middleware, resolved in a listed handler, or listed as not a hosted app', () => {
    const uncovered = named.filter((r) => {
      const path = r.slice(r.indexOf(' ') + 1);
      const param = appParamOf(path)!;
      return !coveredByMiddleware(path, param) && !PATH_RESOLVED_IN_HANDLER[r]
        && !Object.keys(PATH_NOT_A_HOSTED_APP).some(prefix => path.startsWith(prefix));
    });
    expect(uncovered).toEqual([]);
  });

  it('names a handler file that calls the rule and an E2E test that proves it, for each listed route', () => {
    const e2e = readFileSync('test/e2e-app-ref-bare-name.ts', 'utf8');
    for (const [route, entry] of Object.entries(PATH_RESOLVED_IN_HANDLER)) {
      expect(named, `${route} is still declared`).toContain(route);
      expect(callsTheRule(entry.file), `${entry.file} calls the rule`).toBe(true);
      if (entry.e2e !== null) expect(e2e.includes(entry.e2e), `the E2E suite proves ${route}: ${entry.e2e}`).toBe(true);
    }
    for (const prefix of Object.keys(PATH_NOT_A_HOSTED_APP)) {
      expect(named.some(r => r.includes(` ${prefix}`)), `${prefix} still names a route`).toBe(true);
    }
  });
});

/** The request the middleware sees after optionalAuth(), and the URL it leaves. */
async function through(url: string, auth?: Record<string, unknown>): Promise<string> {
  const store = {
    async appFilenamesAmong(owner: { ownerGaii: string } | { ownerName: string }, candidates: string[]) {
      const name = 'ownerName' in owner ? owner.ownerName : '';
      const have = new Set(({ alice: ['shop.html'], me: ['shop.html', 'other.html'] } as Record<string, string[]>)[name ?? ''] ?? []);
      return candidates.filter(c => have.has(c));
    },
  };
  const q = url.indexOf('?');
  const req = { url, path: q >= 0 ? url.slice(0, q) : url, auth } as unknown as import('express').Request;
  await new Promise<void>((resolve) => { void appRefPathMiddleware(store)(req, {} as import('express').Response, () => resolve()); });
  return req.url;
}

describe('PATHS: `/v1/apps/me/<name>` names the caller\'s own app', () => {
  it('resolves among the apps of the account the session acts for', async () => {
    expect(await through('/v1/apps/me/shop/structure?x=1', { owner: 'alice', sub: 'alice', roles: ['owner'] }))
      .toBe('/v1/apps/me/shop.html/structure?x=1');
    expect(await through('/v1/apps/me/shop/design-spec', { owner: 'alice', sub: 'claude#alice@node-x', roles: ['agent'] }))
      .toBe('/v1/apps/me/shop.html/design-spec');
  });
  it('never resolves against an account named "me", nor for no caller, the anonymous identity or a visitor', async () => {
    expect(await through('/v1/apps/me/other/structure', { owner: 'alice', sub: 'alice', roles: ['owner'] })).toBe('/v1/apps/me/other/structure');
    expect(await through('/v1/apps/me/shop/structure')).toBe('/v1/apps/me/shop/structure');
    expect(await through('/v1/apps/me/shop/structure', { owner: 'alice', sub: 'alice', roles: ['agent'], anonymous: true })).toBe('/v1/apps/me/shop/structure');
    expect(await through('/v1/apps/me/shop/structure', { owner: 'alice@other-node', sub: 'alice@other-node', roles: ['federated'], federated: true }))
      .toBe('/v1/apps/me/shop/structure');
  });
  it('rewrites the cultivar app route too', async () => {
    expect(await through('/v1/cultivar/apps/alice/shop')).toBe('/v1/cultivar/apps/alice/shop.html');
  });
});

// ─── MCP ────────────────────────────────────────────────────────────────────────────────────────────

/** Field names that may name an app; a field whose description mentions an app's file is a hit too. */
const APP_FIELD_NAMES = new Set(['filename', 'from_filename', 'new_filename', 'app', 'app_id', 'app_filename', 'apps', 'from_app',
  'join_apps', 'focus', 'binding', 'bindings', 'grantee', 'target', 'ref', 'part', 'policy', 'gen_rules', 'defaults']);
const APP_IN_DESCRIPTION = /\.html\b|owner\/filename|app's (file )?name|the app's name/i;

/** MCP fields resolved by code the tool calls (its service or the REST route it reaches): that file. */
const MCP_RESOLVED_ELSEWHERE: Record<string, { file: string; why: string }> = {
  'aimeat_admin_app_errors_review.app': { file: 'src/services/app/error-review.ts', why: 'reviewAppErrors resolves the app with resolveAppFilename.' },
  'aimeat_skill_list.binding': { file: 'src/services/skills.ts', why: 'Both surfaces list by the binding through listSkills.' },
  'aimeat_organism_update.join_apps': { file: 'src/services/organism/operations/app-join.ts', why: 'joinAppsUpdate stores each entry as the app\'s owner/filename.' },
  'aimeat_app_publish.filename': { file: 'src/mcp/apps.ts', why: 'publishFilename: an existing app by its name, a new HTML app as name.html.' },
  'aimeat_app_manage.target': { file: 'src/services/subdomain/sites.ts', why: 'A subdomain\'s target is resolved where both surfaces store it.' },
  'aimeat_app_tools_publish.app_id': { file: 'src/services/app-tools-record/manifest-read.ts', why: 'resolveToolManifestId, shared by both surfaces.' },
  'aimeat_app_tools_get.app_id': { file: 'src/services/app-tools-record/manifest-read.ts', why: 'resolveToolManifestId, shared by both surfaces.' },
  'aimeat_app_tool_invoke.app': { file: 'src/services/app-tools-record/manifest-read.ts', why: 'resolveToolManifestId, shared by both surfaces.' },
  'aimeat_app_feedback_send.app': { file: 'src/mcp/app-feedback.ts', why: 'refOf: resolveAppFilename among the named owner\'s apps; the CLI dispatch sends it on the path, which app-ref-path resolves.' },
  'aimeat_app_feedback_list.app': { file: 'src/mcp/app-feedback.ts', why: 'refOf, as for aimeat_app_feedback_send.' },
  'aimeat_app_feedback_update.app': { file: 'src/mcp/app-feedback.ts', why: 'refOf, as for aimeat_app_feedback_send.' },
  'aimeat_app_feedback_to_roadmap.app': { file: 'src/mcp/app-feedback.ts', why: 'refOf, as for aimeat_app_feedback_send.' },
  'aimeat_app_feedback_withdraw.app': { file: 'src/mcp/app-feedback.ts', why: 'refOf, as for aimeat_app_feedback_send.' },
  'aimeat_app_template_propose.derived_from.filename': { file: 'src/services/app/template-proposals.ts', why: 'proposeTemplate, which both surfaces call.' },
  'aimeat_checkout_open.items[].app': { file: 'src/commerce/product-sale.ts', why: 'A sellable item resolves where both surfaces price it.' },
  'aimeat_company_front_page.target': { file: 'src/services/company/company-service.ts', why: 'Resolved where both surfaces check the front page.' },
  'aimeat_compliance_register_read.app': { file: 'src/services/compliance/docs-access.ts', why: 'The access check both surfaces share.' },
  'aimeat_compliance_register_write.app': { file: 'src/services/compliance/docs-access.ts', why: 'The access check both surfaces share.' },
  'aimeat_classification.app': { file: 'src/services/classification/labels.ts', why: 'The label target resolves where both surfaces read and write it.' },
  'aimeat_dataproduct.sources[].app': { file: 'src/services/dataproduct/internal/sources-memory.ts', why: 'The data-map id (appDataMapId) is one id for name and name.html.' },
  'aimeat_trail_list.app': { file: 'src/services/activity/place-trail.ts', why: 'readOwnTrail, which both surfaces call (fixed 2026-12-07).' },
  'aimeat_team_tools.app': { file: 'src/services/app-access/open-to.ts', why: 'appFromAddress, which every act of both surfaces calls (services/team/tools.ts).' },
  'aimeat_cultivar_copies.app': { file: 'src/services/cultivar/copies.ts', why: 'appParts tries the rule\'s candidates.' },
  'aimeat_cultivar_offer.part': { file: 'src/services/cultivar/service.ts', why: 'A part\'s origin.app resolves among the caller\'s own apps (ownAppRef).' },
};

/** MCP fields that name something that is not a hosted app, with what they name. */
const MCP_NOT_A_HOSTED_APP: Record<string, string> = {
  'aimeat_appdev_pitfall_report.way_out.ref': 'What takes the entry off the list: a wish id, a finding id, a skill section or a sentence.',
  'aimeat_intake_form_define.defaults': 'Fixed values the node writes into every submission of the form.',
  'aimeat_app_transfer.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_organism.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_msc_roles.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_owner_erasure_plan.apps': 'A map keyed by the file names of the apps of the caller, matched against the file names their stable ids carry (services/app/transfer/erasure-plan.ts); a name of no app of theirs is simply no choice.',
  'aimeat_admin_owner_delete.apps': 'A map keyed by the file names of the apps of the account, as in aimeat_owner_erasure_plan.',
  'aimeat_app_space_list.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_read.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_write.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_upload.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_delete.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_promote.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_adopt.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_usage.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_rows_append.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_rows_read.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_app_space_rows_delete.app_id': 'An app by its stable id (app_<uuidv7>), no name to resolve.',
  'aimeat_workflow_run.target': 'Where a trial run writes: "sandbox" or "live".',
  'aimeat_ai_transcribe.filename': 'The audio file name the provider sees; its extension names the format.',
  'aimeat_datapackage_export.ref': 'A data package: pkg:owner/name.',
  'aimeat_datapackage_withdraw.ref': 'A data package: pkg:owner/name.',
  'aimeat_datapackage_sell.ref': 'A data package: pkg:owner/name.',
  'aimeat_capabilities_create.source.ref': 'Where a capability runs: an extension action, ext:<name>:<action>.',
  'aimeat_capabilities_update.source.ref': 'Where a capability runs: an extension action, ext:<name>:<action>.',
  'aimeat_dataproduct.aggregate.by[].part': 'The part of a time a summary groups by: day, week, month or year.',
  'aimeat_app_template_get.part': 'A section of the template to read.',
  'aimeat_skill_get.ref': 'A skill ref: node:{name}, user:{owner}/{name} or ws:{org}/{ws}/{name}.',
  'aimeat_skill_link.ref': 'A skill ref.',
  'aimeat_skill_unlink.ref': 'A skill ref.',
  'aimeat_workspace_member_grant.grantee': 'A person or an agent: owner name, GHII or GAII.',
  'aimeat_workspace_member_revoke.grantee': 'A person or an agent: owner name, GHII or GAII.',
  'aimeat_app_manage.name': 'The display name of the app, not its address.',
  'aimeat_app_manage.dev_level': 'A development level.',
  'aimeat_compliance_register_read.part': 'A section of the register.',
  'aimeat_compliance_register_write.part': 'A section of the register.',
  'aimeat_classification.policy': 'The classification policy of the account.',
  'aimeat_mail_read.filename': 'An attachment\'s file name in a mail message.',
  'aimeat_files_write.filename': 'A file\'s name in a connected file store.',
  'aimeat_content_risk.ref': 'A content-risk mark, as the list gave it.',
  'aimeat_goal_set.ref': 'A storage key, record key, address or text attached to a goal.',
  'aimeat_goal_answer.ref': 'A storage key, record key, address or text attached to a goal.',
  'aimeat_receiver.target': 'Where a receiver writes: a key, a prefix or a workspace space.',
  'aimeat_admin_usage_watch.target': 'A usage watch timeline search: part of a path, an account or an id the acts named.',
  'aimeat_admin_usage_watch_steps.target': 'What a usage watch step holds: a network, an account, an agent and an act.',
  'aimeat_admin_computers.ref': 'The operator\'s own order id of an agent computer.',
  'aimeat_cultivar_get.part': 'A Cultivar part by its name.',
  'aimeat_cultivar_take.part': 'A Cultivar part by its name.',
  'aimeat_cultivar_try.part': 'A Cultivar part by its name.',
  'aimeat_cultivar_status.part': 'A Cultivar part by its name.',
  'aimeat_ecosystem_app_revoke.app': 'An ecosystem app by its registered name, not a hosted file.',
};

/** MCP fields that are the AI budget's app id: one id for both spellings (services/ai/app-id.ts). */
const MCP_AI_APP_ID: string[] = [
  'aimeat_ai_job_start.app_id', 'aimeat_decide.app_id', 'aimeat_decision_list.app_id', 'aimeat_decide_run.app_id',
  'aimeat_voice_reply.app_id', 'aimeat_voice_speak.app_id', 'aimeat_ai_capabilities.app_id', 'aimeat_ai_transcribe.app_id',
  'aimeat_ai_embed.app_id', 'aimeat_image_generate.app_id', 'aimeat_operator_ai_config.app_allowlist',
];

/** A field value to try per field, when `shop`, `alice/shop` and `app:alice/shop` do not fit its shape. */
const MCP_SAMPLES: Record<string, unknown[]> = {
  'aimeat_overview.focus': ['app:shop'],
  'aimeat_designbook_propose.part': [{ app: { filename: 'shop' } }, { from_app: 'shop' }],
  'aimeat_ai_policy_set.policy': [{ apps: { 'alice/shop': { allow: true } } }],
  'aimeat_ai_role_set.bindings': [{ 'alice/shop': 'p1' }],
  'aimeat_ai_gen_rules_set.gen_rules': [{ exceptions: [{ app: 'alice/shop' }] }],
  'aimeat_package_compose.apps': [['shop']],
  'aimeat_package_compose_set.apps': [['shop']],
  'aimeat_package_compose_set.defaults': [{ shop: {} }],
  'aimeat_workspace_update.apps': [[{ owner: 'alice', filename: 'shop' }]],
};

const ctxFor = (): AppRefCtx => ({
  storage: {
    async appFilenamesAmong(owner: { ownerGaii?: string; ownerName?: string }, candidates: string[]) {
      const name = owner.ownerName ?? String(owner.ownerGaii ?? '').split('@')[0];
      return name === 'alice' ? candidates.filter(c => c === 'shop.html') : [];
    },
    async getMemory() { return null; },
  } as unknown as AppRefCtx['storage'],
  callerOwner: 'alice',
  nodeId: 'node-x',
});

/**
 * The fields of a JSON Schema that may name an app, to three levels deep: `a.b` for a property of an
 * object, `a[].b` for a property of a list's items. `deref` follows a `$ref` where the schema has them.
 */
function appFieldsOf(schema: unknown, deref: (s: any) => any = s => s): string[] {
  const out: string[] = [];
  const walk = (s: any, pre: string, depth: number): void => {
    s = deref(s);
    if (!s || typeof s !== 'object' || depth > 3) return;
    for (const k of ['allOf', 'oneOf', 'anyOf']) for (const x of s[k] ?? []) walk(x, pre, depth);
    for (const [k, v] of Object.entries<any>(s.properties ?? {})) {
      if (APP_FIELD_NAMES.has(k) || APP_IN_DESCRIPTION.test(String(deref(v)?.description ?? ''))) out.push(pre + k);
      walk(v, `${pre}${k}.`, depth + 1);
      const items = deref(v)?.items;
      if (items) walk(items, `${pre}${k}[].`, depth + 1);
    }
  };
  walk(schema, '', 0);
  return [...new Set(out)];
}

/** Every `tool.field` (nested as `tool.a.b`, `tool.a[].b`) of the catalog that may name an app. */
function mcpHits(): string[] {
  const hits: string[] = [];
  for (const d of CLI_FALLBACK_TOOL_DEFINITIONS) {
    let schema: unknown;
    try { schema = z.toJSONSchema(z.object(zodShapeFor(d.name)), { io: 'input', unrepresentable: 'any' }); } catch { schema = undefined; }
    const fields = schema ? appFieldsOf(schema) : [];
    // A field the JSON Schema could not carry is still read from the catalog entry itself.
    for (const [field, f] of Object.entries(d.input as Record<string, { description?: string }>)) {
      if (APP_FIELD_NAMES.has(field) || APP_IN_DESCRIPTION.test(f.description ?? '')) fields.push(field);
    }
    for (const f of new Set(fields)) hits.push(`${d.name}.${f}`);
  }
  return hits;
}

/** Does the tool's row in APP_REF_INPUTS turn `shop` in this field into `shop.html`? */
async function rowResolves(tool: string, field: string): Promise<boolean> {
  if (!APP_REF_INPUTS[tool]) return false;
  // A nested field (`a.b`, `a[].b`) needs a sample of its top-level field in MCP_SAMPLES.
  const top = field.split(/[.[]/)[0];
  const samples = MCP_SAMPLES[`${tool}.${field}`] ?? ['shop', 'alice/shop', 'app:alice/shop'];
  for (const sample of samples) {
    const input: Record<string, unknown> = { owner: 'alice', kind: 'app', [top]: structuredClone(sample) };
    await normalizeAppRefInput(tool, input, ctxFor());
    if (JSON.stringify(input).includes('shop.html')) return true;
  }
  return false;
}

describe('MCP: every tool field that names an app takes the bare name', () => {
  const hits = mcpHits();

  it('is resolved by its row, by a file that calls the rule, or is listed as something else', async () => {
    const uncovered: string[] = [];
    for (const key of hits) {
      if (MCP_NOT_A_HOSTED_APP[key] || MCP_RESOLVED_ELSEWHERE[key] || MCP_AI_APP_ID.includes(key)) continue;
      const [tool, field] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)];
      if (!(await rowResolves(tool, field))) uncovered.push(key);
    }
    expect(uncovered).toEqual([]);
  });

  it('names, for each field resolved elsewhere, a file that calls the rule', () => {
    const wrong = Object.entries(MCP_RESOLVED_ELSEWHERE).filter(([, e]) => !callsTheRule(e.file)).map(([k, e]) => `${k} → ${e.file}`);
    expect(wrong).toEqual([]);
  });

  it('lists only fields that still exist', () => {
    const listed = [...Object.keys(MCP_RESOLVED_ELSEWHERE), ...Object.keys(MCP_NOT_A_HOSTED_APP), ...MCP_AI_APP_ID];
    expect(listed.filter(k => !hits.includes(k))).toEqual([]);
  });
});

// ─── REST query and body ────────────────────────────────────────────────────────────────────────────

const at = (file: string, why: string) => ({ file, why });

/** REST inputs resolved where the route or the service it calls reads them: that file. */
const REST_RESOLVED_ELSEWHERE: Record<string, { file: string; why: string }> = {
  'GET /v1/app-grants/authorize ?app': at('src/routes/app-grants.ts', 'resolveOwnerAppRef before the grant is built.'),
  'GET /v1/apps/feedback ?app': at('src/services/app/feedback-ops.ts', 'myAppsFeedbackFor matches the name by appFilenameCandidates.'),
  'POST /v1/capabilities function.visibility.bindings': at('src/services/ai-functions/internal/references.ts', 'Each app binding resolves with resolveOwnerAppRef at publish.'),
  'POST /v1/capabilities function.visibility.bindings[].app': at('src/services/ai-functions/internal/references.ts', 'Each app binding resolves with resolveOwnerAppRef at publish.'),
  'GET /v1/auth/app-grant-silent ?app': at('src/routes/app-grants.ts', 'resolveOwnerAppRef for the framing app.'),
  'POST /v1/appdev/templates derived_from.filename': at('src/services/app/template-proposals.ts', 'proposeTemplate, both surfaces.'),
  'POST /v1/teams/{id}/tools app': at('src/services/app-access/open-to.ts', 'appFromAddress, which every act on a team\'s apps calls (services/team/tools.ts).'),
  'POST /v1/classification/exceptions app': at('src/services/classification/labels.ts', 'The label target resolves in the service.'),
  'GET /v1/classification/label ?app': at('src/services/classification/labels.ts', 'The label target resolves in the service.'),
  'PUT /v1/classification/label app': at('src/services/classification/labels.ts', 'The label target resolves in the service.'),
  'POST /v1/classification/label/review app': at('src/services/classification/labels.ts', 'The label target resolves in the service.'),
  'PUT /v1/ai/policy policy': at('src/routes/ai-policy.ts', 'The aimeat_ai_policy_set row of the shared table.'),
  'PUT /v1/ai/policy policy.apps': at('src/routes/ai-policy.ts', 'The aimeat_ai_policy_set row of the shared table.'),
  'PUT /v1/ai/gen-rules gen_rules': at('src/routes/ai-gen-rules.ts', 'The aimeat_ai_gen_rules_set row of the shared table.'),
  'PUT /v1/ai/gen-rules gen_rules.exceptions[].app': at('src/routes/ai-gen-rules.ts', 'The aimeat_ai_gen_rules_set row of the shared table.'),
  'PUT /v1/ai/roles bindings': at('src/routes/ai-roles.ts', 'The aimeat_ai_role_set row of the shared table.'),
  'PUT /v1/admin/compliance/usecases usecases[].apps': at('src/services/compliance-record/register.ts', 'withStoredAppNames before the write and in the dry run (fixed 2026-12-07).'),
  'GET /v1/compliance/draft ?app': at('src/services/compliance/docs-access.ts', 'The access check the compliance documents share.'),
  'GET /v1/compliance/lia/draft ?app': at('src/services/compliance/docs-access.ts', 'The access check the compliance documents share.'),
  'GET /v1/compliance/lia/{id}/document ?app': at('src/services/compliance/docs-access.ts', 'The access check the compliance documents share.'),
  'GET /v1/compliance/gaps ?app': at('src/services/compliance/docs-access.ts', 'The access check the compliance documents share.'),
  'GET /v1/build-with-you/trail ?app': at('src/services/activity/place-trail.ts', 'readOwnTrail (fixed 2026-12-07).'),
  'GET /v1/apps/cost ?app_id': at('src/routes/apps-cost.ts', 'resolveOwnerAppRef on the query.'),
  'GET /v1/apps/errors ?filename': at('src/routes/apps/errors.ts', 'own() resolves the app with resolveAppFilename.'),
  'DELETE /v1/apps/errors ?filename': at('src/routes/apps/errors.ts', 'own() resolves the app with resolveAppFilename.'),
  'POST /v1/admin/app-errors/review app': at('src/services/app/error-review.ts', 'reviewAppErrors resolves the app with resolveAppFilename.'),
  'GET /v1/apps/visitors ?app_id': at('src/routes/apps-visitors.ts', 'ownApp resolves the app.'),
  'GET /v1/apps/visitors ?filename': at('src/routes/apps-visitors.ts', 'ownApp resolves the app.'),
  'PUT /v1/apps/visitors/measurement app_id': at('src/routes/apps-visitors.ts', 'ownApp resolves the app.'),
  'PUT /v1/apps/visitors/measurement filename': at('src/routes/apps-visitors.ts', 'ownApp resolves the app.'),
  'POST /v1/exchange/entitlements app_id': at('src/routes/exchange.ts', 'The aimeat_exchange_accept row of the shared table.'),
  'POST /v1/exchange/grants app_id': at('src/routes/exchange.ts', 'refOwnerFilename on the body.'),
  'POST /v1/exchange/grants reason.app_id': at('src/routes/exchange.ts', 'refOwnerFilename on the body.'),
  'GET /v1/exchange/grants ?app_id': at('src/routes/exchange.ts', 'refOwnerFilename on the query.'),
  'POST /v1/exchange/grants/revoke app_id': at('src/routes/exchange.ts', 'refOwnerFilename on the body.'),
  'POST /v1/exchange/offerings app_id': at('src/routes/exchange-market.ts', 'resolveToolManifestId for an app-tool offering.'),
  'POST /v1/exchange/reconcile app_id': at('src/routes/exchange-market.ts', 'resolveToolManifestId (fixed 2026-12-07).'),
  'POST /v1/exchange/needs app_id': at('src/routes/exchange-market.ts', 'The aimeat_exchange_need_post row of the shared table.'),
  'PUT /v1/dataproducts/{name} sources[].app': at('src/services/dataproduct/internal/sources-memory.ts', 'The data-map id (appDataMapId) is one id for name and name.html.'),
  'POST /v1/dataproducts/{name}/preview sources[].app': at('src/services/dataproduct/internal/sources-memory.ts', 'The data-map id (appDataMapId).'),
  'POST /v1/dataproducts/{name}/describe sources[].app': at('src/services/dataproduct/internal/sources-memory.ts', 'The data-map id (appDataMapId).'),
  'POST /v1/commerce/checkout-sessions items[].app': at('src/commerce/product-sale.ts', 'A sellable item resolves where it is priced.'),
  'POST /v1/admin/subdomains target': at('src/services/subdomain/sites.ts', 'The target resolves where it is stored.'),
  'PATCH /v1/admin/subdomains/{subdomain} target': at('src/services/subdomain/sites.ts', 'The target resolves where it is stored.'),
  'POST /v1/apps filename': at('src/routes/apps/publish.ts', 'publishFilename.'),
  'POST /v1/designbook part': at('src/routes/designbook.ts', 'The aimeat_designbook_propose row of the shared table.'),
  'POST /v1/designbook/keep filename': at('src/routes/designbook.ts', 'The aimeat_designbook_keep row of the shared table.'),
  'POST /v1/designbook/{id}/adopt filename': at('src/routes/designbook.ts', 'The aimeat_designbook_adopt row of the shared table.'),
  'POST /v1/cultivar/parts part': at('src/services/cultivar/service.ts', 'origin.app resolves among the caller\'s own apps (ownAppRef).'),
  'POST /v1/cultivar/parts part.origin.app': at('src/services/cultivar/service.ts', 'ownAppRef.'),
  'POST /v1/apps/{owner}/{filename}/draft/seed from_filename': at('src/routes/apps/drafts.ts', 'resolveAppFilename on from_filename.'),
  'POST /v1/apps/{owner}/{filename}/fork new_filename': at('src/services/app/lifecycle.ts', 'forkApp names the fork as a publish would (fixed 2026-12-07).'),
  'POST /v1/apps/backup/restore selections[].filename': at('src/services/apps-backup/import.ts', 'The rule\'s candidates against the archive\'s apps (fixed 2026-12-07).'),
  'PUT /v1/organisms/{id} join_apps': at('src/services/organism/operations/app-join.ts', 'joinAppsUpdate.'),
  'PUT /v1/organisms/{id}/workspace apps': at('src/routes/organisms/workspace-ops.ts', 'The aimeat_workspace_update row of the shared table.'),
  'PUT /v1/organisms/{id}/workspace apps[].filename': at('src/routes/organisms/workspace-ops.ts', 'The aimeat_workspace_update row of the shared table.'),
  'POST /v1/app-store/purchase app_filename': at('src/routes/app-store.ts', 'resolveAppFilename for the named owner.'),
  'GET /v1/app-store/license-check ?app_filename': at('src/routes/app-store.ts', 'resolveAppFilename for the named owner.'),
  'GET /v1/dependencies ?app': at('src/routes/dependencies.ts', 'resolveOwnerAppRef before the visibility check (fixed 2026-12-07).'),
  'GET /v1/skills ?binding': at('src/services/skills.ts', 'listSkills resolves the binding.'),
  'POST /v1/packages/compose apps': at('src/routes/packages.ts', 'The aimeat_package_compose row of the shared table.'),
  'POST /v1/packages/compose-set apps': at('src/routes/packages.ts', 'The aimeat_package_compose_set row of the shared table.'),
  'POST /v1/packages/compose-set defaults': at('src/routes/packages.ts', 'The aimeat_package_compose_set row renames the defaults\' keys.'),
  'PUT /v1/mcp-servers/{id}/grants grantee': at('src/routes/mcp-servers.ts', 'The aimeat_mcp_grant_set row of the shared table.'),
  'POST /v1/connections/{id}/delegations app_id': at('src/services/connections/delegation-binding.ts', 'The label binds to the channel owner\'s app by the rule.'),
  'GET /v1/overview ?focus': at('src/routes/overview.ts', 'The aimeat_overview row of the shared table.'),
  'GET /v1/admin/usage/calls ?app_id': at('src/routes/admin/usage.ts', 'resolveOwnerAppRef on the query (fixed 2026-12-07).'),
  'POST /v1/events/ticket app': at('src/services/app/news.ts', 'appStreamTopic (fixed 2026-12-07).'),
  'POST /v1/events/visitor-ticket app': at('src/services/app/news.ts', 'appStreamTopic (fixed 2026-12-07).'),
  'GET /v1/visibility/behaviour ?app': at('src/routes/visibility-behaviour.ts', 'Resolves the app in the route.'),
  'PUT /v1/visibility/behaviour/settings app': at('src/routes/visibility-behaviour.ts', 'Resolves the app in the route.'),
  'POST /v1/visibility/behaviour/fix app': at('src/routes/visibility-behaviour.ts', 'Resolves the app in the route.'),
  'PUT /v1/companies/{id}/front-page target': at('src/services/company/company-service.ts', 'Resolved where the front page is checked.'),
};

/** REST inputs that name something that is not a hosted app, with what they name. */
const REST_NOT_A_HOSTED_APP: Record<string, string> = {
  'POST /v1/appdev/pitfalls/learned way_out.ref': 'What takes the entry off the list: a wish id, a finding id, a skill section or a sentence.',
  'PATCH /v1/appdev/pitfalls/learned/{category}/{slug} way_out.ref': 'The same, on an entry that exists.',
  'PUT /v1/dataproducts/{name} aggregate.by[].part': 'The part of a time a summary groups by: day, week, month or year.',
  'POST /v1/dataproducts/{name}/preview aggregate.by[].part': 'The part of a time a summary groups by.',
  'POST /v1/dataproducts/{name}/describe aggregate.by[].part': 'The part of a time a summary groups by.',
  'GET /v1/library-packs/{id} ?part': 'One part of a library guide, by the id the answer lists in guide_parts (data/library-packs/guide.ts).',
  'GET /v1/prompts/build-app-atelier ?part': 'One part or platform section of the build specification, by the id /v1/prompts/build-app-atelier/sections lists (routes/prompts-atelier.ts).',
  'DELETE /v1/extension-permissions/{extension}/space ?part': 'One part of what an extension keeps in a person\'s memory, by the id the answer lists in spaces (services/extension/person-permission.ts).',
  'GET /v1/admin/usage-watch/timeline ?target': 'A usage watch timeline search: part of a path, an account or an id the acts named.',
  'POST /v1/admin/usage-watch/steps target': 'What a usage watch step holds: a network, an account, an agent and an act.',
  'DELETE /v1/owners/{name} apps': 'A map keyed by the file names of the apps of the account, matched against the file names their stable ids carry (services/app/transfer/erasure-plan.ts); a name of no app of theirs is no choice.',
  'DELETE /v1/admin/owners/{name} apps': 'The same map, when an operator erases the account.',
  'DELETE /v1/admin/owners/{name} ?apps': 'The same map, as a query parameter.',
  'GET /v1/me/erasure-plan ?apps': 'The same map as `apps` of the erasure, to try the choices beforehand.',
  'POST /v1/ecosystem-apps/hello app': 'An ecosystem app introducing itself by its registered name.',
  'GET /v1/ecosystem/subscriptions ?app': 'An ecosystem app by its registered name.',
  'POST /v1/ecosystem/subscriptions app': 'An ecosystem app by its registered name.',
  'DELETE /v1/ecosystem/subscriptions ?app': 'An ecosystem app by its registered name.',
  'GET /v1/prompts/build-app/agent/{name} ?part': 'A section of the prompt.',
  'GET /v1/appdev/templates/{id} ?part': 'A section of the template.',
  'PUT /v1/classification/policy policy': 'The classification policy of the account.',
  'POST /v1/ai/complete files[].filename': 'A file name the provider sees.',
  'PUT /v1/ai/policy policy.appliesTo.apps': 'A switch: whether the policy holds for apps as a class of caller.',
  'PUT /v1/ai/routing routing.defaults': 'The routing defaults per AI capability.',
  'PUT /v1/ai/decide/settings policy': 'The decision model\'s settings.',
  'POST /v1/ai/transcribe filename': 'The audio file name the provider sees.',
  'POST /v1/kyc/{org}/risk-assessment/recorded ref': 'A risk assessment record.',
  'POST /v1/goals/{id}/material ref': 'A storage key, record key, address or text attached to a goal.',
  'POST /v1/goals/{id}/works/{workId}/answer ref': 'A storage key, record key, address or text.',
  'PATCH /v1/apps/{filename} seo.title': 'The app\'s title for search engines.',
  'PATCH /v1/apps/{filename} ai_provenance': 'How the content was made.',
  'POST /v1/apps/{owner}/{filename}/purchases ref': 'A product of the app, by its own ref.',
  'POST /v1/apps/{owner}/{filename}/purchases/{id}/use ref': 'A product of the app, by its own ref.',
  'POST /v1/flags targetType': 'The kind of thing flagged.',
  'POST /v1/intake/forms defaults': 'A form\'s default values.',
  'POST /v1/organisms/{id}/workspace-access/grant grantee': 'A person or an agent.',
  'POST /v1/organisms/{id}/workspace-access/revoke grantee': 'A person or an agent.',
  'POST /v1/agents/{name}/skills ref': 'A skill ref.',
  'DELETE /v1/agents/{name}/skills ?ref': 'A skill ref.',
  'POST /v1/capabilities source.ref': 'An extension action, ext:<name>:<action>.',
  'PUT /v1/capabilities/{id} source.ref': 'An extension action, ext:<name>:<action>.',
  'POST /v1/schedules app': 'A connected ecosystem app whose capability the schedule calls.',
  'POST /v1/agents/{name}/schedules app': 'A connected ecosystem app whose capability the schedule calls.',
  'PUT /v1/workflows/{id} trigger.app': 'The ecosystem app whose event starts the workflow.',
  'POST /v1/workflows/{id}/run target': 'Where a trial run writes: "sandbox" or "live".',
  'POST /v1/agents/{name}/tasks resources.files[].ref': 'A stored file.',
  'POST /v1/agents/{name}/tasks/{id}/event details': 'What an agent reports it did, kept as written for the activity log.',
  'POST /v1/content/risk/accept ref': 'A content-risk mark.',
  'POST /v1/content/risk/unaccept ref': 'A content-risk mark.',
  'POST /v1/content/risk/release ref': 'A content-risk mark.',
  'POST /v1/connections/publish app_id': 'The label a channel owner\'s delegation gave an app, matched as the delegation stored it.',
  'POST /v1/connections/{id}/read/{resource} filename': 'A file in a connected account.',
  'GET /v1/pub/{gaii}/{key} ?filename': 'The name a downloaded file is saved as.',
  'POST /v1/signals/{owner}/{streamId}/hit ref': 'A signal\'s reference.',
  'POST /v1/publications/{id}/changes ref': 'Where in a publication a change is: a section and a language (federation phase E).',
  'POST /v1/publications/following/{publisher}/{id}/ask target': 'Where in a publication a piece of feedback is about: version, section, language, region, device.',
  'POST /v1/federation/publications/{owner}/{id}/feedback target': 'The same target, as the holder sends it to the publisher.',
};

/** REST inputs that are the AI budget's app id (services/ai/app-id.ts). */
const REST_AI_APP_ID: string[] = [
  'POST /v1/ai/complete app_id', 'GET /v1/ai/capabilities ?app_id', 'POST /v1/ai/embed app_id', 'POST /v1/ai/jobs app_id',
  'POST /v1/ai/decide app_id', 'GET /v1/ai/decisions ?app_id', 'POST /v1/ai/decide/runs app_id', 'POST /v1/ai/image app_id',
  'POST /v1/ai/stream app_id', 'POST /v1/ai/speak app_id', 'POST /v1/ai/transcribe app_id',
];

function restHits(): string[] {
  const doc = YAML.parse(readFileSync('../openapi.yaml', 'utf8'));
  const deref = (s: any): any => (s && s.$ref ? deref(s.$ref.split('/').slice(1).reduce((o: any, k: string) => o?.[k], doc)) : s);
  const hits: string[] = [];
  for (const [path, ops] of Object.entries<any>(doc.paths)) {
    for (const [method, op] of Object.entries<any>(ops)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      const fields: string[] = (op.parameters ?? []).map(deref)
        .filter((p: any) => p?.in === 'query' && (APP_FIELD_NAMES.has(p.name) || APP_IN_DESCRIPTION.test(String(p.description ?? ''))))
        .map((p: any) => `?${p.name}`);
      fields.push(...appFieldsOf(op.requestBody?.content?.['application/json']?.schema, deref));
      for (const f of new Set(fields)) hits.push(`${method.toUpperCase()} ${path} ${f}`);
    }
  }
  return hits;
}

describe('REST: every query parameter and body field that names an app takes the bare name', () => {
  const hits = restHits();

  it('is resolved in a listed file or listed as something else', () => {
    const uncovered = hits.filter(k => !REST_RESOLVED_ELSEWHERE[k] && !REST_NOT_A_HOSTED_APP[k] && !REST_AI_APP_ID.includes(k));
    expect(uncovered).toEqual([]);
  });

  it('names, for each input resolved elsewhere, a file that calls the rule', () => {
    const wrong = Object.entries(REST_RESOLVED_ELSEWHERE).filter(([, e]) => !callsTheRule(e.file)).map(([k, e]) => `${k} → ${e.file}`);
    expect(wrong).toEqual([]);
  });

  it('lists only inputs that still exist', () => {
    const listed = [...Object.keys(REST_RESOLVED_ELSEWHERE), ...Object.keys(REST_NOT_A_HOSTED_APP), ...REST_AI_APP_ID];
    expect(listed.filter(k => !hits.includes(k))).toEqual([]);
  });
});

describe('a name that matches nothing is named back as sent', () => {
  it('appNotFoundMessage quotes the name exactly', () => {
    expect(appNotFoundMessage(' zz-none ')).toBe('No app named "zz-none".');
  });
  it('no endpoint answers a missing app with a sentence that leaves the name out', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) { if (e !== 'static') walk(p); } else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk('src');
    // A file whose answer a recorded fixture holds byte for byte; changing it is the developer's decision.
    const RECORDED: Record<string, string> = {
      [join('src', 'services', 'app-parties', 'service.ts')]: 'test/fixtures/credential-strategies/table.json records this 404 body.',
    };
    const nameless = files.filter(f => !RECORDED[f] && /['"`]No such app\.['"`]|No app to follow at that address/.test(readFileSync(f, 'utf8')));
    expect(nameless).toEqual([]);
  });
});

describe('the compliance register keeps an app as its stored owner/filename', () => {
  it('withStoredAppNames resolves `alice/shop` and keeps a name that matches nothing', async () => {
    const out = await withStoredAppNames(ctxFor().storage, [
      { id: 'u1', title: 'A', apps: ['alice/shop', 'alice/shop.html', 'carol/none'] } as never,
      { id: 'u2', title: 'B' } as never,
    ]);
    expect((out[0] as { apps: string[] }).apps).toEqual(['alice/shop.html', 'alice/shop.html', 'carol/none']);
    expect((out[1] as { apps?: string[] }).apps).toBeUndefined();
  });
});

describe('the AI budget\'s app id is one id for both spellings', () => {
  it('canonicalAiAppId gives `shop` for `shop` and `shop.html`, with or without the owner\'s own prefix', () => {
    const own = 'alice@node-x';
    for (const v of ['shop', 'shop.html', 'alice/shop', 'alice/shop.html']) expect(canonicalAiAppId(v, own)).toBe(canonicalAiAppId('shop', own));
  });
});
