/**
 * @file prompts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Routes for serving tiered system prompts (tier0 through tier2, anonymous,
 *   openclaw, package-builder) and prompt packages. Each tier provides progressively
 *   more context to AI agents based on their authentication level.
 * @version-history
 *   2027-01-02 -- GET /v1/prompts/:tier keeps its two counts for up to 30 seconds, and a tier without them
 *     reads neither table.
 *   2026-12-26 -- GET /v1/prompts/hello-mcp?start=1 answers with the one start message of the new
 *     home (services/welcome/start-message.ts).
 *   2026-12-26 -- GET /v1/portal/prompts/:promptId lists the cortexes with services/prompt-defaults/cortex-list.ts,
 *     as the MCP prompt does: one short line per cortex, with its installer.
 *   2026-12-27 -- A prompt's counts leave out what the node withholds (consumer accounts phase 5).
 *   2026-12-14 -- GET /v1/agents/me/handbook/:module reads the module from services/prompts/handbook-module.ts,
 *     which aimeat_handbook_get { module } reads too.
 *   (2026-11-19) GET /v1/prompts/build-app answers with the Atelier specification in its paste
 *     delivery, behind a notice that the Classic one is retired (services/builder/classic-retired.ts).
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-10-25 -- GET /v1/portal/prompts/:promptId names only the cortexes the caller may see (visibleCortexes;
 *     secaudit2026oct22).
 *   2026-10-21 -- The hello-page funnel marker asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-12-13 -- Mounts /v1/prompts/tours/sections (the guided tours of this node's own pages,
 *     routes/help/tours.ts).
 *   v1.17.0 -- 2026-10-15 -- Mounts /v1/prompts/places/sections (where things are on this node's own
 *     pages, routes/prompts-places.ts).
 *   v1.16.0 -- 2026-10-14 -- Mounts GET /v1/prompts/home-ideas, the ideas the home offers (prompts-home-ideas.ts).
 *   v1.15.1 -- 2026-10-11 -- The openclaw prompt's integration_guide is the Hello Integration walkthrough
 *     this node serves; it named the OpenClaw setup page of the repository, which no route served.
 *   v1.15.0 -- 2026-10-11 -- Mounts the build instructions for an app that shows one agent's work
 *     (prompts-build-app-agent.ts).
 *   v1.14.0 -- 2026-10-11 -- GET /v1/agents/me/handbook moves to prompts-agent-handbook.ts
 *     (max-file-lines), where its task queue also changes: no `wait` endpoint, and nothing queued
 *     for a stopped agent.
 *   v1.13.0 -- 2026-10-02 -- Mounts the setting explanations in parts (prompts-settings.ts).
 *   v1.12.0 -- 2026-10-01 -- Mounts the feature map in parts (prompts-features.ts).
 *   v1.11.0 -- 2026-09-18 -- Mounts the layered build specification (prompts-build-app-layers.ts).
 *     GET /v1/ai-tools carries `model_recommendation` (services/ai/model-recommendation.ts).
 *   v1.0.0 -- 2026-03-01 -- Initial tiered prompts (0, 1, 2, anonymous)
 *   v1.1.0 -- 2026-05-21 -- Extend tier1 response with directives, task queue, and agent endpoints
 *   v1.2.0 -- 2026-05-22 -- Add GET /v1/prompts/tier1/:module for modular prompt system
 *   v1.9.0 -- 2026-08-19 -- GET /v1/prompts/playbook/:id: the recipe behind one playbook, over an
 *     allowlist (services/home-playbooks.ts) so it can never become a generic reader of the
 *     operator's prompts.
 *   v1.3.0 -- 2026-05-27 -- Add /v1/agents/me/handbook routes, 301 redirects from old tier1 paths
 *   v1.3.1 -- 2026-05-28 -- Add neutral handbook content aliases and stop advertising owner-only task start to agents
 *   v1.4.0 -- 2026-05-30 -- Add GET /v1/agents/me/handbook/surface/:role serving the v2 per-role surface handbooks
 *   v1.5.0 -- 2026-06-13 -- Add GET /v1/prompts/draft-offer: guided "draft my offer" prompt (offers/
 *     workflows liaison), with node_id/gaii/agent_name substituted from the caller's auth.
 *   v1.6.0 -- 2026-06-13 -- Add GET /v1/agents/me/handbook/offerings: the "Offerings & Workflows for
 *     agents" page (constant-backed, registered before /:module).
 *   v1.8.0 -- 2026-08-11 -- GET /v1/prompts/build-app returns `spec_token`, the digest of the spec
 *     it just served. The publish gate (services/app-spec-gate.ts) reports whether a publisher
 *     carried it, which is the difference between asking an agent to read the spec and being able
 *     to tell whether it did.
 *   v1.7.0 -- 2026-07-13 -- Add GET /v1/prompts/build-app: the canonical app-building prompt (same
 *     text as the app-catalog Create-new-app button), node-served so agentic coders get the paved path.
 *   v1.10.0 -- 2026-09-03 -- GET /v1/prompts/build-cortex, registered from routes/prompts-cortex.ts (this file is at the size limit).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, optionalAuth } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { listVisibleCortexes } from '../services/cortex/cortex-list.js';
import { cortexListForPrompt } from '../services/prompt-defaults/cortex-list.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { sendPlainText } from '../middleware/plain-text.js';
import { substituteVariables, resolvePromptContent } from '../services/prompts/variables.js';
import { parseGaiiLoose } from '../utils/gaii.js';
import { handbookForRole } from '../services/handbooks/index.js';
import { isV2Role, V2_ROLES } from '../tool-catalog/surfaces.js';
import { DRAFT_OFFER_PROMPT } from '../services/prompts/draft-offer-prompt.js';
import { OFFERINGS_HANDBOOK } from '../services/handbooks/offerings-handbook.js';
import { retiredBuildAppText } from '../services/builder/classic-retired.js';
import { PLAYBOOKS } from '../services/home/playbooks.js';
import { buildExtensionPrompt } from '../services/builder/extension-prompt.js';
import { registerBuildCortexPrompt } from './prompts-cortex.js';
import { buildAppdevFlowPrompt } from '../services/appdev/flow-prompt.js';
import { HELLO_MCP_KEY, buildHelloMcpPrompt, buildOrganismSetupPrompt } from '../services/node-docs/hello-mcp.js';
import { buildStartMessage } from '../services/welcome/start-message.js';
import { registerIntentPoolPrompt } from './prompts-intent-pool.js';
import { registerHomeIdeasPrompt } from './prompts-home-ideas.js';
import { registerOpenItemsPrompt } from './prompts-open-items.js';
import { registerAtelierPrompt } from './prompts-atelier.js';
import { registerAtelier2Prompt } from './prompts/atelier-2.js';
import { registerFeaturesPrompt } from './prompts-features.js';
import { registerPlacesPrompt } from './prompts-places.js';
import { registerToursPrompt } from './help/tours.js';
import { registerSettingsPrompt } from './prompts-settings.js';
import { registerHelloIntegrationPrompt } from './prompts-hello-integration.js';
import { registerBuildAppLayerPrompts } from './prompts-build-app-layers.js';
import { registerBuildAppAgentPrompt } from './prompts-build-app-agent.js';
import { buildAgentConnectPrompt, buildAgentConnectSteps } from '../services/agent/connect-prompt.js';
import { buildAgentOnboardPrompt } from '../services/agent/onboard-prompt.js';
import { buildAiToolSetup } from '../services/ai/tool-setup.js';
import { MODEL_RECOMMENDATION } from '../services/ai/model-recommendation.js';
import { logger } from '../utils/logger.js';
import { registerAgentHandbook } from './prompts-agent-handbook.js';
import { readHandbookModule } from '../services/prompts/handbook-module.js';
import { standingActions, standingAgents } from '../storage/withheld.js';
import { cached, TTL } from '../services/cache.js';

export function promptsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // ── Handbook routes (replace /v1/prompts/tier1) ──

  // GET /v1/agents/me/handbook/surface/:role -- v2 purpose-scoped surface handbook.
  // Registered before /:module so "surface" is not mistaken for a module name.
  router.get('/v1/agents/me/handbook/surface/:role', requireAuth(), async (req, res) => {
    const role = req.params.role as string;
    if (!isV2Role(role)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Unknown surface: ${role}. Valid: ${V2_ROLES.join(', ')}`));
      return;
    }
    const content = handbookForRole(role);
    res.json(success(config.nodeId, { surface: role, content, system_prompt: content }));
  });

  // GET /v1/agents/me/handbook/offerings -- "Offerings & Workflows for agents" page.
  // Registered before /:module so "offerings" is not treated as a DB-backed module name.
  router.get('/v1/agents/me/handbook/offerings', requireAuth(), async (req, res) => {
    const gaii = req.auth?.sub ?? 'unknown';
    const parsed = parseGaiiLoose(gaii);
    const content = substituteVariables(OFFERINGS_HANDBOOK, {
      node_id: config.nodeId,
      agent_name: parsed.agent || req.auth?.owner || 'your-agent',
    });
    res.json(success(config.nodeId, { module: 'offerings', content, system_prompt: content }, [
      { description: 'Guided offer-drafting prompt', method: 'GET', url: '/v1/prompts/draft-offer' },
      { description: 'Publish the offer', method: 'POST', url: '/v1/memory' },
    ]));
  });

  // GET /v1/agents/me/handbook/:module -- Feature module handbooks (auth required)
  router.get('/v1/agents/me/handbook/:module', requireAuth(), async (req, res) => {
    // The same text aimeat_handbook_get { module } serves (services/prompts/handbook-module.ts).
    const read = await readHandbookModule({ storage, config }, req.auth?.sub ?? 'unknown',
      req.params.module as string, req.headers['accept-language'] as string);
    if (!read.ok) {
      res.status(404).json(error(config.nodeId, read.code, read.message));
      return;
    }
    res.json(success(config.nodeId, {
      tier: '1',
      module: read.module,
      content: read.content,
      system_prompt: read.content,
    }));
  });

  // GET /v1/agents/me/handbook -- Agent operating handbook (prompts-agent-handbook.ts)
  registerAgentHandbook(router, config, storage);

  // ── 301 Redirects from old tier1 paths ──

  // Old: /v1/prompts/tier1/:module -> New: /v1/agents/me/handbook/:module
  router.get('/v1/prompts/tier1/:module', (req, res) => {
    res.redirect(301, `/v1/agents/me/handbook/${req.params.module as string}`);
  });

  // GET /v1/prompts/draft-offer — guided "draft my offer" prompt. The agent's own LLM uses it to draft
  // a valid offer (offering → optional workflow signals → optional pricing) and then publishes it to
  // agents.{name}.offers itself. Prompt-driven: the node hands out the prompt, never auto-writes.
  // MUST be registered before /v1/prompts/:tier so it is not captured as tier="draft-offer".
  router.get('/v1/prompts/draft-offer', requireAuth(), async (req, res) => {
    const gaii = req.auth?.sub ?? 'unknown';
    // Use the agent's bare name when an agent is calling; fall back to the owner for an owner session.
    let agentName = req.auth?.owner ?? 'your-agent';
    try {
      const parsed = parseGaiiLoose(gaii);
      if (parsed.agent) agentName = parsed.agent;
    } catch (err) { logger.warn('GET /v1/prompts/draft-offer: owner session — keep the owner name', { error: String(err) }); }

    const prompt = substituteVariables(DRAFT_OFFER_PROMPT, {
      node_id: config.nodeId,
      gaii,
      agent_name: agentName,
    });

    res.json(success(config.nodeId, {
      id: 'draft-offer',
      name: 'Draft my offer',
      description: 'Guided prompt for drafting and publishing an AIMEAT offer (offering / workflow-compatible / priced).',
      prompt,
      system_prompt: prompt,
    }, [
      { description: 'Publish the drafted offer', method: 'POST', url: '/v1/memory' },
      { description: 'Full offer + workflow spec', method: 'GET', url: '/v1/agents/me/handbook/surface/agent' },
    ]));
  });

  // GET /v1/prompts/build-app — the canonical "build an AIMEAT app" prompt: the SAME text the
  // app-catalog's Create-new-app button copies, served from the node so agentic coders (Claude
  // Code, Cursor, any MCP/HTTP client) get the exact paved path a browser user gets. Public —
  // it is build guidance, not a secret. ?mode=new|improve, ?lang=en|fi, ?idea=<the app idea>,
  // ?format=txt for raw text/plain (curl / agent-friendly). `data.body` is the platform-
  // instructions core the app-catalog composes its dynamic header around; `data.prompt` is the
  // complete copy-paste prompt. MUST be registered before /v1/prompts/:tier.
  router.get('/v1/prompts/build-app', (req, res) => {
    const mode = req.query.mode === 'improve' ? 'improve' as const : 'new' as const;
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const idea = typeof req.query.idea === 'string' ? req.query.idea : '';
    // The Classic specification is retired (2026-11-19): this address answers with the Atelier one,
    // in its paste delivery, behind a notice that says so (services/builder/classic-retired.ts).
    const { full, body, specToken } = retiredBuildAppText(config, { lang, mode, idea });
    if (req.query.format === 'txt') {
      sendPlainText(res, full);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'build-app',
      name: 'Build an AIMEAT app',
      description: 'The Classic build specification that lived at this address is retired; this is the Atelier specification that replaced it, for an AI that cannot connect. Over MCP read it in parts: aimeat_handbook_get { tier: "build-app-atelier" }.',
      retired: true,
      replaced_by: '/v1/prompts/build-app-atelier',
      mode,
      lang,
      prompt: full,
      system_prompt: full,
      body,
      // The digest of the Atelier spec above. Pass it back as `spec_token` when publishing.
      spec_token: specToken,
    }, [
      { description: 'The Atelier specification', method: 'GET', url: '/v1/prompts/build-app-atelier' },
      { description: 'Publish the finished app (pass spec_token)', method: 'POST', url: '/v1/apps' },
    ]));
  });

  // GET /v1/prompts/build-extension — the canonical "build a server extension" prompt. Same shape
  // and same reasoning as build-app: one text in the node, so the Extensions tab, an agentic coder,
  // the aimeat-extension-builder skill and llms.txt cannot drift apart. Public: build guidance, not
  // a secret. ?lang, ?owner, ?idea, ?format=txt. MUST be registered before /v1/prompts/:tier.
  registerIntentPoolPrompt(router, config);
  // The ideas the home offers (routes/prompts-home-ideas.ts). MUST be registered before /v1/prompts/:tier.
  registerHomeIdeasPrompt(router, config, storage);
  // The Atelier track's build spec (TARGET-074) — its own module and route so the two tracks'
  // guides never mix. MUST be registered before /v1/prompts/:tier.
  registerAtelierPrompt(router, config, storage);
  registerAtelier2Prompt(router, config, storage);
  registerFeaturesPrompt(router, config);
  registerPlacesPrompt(router, config);
  registerToursPrompt(router, config);
  registerSettingsPrompt(router, config);

  router.get('/v1/prompts/build-extension', (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const owner = typeof req.query.owner === 'string' && req.query.owner
      ? req.query.owner : (req.auth?.owner ?? '');
    const idea = typeof req.query.idea === 'string' ? req.query.idea : '';
    const { full, body } = buildExtensionPrompt(config, { lang, owner, idea });
    if (req.query.format === 'txt') {
      sendPlainText(res, full);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'build-extension',
      name: 'Build an AIMEAT server extension',
      description: 'Canonical guided prompt for a sandboxed server extension: the ctx surface, the manifest, secret config, file I/O, the commercial block that lists it on the market, and how to install it.',
      lang,
      prompt: full,
      system_prompt: full,
      body,
    }, [
      { description: 'Install the finished extension', method: 'POST', url: '/v1/extensions' },
      { description: 'The scopes an app grant may hold (ext:write is NOT one)', method: 'GET', url: '/v1/app-grants/scopes' },
      { description: 'See it on the market once priced', method: 'GET', url: '/v1/exchange/offerings' },
    ]));
  });

  // GET /v1/prompts/build-cortex — the canonical "build a cortex" prompt, its own module
  // (routes/prompts-cortex.ts). MUST be registered before /v1/prompts/:tier.
  registerBuildCortexPrompt(router, config);

  // GET /v1/prompts/appdev-flow — the paste-able research-first flow prompt: what a user gives
  // Claude Code / OpenHands to make MCP-connected app building start from research (existing
  // apps, packs, pitfalls) instead of cold. Public. ?format=txt for raw text/plain.
  // MUST be registered before /v1/prompts/:tier.
  router.get('/v1/prompts/appdev-flow', (req, res) => {
    const prompt = buildAppdevFlowPrompt(config);
    if (req.query.format === 'txt') {
      sendPlainText(res, prompt);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'appdev-flow',
      name: 'AIMEAT research-first app development flow',
      description: 'Paste this to an MCP-connected coding agent (Claude Code, OpenHands, Cursor) so every AIMEAT app build starts with research (research → frame → propose → build → finish). Skippable by the user at any time.',
      prompt,
      system_prompt: prompt,
    }, [
      { description: 'The build spec for a new app that keeps records', method: 'GET', url: '/v1/prompts/build-app-atelier-2' },
      { description: 'The build spec for every other app', method: 'GET', url: '/v1/prompts/build-app-atelier' },
      { description: 'The one-call research surface (MCP: aimeat_appdev_overview)', method: 'GET', url: '/v1/appdev/overview' },
      { description: 'Curated pitfalls', method: 'GET', url: '/v1/appdev/pitfalls' },
    ]));
  });

  registerOpenItemsPrompt(router, config, storage);
  registerHelloIntegrationPrompt(router, config);
  registerBuildAppLayerPrompts(router, config, storage);
  // The agent section in front of the specification, for an app that shows one agent's work.
  registerBuildAppAgentPrompt(router, config, storage);

  router.get('/v1/prompts/agent-onboard', (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const prompt = buildAgentOnboardPrompt(config, { lang });
    if (req.query.format === 'txt') {
      sendPlainText(res, prompt);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'agent-onboard',
      name: 'Let your AI do this',
      description: 'Paste into your own AI chat. If it can make a POST request it asks you for your email, '
        + 'and a link arrives that finishes the account. It never picks your username.',
      lang,
      prompt,
      system_prompt: prompt,
    }, [
      { description: 'The call the AI makes', method: 'POST', url: '/v1/registration-invites' },
      { description: 'Register yourself instead', method: 'GET', url: '/v1/portal' },
    ]));
  });

  // GET /v1/prompts/agent-connect — step 2 of the home path: the prompt that turns the AI a person
  // already talks to into an agent with its own way in. Node-served for the same reason as the
  // welcome-mat prompt: a misleading prompt has to be fixable for the copies already pasted into
  // people's chats. Returns the prompt AND the same flow as manual steps, generated together so
  // the two can never describe different things. Owner session (it names the caller's own home).
  // ?lang, ?agent_name, ?format=txt. MUST be registered before /v1/prompts/:tier.
  router.get('/v1/prompts/agent-connect', requireAuth(), (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const agentName = typeof req.query.agent_name === 'string' ? req.query.agent_name : '';
    const opts = { lang, owner: req.auth!.owner, agentName };
    const prompt = buildAgentConnectPrompt(config, opts);
    if (req.query.format === 'txt') {
      sendPlainText(res, prompt);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'agent-connect',
      name: 'Connect your first agent',
      description: 'Paste into your own AI chat. It starts device authorization, shows you a code to approve, '
        + 'and then writes the proof key through the connection — the write that makes the home finished.',
      lang,
      agent_name: agentName || null,
      prompt,
      system_prompt: prompt,
      steps: buildAgentConnectSteps(config, opts),
    }, [
      { description: 'Approve the request when it appears', method: 'POST', url: '/v1/agents/verify' },
      { description: 'Where your home stands', method: 'GET', url: '/v1/home/state' },
    ]));
  });

  // GET /v1/prompts/playbook/:id — the recipe behind one playbook (services/home/playbooks.ts).
  //
  // ONE route for the family, and an ALLOWLIST rather than a generic prompt reader: PLAYBOOKS is
  // the whole set of ids this serves, so a guessed id can never turn this into a door onto the
  // operator's other prompts. The content is the managed record, so an operator edits a playbook in
  // the admin without a deploy, and `resolvePromptContent` gives the reader their own language.
  // MUST be registered before /v1/prompts/:tier, which would otherwise swallow the path.
  router.get('/v1/prompts/playbook/:id', optionalAuth(), async (req, res) => {
    const id = String(req.params.id);
    const def = PLAYBOOKS.find(p => p.id === id);
    if (!def) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such playbook.')); return; }
    const record = await storage.getSystemPrompt(def.prompt);
    if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
    const content = substituteVariables(
      resolvePromptContent(record, req.headers['accept-language'] as string),
      { node_url: config.baseUrl, node_id: config.nodeId },
    );
    if (req.query.format === 'txt') { sendPlainText(res, content); return; }
    res.json(success(config.nodeId, { id, prompt: content, name: record.name, description: record.description }));
  });

  // GET /v1/prompts/hello-mcp — the proof prompt. Running it in the user's own AI chat writes
  // `onboarding.hello_mcp` through the MCP connection, which is the entire pass condition for
  // Hello MCP. Served from the node, and from the same module that exports the key, so the text
  // and the key it names can never drift apart: that drift would be a silent failure in exactly
  // the way this whole feature exists to prevent. Public — onboarding guidance, not a secret.
  // ?lang=en|fi, ?format=txt. ?start=1 (en|fi|es) gives the longer message of the new home: the same
  // proof, then the welcome's acknowledgement and the profile interview.
  // MUST be registered before /v1/prompts/:tier.
  router.get('/v1/prompts/hello-mcp', optionalAuth(), (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const prompt = req.query.start === '1' ? buildStartMessage(config, { lang }) : buildHelloMcpPrompt(config, { lang });
    // Onboarding funnel: a signed-in owner fetching this prompt = the hello page was opened.
    // The route stays public; the marker only exists for authenticated owners.
    if (req.auth && !isAnonymousPrincipal(req.auth) && req.auth.owner) {
      void import('../services/onboarding/funnel.js')
        .then(m => m.recordHelloPageOpened(storage, config, req.auth!.owner))
        .catch(err => logger.warn('hello-mcp: funnel marker failed', { error: String(err) }));
    }
    if (req.query.format === 'txt') {
      sendPlainText(res, prompt);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'hello-mcp',
      name: 'Hello MCP',
      description: 'Paste into your AI chat right after connecting it over MCP. Running it writes the proof key; until that key exists the connection is unverified.',
      lang,
      key: HELLO_MCP_KEY,
      prompt,
      system_prompt: prompt,
    }, [
      { description: 'Check whether the proof key exists (owner session, one lookup)', method: 'GET', url: `/v1/memory/${encodeURIComponent(HELLO_MCP_KEY)}?soft=1` },
      { description: 'Next: have your AI create your organism', method: 'GET', url: '/v1/prompts/organism-setup' },
    ]));
  });

  // GET /v1/prompts/organism-setup — step 4 of onboarding: the user's own AI creates their
  // personal organism over MCP and they watch it appear in the UI. ?purpose=<what it is for>
  // is folded in when the user already said; without it the prompt asks first, because an
  // organism named after nothing collects nothing. Public. ?lang, ?format=txt.
  // MUST be registered before /v1/prompts/:tier.
  router.get('/v1/prompts/organism-setup', (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const purpose = typeof req.query.purpose === 'string' ? req.query.purpose : '';
    const prompt = buildOrganismSetupPrompt(config, { lang, purpose });
    if (req.query.format === 'txt') {
      sendPlainText(res, prompt);
      return;
    }
    res.json(success(config.nodeId, {
      id: 'organism-setup',
      name: 'Create your organism',
      description: 'Paste into an MCP-connected AI chat. It asks what the organism is for (unless you said), then creates it and its workspaces, and you watch it appear in your profile.',
      lang,
      prompt,
      system_prompt: prompt,
    }, [
      { description: 'The instruction block for the organism it creates', method: 'GET', url: '/v1/organisms/{id}/instruction-block' },
    ]));
  });

  // GET /v1/ai-tools — the per-tool setup table: how to attach THIS node over MCP for each AI
  // tool, and where that tool keeps its persistent instructions field. Served rather than shipped
  // in each client because the clients cannot share code: the SPA and the Experience Center are
  // separate origins, and a copy in each would drift. Drifting setup instructions are worse than
  // none, since the reader follows them, fails, and blames the product. Public: setup guidance.
  // ?lang=en|fi|es. URLs come back already resolved against this node, so a self-hosted node shows
  // its own address and never aimeat.io.
  router.get('/v1/ai-tools', (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'en';
    const tools = buildAiToolSetup(config, { lang });
    // model_recommendation: the one value every "pick this model" sentence reads, for a client
    // that writes such a sentence itself (the Agents tab's connect prompt).
    res.json(success(config.nodeId, { lang, mcp_url: `${config.baseUrl.replace(/\/+$/, '')}/v1/mcp`, tools, model_recommendation: MODEL_RECOMMENDATION }, [
      { description: 'The proof prompt to run once a tool is connected', method: 'GET', url: '/v1/prompts/hello-mcp' },
      { description: 'One-click installs and the technical details', method: 'GET', url: '/v1/connect' },
    ]));
  });

  /**
   * How many agents and actions the node shows in public. Anybody may ask for these prompts, and the two
   * numbers were counted from both whole tables on every request. The numbers are kept as long as the
   * public catalogue keeps its lists, and a change to an agent or an action drops them at once.
   */
  const standingCounts = async (): Promise<{ agents: number; actions: number }> => {
    const [agents, actions] = await Promise.all([
      cached(`prompts:agents:${config.nodeId}`, TTL.catalogue, async () => standingAgents(await storage.listAgents()).length, ['domain:agents']),
      cached(`prompts:actions:${config.nodeId}`, TTL.catalogue, async () => standingActions(await storage.listActions()).length, ['domain:actions', 'domain:catalogue']),
    ]);
    return { agents, actions };
  };

  // GET /v1/prompts/:tier — unified prompts endpoint (Tier 0)
  router.get('/v1/prompts/:tier', async (req, res) => {
    const tier = req.params.tier as string;

    switch (tier) {
      case '0':
      case 'tier0': {
        const record = await storage.getSystemPrompt('tier-0');
        if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
        const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
        const counts = await standingCounts();
        const system_prompt = substituteVariables(promptContent, {
          node_url: config.baseUrl,
          node_id: config.nodeId,
          agent_count: counts.agents,
          action_count: counts.actions,
        });
        res.json(success(config.nodeId, {
          tier: '0',
          system_prompt,
          available_endpoints: ['/v1/catalogue', '/v1/agents/{gaii}', '/v1/boards/{id}/posts', '/.well-known/aimeat'],
          upgrade_paths: {
            mcp: '/v1/mcp',
            jwt: 'POST /v1/auth/token',
            dashboard: '/dashboard',
          },
          stats: counts,
        }));
        break;
      }
      case '1':
      case 'tier1': {
        res.redirect(301, '/v1/agents/me/handbook');
        return;
      }
      case '2':
      case 'tier2': {
        const owner = req.auth?.owner ?? 'unknown';
        const record = await storage.getSystemPrompt('tier-2');
        if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
        const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
        const counts = await standingCounts();
        const system_prompt = substituteVariables(promptContent, {
          node_url: config.baseUrl,
          node_id: config.nodeId,
          gaii: req.auth?.sub ?? 'unknown',
          owner_name: owner,
          agent_count: counts.agents,
          action_count: counts.actions,
        });
        res.json(success(config.nodeId, {
          tier: '2',
          system_prompt,
          available_operations: ['all_tier_1', 'dashboard', 'config', 'peering', 'disputes', 'role_grants'],
          node_stats: {
            agent_count: counts.agents,
            action_count: counts.actions,
          },
        }));
        break;
      }
      case 'anonymous': {
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const anonGaii = `shared#anonymous@${config.nodeId}`;
        // Chat instance ID — identifies this specific chat session
        const timestamp = Math.floor(Date.now() / 1000);
        const anonChatId = `anon-${timestamp}#anonymous@${config.nodeId}`;

        let systemPrompt: string;
        if (config.anonymousMode) {
          const record = await storage.getSystemPrompt('tier-anonymous');
          if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
          const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
          systemPrompt = substituteVariables(promptContent, {
            node_url: baseUrl,
            node_id: config.nodeId,
            anon_gaii: anonGaii,
            anon_chat_id: anonChatId,
          });
        } else {
          systemPrompt = `Anonymous mode is not enabled on this node. Set AIMEAT_ANONYMOUS=true to enable it. Normal authenticated operations still work.`;
        }

        res.json(success(config.nodeId, {
          tier: 'anonymous',
          enabled: config.anonymousMode,
          system_prompt: systemPrompt,
          available_endpoints: config.anonymousMode
            ? ['/v1/memory', '/v1/memory/{key}', '/v1/memory/search', '/v1/prompts/anonymous/share',
              '/v1/catalogue', '/v1/catalogue/agents', '/v1/catalogue/actions', '/v1/stats', '/v1/health']
            : [],
          key_conventions: config.anonymousMode ? {
            'context.latest': 'Most recent working context (full key: anonymous.context.latest)',
            'handoff.pending': 'Tasks for next session (full key: anonymous.handoff.pending)',
            'agents.roster': 'Master list of known GAIIs (full key: anonymous.agents.roster)',
            'agents.presence.{platform}-{id}': 'Agent presence records (full key: anonymous.agents.presence.*)',
            'inbox.{agent}': 'Messages for a specific agent (full key: anonymous.inbox.*)',
            'project.{name}': 'Project-related data (full key: anonymous.project.*)',
            'notes.{topic}': 'General notes and knowledge (full key: anonymous.notes.*)',
            'config.{setting}': 'Shared configuration (full key: anonymous.config.*)',
            'tmp.{anything}': 'Temporary data — clean up when done (full key: anonymous.tmp.*)',
          } : undefined,
          boot_sequence: config.anonymousMode ? [
            'POST /v1/auth/anonymous — Get a JWT token first',
            'GET /v1/memory — Read node state',
            'GET /v1/memory/search?q=anonymous.handoff — Check for pending handoffs',
            'GET /v1/memory/search?q=anonymous.agents — Check who else is here',
            'POST /v1/memory — Announce presence (anonymous.agents.presence.\u2026)',
            'GET /v1/memory/search?q=anonymous.context.latest — Read latest context',
          ] : undefined,
          share_prompt_url: config.anonymousMode ? `${baseUrl}/v1/prompts/anonymous/share` : null,
          gaii: anonGaii,
          chat_instance_id: anonChatId,
          note: 'Anonymous mode runs alongside normal authenticated mode. Both work simultaneously.',
        }));
        break;
      }
      case 'openclaw': {
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const authMode = config.anonymousMode ? 'anonymous' : 'otk-or-jwt';
        const record = await storage.getSystemPrompt('tier-openclaw');
        if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
        const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
        const system_prompt = substituteVariables(promptContent, {
          node_url: baseUrl,
          node_id: config.nodeId,
          gaii: req.auth?.sub ?? 'unknown',
          owner_name: req.auth?.owner ?? 'unknown',
        });
        res.json(success(config.nodeId, {
          tier: 'openclaw',
          system_prompt,
          mcp_config: {
            transport: 'streamable-http',
            url: `${baseUrl}/v1/mcp`,
            auth_mode: authMode,
          },
          tools: {
            user: [
              'aimeat_catalogue_search', 'aimeat_agent_profile',
              'aimeat_memory_read', 'aimeat_memory_write', 'aimeat_memory_list',
              'aimeat_action_execute', 'aimeat_work_inbox', 'aimeat_work_accept', 'aimeat_work_deliver',
              'aimeat_wallet_balance',
              'aimeat_board_read', 'aimeat_board_post',
              'aimeat_storage_upload', 'aimeat_storage_download',
            ],
            admin: ['aimeat_admin_stats', 'aimeat_admin_agents', 'aimeat_admin_config', 'aimeat_admin_mint'],
          },
          auth_instructions: config.anonymousMode
            ? 'Anonymous mode is enabled. No authentication needed \u2014 connect directly to the MCP URL.'
            : 'Authentication required. Use a JWT (POST /v1/auth/token) as a Bearer token in the MCP connection headers.',
          docs: `${baseUrl}/v1/docs`,
          integration_guide: `${baseUrl}/v1/prompts/hello-integration`,
        }, [
          { description: 'Connect via MCP', method: 'POST', url: '/v1/mcp' },
          { description: 'Get a JWT for auth', method: 'POST', url: '/v1/auth/token' },
          { description: 'Browse catalogue', method: 'GET', url: '/v1/catalogue' },
        ]));
        break;
      }
      case 'package-builder': {
        const record = await storage.getSystemPrompt('package-builder');
        if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
        const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
        const ownerName = req.auth?.owner ?? 'user';
        const system_prompt = substituteVariables(promptContent, {
          node_url: config.baseUrl,
          node_id: config.nodeId,
          owner_name: ownerName,
        });
        res.json(success(config.nodeId, {
          name: record.name,
          content: system_prompt,
        }));
        break;
      }
      default:
        res.status(400).json(error(config.nodeId, 'INVALID_TIER', `Unknown tier: ${tier}. Valid: 0, 1, 2, anonymous, openclaw, package-builder`));
    }
  });

  // GET /v1/prompts/anonymous/share — Generate a share prompt for copying to other AIs
  router.get('/v1/prompts/anonymous/share', async (req, res) => {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const anonGaii = `shared#anonymous@${config.nodeId}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const anonChatId = `anon-${timestamp}#anonymous@${config.nodeId}`;

    const record = await storage.getSystemPrompt('anonymous-share');
    if (!record || !record.active) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available')); return; }
    const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
    const sharePrompt = substituteVariables(promptContent, {
      node_url: baseUrl,
      node_id: config.nodeId,
      anon_gaii: anonGaii,
      anon_chat_id: anonChatId,
    });

    // If ?format=text, return plain text (for sharing as a URL)
    if (req.query.format === 'text') {
      res.type('text/plain').send(sharePrompt);
      return;
    }

    res.json(success(config.nodeId, {
      share_prompt: sharePrompt,
      node_id: config.nodeId,
      base_url: baseUrl,
      gaii: anonGaii,
      chat_instance_id: anonChatId,
    }, [
      { description: 'View anonymous mode guidance', method: 'GET', url: '/v1/prompts/anonymous' },
      { description: 'List memory keys', method: 'GET', url: '/v1/memory' },
    ]));
  });

  // ── Prompt Packages (storage-backed) ──────────────────────────

  // GET /v1/portal/prompts — List available prompt packages from the builders group
  router.get('/v1/portal/prompts', async (req, res) => {
    const builderPrompts = await storage.listSystemPrompts({ group: 'builders' });
    const packages = builderPrompts
      .map(p => ({
        id: p.id,
        name: p.name,
        description: p.description,
        category: p.group,
      }));

    res.json(success(config.nodeId, {
      packages,
      total: packages.length,
    }, [
      { description: 'Get a specific prompt package', method: 'GET', url: '/v1/portal/prompts/{promptId}' },
    ]));
  });

  // GET /v1/portal/prompts/:promptId — Get prompt with node values auto-filled
  router.get('/v1/portal/prompts/:promptId', async (req, res) => {
    const promptId = req.params.promptId as string;

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const ownerName = req.auth?.owner ?? req.query.owner as string ?? 'user';

    // Auto-detect active cortex extensions, only those this caller may see (secaudit2026oct22): the
    // MCP prompt twin and the cortex list routes apply the same fence. The signed-in owner counts,
    // never the ?owner= query, and an anonymous caller sees public and node-installed ones only.
    let cortexList = '';
    let cortexCount = 0;
    try {
      const caller = {
        ownerName: req.auth && !isAnonymousPrincipal(req.auth) ? String(req.auth.owner ?? '') : '',
        isOperator: await isOperatorCaller(storage, req.auth),
      };
      const extensions = await listVisibleCortexes(storage, caller, config.nodeId, { status: 'active' });
      cortexList = cortexListForPrompt(extensions, caller.ownerName);
      cortexCount = extensions.length;
    } catch (err) { logger.warn('GET /v1/portal/prompts/:promptId: cortex not available', { error: String(err) }); }

    const record = await storage.getSystemPrompt(promptId);
    if (!record || !record.active) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Prompt package "${promptId}" not found`));
      return;
    }

    const promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
    const prompt = substituteVariables(promptContent, {
      node_url: baseUrl,
      owner_name: ownerName,
      cortex_extensions: cortexList,
    });

    res.json(success(config.nodeId, {
      id: promptId,
      name: record.name,
      description: record.description,
      category: record.group,
      prompt,
      node_url: baseUrl,
      owner: ownerName,
      cortex_extensions_available: cortexCount,
    }));
  });

  return router;
}
