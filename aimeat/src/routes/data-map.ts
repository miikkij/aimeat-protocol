/**
 * @file src/routes/data-map.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a program's data map is read and written, addressed the way a person names the
 *   program rather than the way the store names the record.
 *
 *   The document lives at `apps.{appId}.datamap` under the app owner's GHII, which means reading it
 *   directly needs the node id on the front of the namespace — something a browser, a catalogue or
 *   another node has no business assembling. These routes take owner and filename, the same pair the
 *   app's own address uses, and resolve the rest.
 *
 *   THE ROWS ARE PUBLIC AND THE FINDING IS NOT. Where an app puts data is the promise it makes to
 *   whoever installs it, and an agent weighing an app needs that before it touches anything; the
 *   publish check's `gap` is the owner's own unfinished business. Same split `publicPosture()` makes,
 *   enforced here on the way out.
 * @structure dataMapRouter(config, storage)
 * @usage mounted in server-bootstrap/routes-loader.ts
 * @version-history
 *   2026-12-26 — GET carries person_answer, the four answers a person reads about the app's data, in the
 *     language of `lang` or of the request; GET /v1/datamap/connected gives them for every app the person
 *     has given a permission to (services/app/person-answer-read.ts).
 *   2026-12-26 — GET carries content_risk and content_risk_warning for a reader who is not the app's owner,
 *     and PUT answers space_kept when the app space did not change (security review portion 72).
 *   2026-12-24 — `:filename` may be `eco:<app>`, an outside app of the account; that app states its own map on
 *     ai:use or memory:write.
 *   2026-12-22 — GET carries data_products, the data products made from the app, and reads_not_public.
 *   2026-11-28 — `member` asks c.anonymous, the caller field that covers the minted anonymous token (secaudit2026nov26).
 *   2026-11-28 — GET carries privacy_notice_recommended: whether the app's reach and its map call for a privacy notice.
 *   2026-11-21 — GET carries regulated_ai: per regulated domain, the mode an outside AI model gets of the app's data and whether it is in force.
 *   2026-11-13 — The PUT answers `balancing_test` when the app needs a balancing test and has no approved one.
 *   2026-10-29 — ai_act.asked: the questions the maker's answers so far make the node ask.
 *   2026-10-28 — GET carries ai_act for an app that uses AI: the EU AI Act questions its maker answers in the map's `aiAct`.
 *   2026-10-24 — GET carries records_of_processing and privacy_notice (plan doc-mvlftkh9zmc9, C1.7).
 *   2026-10-21 — The caller asks isAnonymousPrincipal, so the minted anonymous token is nobody here too (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-16 — GET answers the map of an app that is not public only to whoever may see that app (services/compliance/data-map-access.ts), and the caller comes from callerOf (middleware/caller.ts) with whether it is a member of this node and its session for the operator question (QA audit list review).
 *   v2.1.0 — 2026-10-11 — PUT and DELETE …/agents/:agent: tie an app to one of the owner's agents,
 *     or take the tie away, by one row of the map.
 *   v2.0.0 — 2026-08-25 — spec/2. The coverage route and the family-naming route went with the Data
 *     Wallet list they served: it inventoried the owner's whole keyspace, which answers nothing for
 *     somebody about to work on one app, and the store is readable directly for anything else.
 *   v1.0.0 — 2026-08-25 — Initial. Until this existed the map was written, stamped and summarised on
 *     every surface, and there was no address at which to read one.
 */
import { Router, type Request, type RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope, requireAnyScope, requireRoleOrScope, optionalAuth } from '../auth/middleware.js';
import { buildGEAI, isForeignPrincipal, localAccountName } from '../utils/gaii.js';
import { localeFromCookie, resolveLocale, type Locale } from '../i18n.js';
import { recipientLocale } from '../services/notifications/recipient-words.js';
import { outsideAppOf } from '../services/data-map/outside-app-map.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { callerOf as requestCaller } from '../middleware/caller.js';
import { stateProgramMap, regulatedAiOut, dataLinksOut, type DataMapCaller } from '../services/compliance/data-map-access.js';
import { mapRiskOut, readProgramMapForReader } from '../services/compliance/map-risk.js';
import { tieAgent, untieAgent } from '../services/compliance/data-map-agent-tie.js';
import type { DataMap } from '../services/data-map-record/data-map-types.js';
import { answerOfRead, answersOfConnectedApps } from '../services/app/person-answer-read.js';

export function dataMapRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** Who is asking, in the terms the shared service takes, from the request's one caller object. */
  const callerOf = (req: Request): DataMapCaller => {
    const c = requestCaller(req, config.nodeId, storage);
    return {
      principal: c.principal,
      ownerName: c.owner,
      roles: [...c.roles],
      scopes: [...c.scopes],
      member: !c.anonymous && !c.visitor,
      readsDataProducts: c.has('storage:read'),
      auth: c.auth,
    };
  };

  /**
   * The language of a person's answer: `?lang`, the language cookie, then the browser's. A caller that
   * names none of them is a program (the connector's aimeat_datamap_get, whose fetch sends `*`), and gets
   * the language of the account it acts for, as the MCP tool does.
   */
  const langOf = async (req: Request): Promise<Locale> => {
    const accepts = req.headers['accept-language'];
    const named = typeof req.query.lang === 'string' ? req.query.lang : undefined;
    if (named || localeFromCookie(req.headers.cookie) || (accepts && accepts.trim() !== '*')
      || !req.auth || isAnonymousPrincipal(req.auth)) return resolveLocale(named, req.headers.cookie, accepts);
    return recipientLocale(storage, requestCaller(req, config.nodeId, storage).ownerGhii);
  };

  // GET /v1/datamap/connected — the four answers for every app the account has given a permission to.
  // The same callers as GET /v1/app-grants: the owner, or a principal holding consent:manage, and always
  // the account of the session itself.
  router.get('/v1/datamap/connected', requireAuth(), requireRoleOrScope('owner', 'consent:manage'), async (req, res) => {
    if (isForeignPrincipal(req.auth)) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'This action requires a local session'));
      return;
    }
    const caller = requestCaller(req, config.nodeId, storage);
    res.json(success(config.nodeId, await answersOfConnectedApps(
      storage, config, { owner: localAccountName(caller.owner), auth: caller.auth }, caller, await langOf(req))));
  });

  /**
   * Who may state a map: `memory:write`, and for an outside app stating its OWN map the `ai:use` it sends
   * data on is enough (requireAnyScope on the route), so an app connected before the map was asked for
   * needs no new approval.
   */
  const writeScopeUnlessOwnMap: RequestHandler = (req, res, next) => {
    const app = outsideAppOf(req.params.filename as string);
    if (app && callerOf(req).principal === buildGEAI(app, req.params.owner as string, config.nodeId)) return next();
    return requireScope('memory:write')(req, res, next);
  };

  // GET /v1/datamap/apps/:owner/:filename — the full map. Public for a public app; the map of an
  // app that is not public goes only to whoever may see that app, and everyone else gets a 404. The
  // finding is stripped for everyone but the owner. Every decision lives in the shared service.
  router.get('/v1/datamap/apps/:owner/:filename', optionalAuth(), async (req, res) => {
    const ref = `${req.params.owner}/${req.params.filename}`;
    // The anonymous credential of AIMEAT_ANONYMOUS_MODE is nobody, as no token is.
    const signedIn = !!req.auth && !isAnonymousPrincipal(req.auth);
    const out = await readProgramMapForReader(storage, config, signedIn ? callerOf(req) : null,
      signedIn ? requestCaller(req, config.nodeId, storage) : null, ref, new Date().toISOString());
    if ('refusal' in out) {
      res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
      return;
    }
    const person = answerOfRead(out, await langOf(req));
    res.json(success(config.nodeId, {
      ...mapRiskOut(out),
      app: out.app, data_map: out.dataMap, stamp: out.stamp, ...dataLinksOut(out),
      ...(person ? { person_answer: person } : {}),
      ...(out.findings ? { findings: out.findings } : {}),
      records_of_processing: out.records, privacy_notice: out.privacyNotice,
      privacy_notice_recommended: out.privacyNoticeRecommended === true,
      ...(out.aiAct ? { ai_act: { questions: out.aiAct.questions, built_in: out.aiAct.builtIn, asked: out.aiAct.asked, unanswered: out.aiAct.unanswered } } : {}),
      ...(out.regulatedAi ? { regulated_ai: regulatedAiOut(out.regulatedAi) } : {}),
    }));
  });

  // PUT /v1/datamap/apps/:owner/:filename — the owner states what the node could only guess.
  router.put('/v1/datamap/apps/:owner/:filename',
    requireAuth(), writeScopeUnlessOwnMap, requireAnyScope('memory:write', 'ai:use'), async (req, res) => {
      const ref = `${req.params.owner}/${req.params.filename}`;
      const out = await stateProgramMap(storage, config, callerOf(req), ref,
        (req.body ?? {}) as Partial<DataMap>, new Date().toISOString());
      if ('refusal' in out) {
        res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
        return;
      }
      // What is still unfinished, in the words of whoever has to finish it. It never refuses.
      res.json(success(config.nodeId, {
        app: out.app, data_map: out.dataMap, stamp: out.stamp, findings: out.findings,
        ...(out.balancingTest ? { balancing_test: out.balancingTest } : {}),
        ...(out.spaceKept ? { space_kept: out.spaceKept } : {}),
      }));
    });

  // PUT /v1/datamap/apps/:owner/:filename/agents/:agent — state that this app shows that agent's
  // work, by one row of its map (services/compliance/data-map-agent-tie.ts). Body: { made_for?, holds? }.
  // The agent's page and the app's page both list the tie from the map.
  router.put('/v1/datamap/apps/:owner/:filename/agents/:agent',
    requireAuth(), requireScope('memory:write'), async (req, res) => {
      const ref = `${req.params.owner}/${req.params.filename}`;
      const out = await tieAgent(storage, config, callerOf(req), ref, req.params.agent as string, {
        madeFor: req.body?.made_for === true,
        holds: typeof req.body?.holds === 'string' ? req.body.holds : undefined,
      }, new Date().toISOString());
      if ('refusal' in out) {
        res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
        return;
      }
      res.json(success(config.nodeId, { app: out.app, data_map: out.dataMap, stamp: out.stamp, findings: out.findings }));
    });

  // DELETE /v1/datamap/apps/:owner/:filename/agents/:agent — take the tie away. The agent, its work
  // and the app stay as they are.
  router.delete('/v1/datamap/apps/:owner/:filename/agents/:agent',
    requireAuth(), requireScope('memory:write'), async (req, res) => {
      const ref = `${req.params.owner}/${req.params.filename}`;
      const out = await untieAgent(storage, config, callerOf(req), ref, req.params.agent as string,
        new Date().toISOString());
      if ('refusal' in out) {
        res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
        return;
      }
      res.json(success(config.nodeId, { app: out.app, data_map: out.dataMap, stamp: out.stamp, findings: out.findings }));
    });

  return router;
}
