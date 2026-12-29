/**
 * @file src/routes/node/releases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version check every installed AIMEAT makes when it starts and once a day, asked from
 *   aimeat.io by default (services/node/update-check.ts):
 *
 *     GET  /v1/releases/latest   the newest published version this node knows and the version it runs.
 *                                `?include=changelog` adds the published version's change log.
 *     POST /v1/releases/check    the same, for a node that says how it is set up; the answer has a
 *                                recommendation, and the node's first report of a day is counted.
 *     GET  /v1/admin/installations   those counts, for this node's operator.
 *
 *   The first two need no sign-in: both versions are public already (npm, GET /v1/build). A report is
 *   counted and not kept, and neither is the address it came from (services/node/install-tally.ts).
 * @structure releasesRouter(config, storage)
 * @usage app.use(releasesRouter(config, storage));
 * @version-history
 *   v1.0.1 — 2026-12-29 — GET /v1/admin/installations reads `from` and `to` as text only, and answers 400
 *     with the parameter's name when one is given twice (CodeQL alerts 1989 and 1990).
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29; node 5.0.0).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { error, success } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { singleQuery } from '../../middleware/single-query.js';
import { validateBody } from '../../models/schemas.js';
import { installTally } from '../../services/node/install-tally.js';
import { latestReleaseView } from '../../services/node/update-check.js';
import { SEMVER_RE } from '../../services/node/published-release.js';
import { answerReport } from '../../services/node/update-view.js';
import { statsPeriodRefusal } from '../../utils/stats-period.js';

/** Reports from one address in an hour: an office with many nodes behind one address fits, a flood does not. */
const REPORTS_PER_HOUR = 60;

/**
 * A report must name its version. Its other fields are read one by one from fixed lists by parseReport
 * (services/node/install-report.ts), where a value of a newer AIMEAT counts as `other` and refuses nothing.
 */
const ReportSchema = z.looseObject({ version: z.string().max(80).regex(SEMVER_RE) });

export function releasesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const noVersion = (res: Response): void => {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', '`version` must be the version this node runs, such as 5.0.0.'));
    };

    router.get('/v1/releases/latest', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json(success(config.nodeId, await latestReleaseView(config, { changelog: req.query.include === 'changelog' })));
    });

    router.post('/v1/releases/check', rateLimit({ windowMs: 60 * 60_000, max: REPORTS_PER_HOUR, keyBy: 'ip' }), validateBody(ReportSchema, config.nodeId, noVersion), async (req, res) => {
        const answer = await answerReport(storage, config, (req as Request & { validated: unknown }).validated);
        if (!answer) { noVersion(res); return; }
        res.set('Cache-Control', 'no-store');
        res.json(success(config.nodeId, answer));
    });

    router.get('/v1/admin/installations', requireAuth(), requireOperator(storage), singleQuery(config.nodeId, 'from', 'to'), async (req, res) => {
        const from = typeof req.query.from === 'string' ? req.query.from : undefined;
        const to = typeof req.query.to === 'string' ? req.query.to : undefined;
        const no = statsPeriodRefusal(from, to, 'the last thirty days.');
        if (no) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', no)); return; }
        res.json(success(config.nodeId, await installTally(storage, config, from, to)));
    });

    return router;
}
