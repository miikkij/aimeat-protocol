/**
 * @file src/server-bootstrap/flagged-mount.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A router behind a feature flag answers 503 FEATURE_DISABLED, with the setting's
 *   name, while the operator has the feature switched off. Before this, routes-loader.ts mounted
 *   such a router inside `if (config.xEnabled)`, so with the flag off there was no router and the
 *   caller got 404 NOT_FOUND from the fallthrough: a status page could not tell "switched off" from
 *   "no such route", and every refusal the router itself documented was dead code
 *   (first found on the realtime router, realtime-mount.ts). pnpm check:single-entry rule flag-mount
 *   refuses a new bare `if (config.xEnabled)` in the routes loaders.
 *
 *   OFF AT ONCE, ON AFTER A RESTART. The switch is read on every request, so turning a feature off
 *   closes its routes from the next request. The router of a feature that is off when the node starts
 *   is not built, because some factories start work of their own when built, so turning it on takes
 *   effect at the next start; the setting says so (services/config/internal/field-def.ts 'restart-to-enable').
 *
 *   WHY A STUB AND NOT A REFUSAL IN FRONT. The 503 is on the router's own path prefixes and is
 *   registered by finish() AFTER every other router, so a route another router serves under the same
 *   prefix still answers as before, and only what would have been a 404 under that prefix becomes
 *   the 503.
 *
 *   `alsoWhenOff` names the requests that go on while the feature is off (an extension the node
 *   ships, a library that is already installed). A feature that has it is built at every start.
 * @structure flaggedMounts(app, config) → { mount(feature, build), mountSwitch(name, paths, build,
 *   alsoWhenOff?), finish() } · FlaggedFeature · featureDisabledHandler(config, feature) ·
 *   shippedExtensionRequest(req) · installedLibraryRequest(req)
 * @usage
 *   const flagged = flaggedMounts(app, config);
 *   flagged.mountSwitch('portfolio', ['/v1/portfolio'], () => portfolioRouter(config, storage));
 *   … every other router …
 *   flagged.finish();
 * @version-history
 *   v1.1.0 — 2026-12-26 — The switch is read on every request, so turning a feature off takes effect at
 *     once; mountSwitch() takes the feature from services/feature-switch/switch.ts, and alsoWhenOff keeps
 *     the node's own extensions and the installed libraries answering (security review portion U8).
 *   v1.0.0 — 2026-11-21 — Initial; retires docs/pitfalls.md §79. The eight flagged router mounts of
 *     routes-loader.ts move here.
 */
import { Router, type Express, type Request, type RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import { error } from '../middleware/envelope.js';
import { isShippedName } from '../services/extension/shipped.js';
import { FEATURE_SWITCHES, featureDisabledText, featureOff, type SwitchedFeature } from '../services/feature-switch/switch.js';
import { logger } from '../utils/logger.js';

export interface FlaggedFeature {
  /** Whether the feature is on for this node, asked on every request. */
  on: () => boolean;
  /** The environment setting that switches it, named in the refusal: `AIMEAT_CORTEX_ENABLED`. */
  setting: () => string;
  /** What the feature is, in words, for the refusal's sentence: `cortex extensions`. */
  feature: string;
  /** The path prefixes the router serves, answered with 503 while the feature is off. */
  paths: string[];
  /** The requests the router still answers while the feature is off. */
  alsoWhenOff?: (req: Request) => boolean;
}

/** The answer for every request under a switched-off feature's paths. */
export function featureDisabledHandler(config: Pick<AimeatConfig, 'nodeId'>, f: Pick<FlaggedFeature, 'setting' | 'feature'>): RequestHandler {
  return (_req, res) => {
    const setting = f.setting();
    res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED',
      featureDisabledText({ setting, feature: f.feature }), 503, { setting, feature: f.feature }));
  };
}

/** The segments of a request's path as sent. The names asked for here need no encoding. */
const segments = (req: Request): string[] => req.path.split('/').filter(Boolean);

/**
 * A request to an extension the node ships, by name with or without a pinned version. The service that
 * runs it asks who holds the record too (services/extension/shipped.ts extensionOff).
 */
export function shippedExtensionRequest(req: Request): boolean {
  const [, base, name] = segments(req);
  return (base === 'ext' || base === 'extensions') && isShippedName((name ?? '').split(/@|%40/)[0]!);
}

/** A read of what an installed cortex serves to the apps that load it: its library files, prompts and ontology. */
export function installedLibraryRequest(req: Request): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const s = segments(req);
  return s.at(-2) === 'libs' || ((s[3] === 'prompts' || s[3] === 'ontology') && s.length <= 5);
}

export interface FlaggedMounts {
  /** Mount the router when the feature is on now, or answers some requests while off. */
  mount(f: FlaggedFeature, build: () => RequestHandler | RequestHandler[]): void;
  /** The same for a feature of the switch table (services/feature-switch/switch.ts). */
  mountSwitch(name: SwitchedFeature, paths: string[], build: () => RequestHandler | RequestHandler[], alsoWhenOff?: FlaggedFeature['alsoWhenOff']): void;
  /** Register the 503 answer of every feature. Called once, after every other router. */
  finish(): void;
}

export function flaggedMounts(app: Express, config: Partial<AimeatConfig> & Pick<AimeatConfig, 'nodeId'>): FlaggedMounts {
  const features: Array<{ f: FlaggedFeature; built: boolean }> = [];
  let finished = false;
  const mount: FlaggedMounts['mount'] = (f, build) => {
    const built = f.on() || !!f.alsoWhenOff;
    features.push({ f, built });
    if (!built) return;
    const handlers = build();
    const router = Router();
    router.use(...(Array.isArray(handlers) ? handlers : [handlers]));
    app.use((req, res, next) => { if (f.on() || f.alsoWhenOff?.(req)) router(req, res, next); else next(); });
  };
  return {
    mount,
    mountSwitch(name, paths, build, alsoWhenOff) {
      const { setting, feature } = FEATURE_SWITCHES[name];
      mount({ on: () => featureOff(config, name) === null, setting: () => setting, feature, paths, ...(alsoWhenOff ? { alsoWhenOff } : {}) }, build);
    },
    finish() {
      if (finished) return;
      finished = true;
      for (const { f, built } of features) {
        const refuse = featureDisabledHandler(config, f);
        // While the feature is on, an address its router does not serve stays a 404.
        app.use(f.paths, (req, res, next) => { if (built && f.on()) next(); else refuse(req, res, next); });
        if (!f.on()) logger.info(`Feature off: ${f.feature} (${f.setting()}); its routes answer 503 FEATURE_DISABLED`);
      }
    },
  };
}
