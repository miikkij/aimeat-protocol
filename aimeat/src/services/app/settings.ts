/**
 * @file src/services/app/settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's own settings, written by its owner: display name, description, per-locale
 *   descriptions, access code, parked, forkable and copy-protection. One implementation for
 *   PATCH /v1/apps/:filename (routes/apps/fork-manage.ts) and the MCP tool, so the validation, the
 *   write order, the audit entries and the notes cannot drift between the two callers.
 *
 *   The route keeps its own pre-check (patchRefusal), which asks every refusal the whole body can
 *   produce before the first write; it reaches these fields through parseOwnerSettingsInput, so each
 *   rule has one implementation and the pre-check is a second call of it, not a second copy.
 * @structure
 *   - SETTINGS_PRESENTATION_FIELDS / SETTINGS_OFFERING_FIELDS — the fields, in the route's order
 *   - parseOwnerSettingsInput(body)                — validation only, first refusal wins
 *   - applyOwnerSettingsUpdate(storage, config, target, body) — validate, write, audit, notes
 *   - appSettingsState(app, filename)             — the settings part of the answer (pure)
 *   - ownerAppSettings(storage, config, target)   — the same, read from storage
 *   - appDownloadUrl(ownerName, filename)         — the app's owner-scoped path
 * @usage
 *   const out = await applyOwnerSettingsUpdate(storage, config, target, { parked: true });
 *   if ('refusal' in out) return `${out.refusal.code}: ${out.refusal.message}`;
 * @version-history
 *   2026-12-28 — The answer to `open_to: owner` says how many paid memberships wait (Jouni, 2026-12-28;
 *     security review portion 87).
 *   2026-12-27 — A change that makes the app public opens the tool list that waits since its removal (./removed-app-tools.ts).
 *   2026-12-27 — A setting that closes the app makes its page layout's record private too (security review U4, decision 8).
 *   2026-12-26 — A code, and an access that opens the app for some, take the capability rows of the tools
 *     that are not for sale away at once, not at the next scan.
 *   v1.4.1 — 2026-12-26 — closeMapWithApp takes no config any more; no change in behaviour.
 *   v1.4.0 — 2026-12-26 — `open_to` takes `owner`: only the app's owner opens it. Setting it, and taking it
 *     back, brings the app's listings, capability rows and sale records in line at once
 *     (./owner-only-records.ts).
 *   v1.1.3 — 2026-12-25 — The answer to `listing: unlisted` says that anyone who knows the address still
 *     opens the app, and what limits that (consumer accounts phase 1, row 12).
 *   v1.1.2 — 2026-12-24 — Closing an app that anyone could open makes its public data map private.
 *   v1.1.1 — 2026-12-16 — ownerAppSettings, the MCP answer, leaves out `parked`; `listing` says it.
 *   v1.1.0 — 2026-10-18 — A renamed or re-described app meets the detection rules written for apps
 *     (classifyContainerAfterWrite; plan doc-mvdipuyqraas, L1.6).
 *   v1.0.0 — 2026-09-27 — Extracted from routes/apps/fork-manage.ts (PATCH /v1/apps/:filename), so
 *     the MCP tool aimeat_app_manage (action "settings") calls the same code as the route.
 *   v1.1.0 — 2026-10-12 — `listing` (listed, community, unlisted) sets where the app is listed;
 *     the older `parked` boolean maps onto it, and the answer carries `listing`.
 *   v1.2.0 — 2026-10-17 — `access` (anyone, signed-in, organism:<id>) sets who may open the app; an
 *     organism the owner is not a member of is refused. The answer carries `access` (plan
 *     doc-mvcn6c7e4e5q V2.1).
 *   v1.3.0 — 2026-10-18 — A change that makes the app really public (listed, open to anyone, no access
 *     code) announces it on the public feed and the board, once (services/app-announce.ts); an app
 *     that was not public at its publish was not announced then (Jouni's ruling, plan doc-mvcn6c7e4e5q).
 *   2026-10-31 — `screenshot_public` (boolean): the owner shows the screenshot of an app that opens
 *     for fewer people to everyone; the answer carries it (secaudit2026oct31w2 round 10, W2-12).
 *   2026-11-22 — `tour_invite` (boolean, a presentation field): false switches off the one-time
 *     invitation to the app's guided tour, true lets it show again; the answer carries `tour_invite`
 *     and `has_tour` (wish-opastettu-kierros-sovelluksiin-monikielinen-tutorial-ja-oma-).
 *   2026-11-06 — `about` (markdown, at most 8000 characters, empty removes it) and `about_lang` (the
 *     language it is written in): the owner's longer text about the app, shown on the app page under
 *     the description; the answer carries both (TARGET-093).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppProtection, AppRecord, AppListing, AppAbout } from '../../storage/interface.js';
import { appListingOf } from '../../storage/interface.js';
import { sanitizeProtection, invalidateProtectionCache } from '../../utils/app-protect.js';
import { recordAppAudit, type AppAuditAction } from '../app-audit/audit.js';
import { emitChange } from '../event-bus.js';
import { parseAppAccessInput, appIsOwnerOnly } from '../app-access/access.js';
import { appAccessOf, type AppAccess } from '../app-record/access-facts.js';
import { listMembers } from '../app-members/members.js';
import { RENEWAL_WAIT_DAYS } from '../../commerce/renewal-charge.js';
import { settleOwnerOnlyRecords } from './owner-only-records.js';
import { appIsPublic } from './publish-gate.js';
import { openWaitingTools } from './removed-app-tools.js';
import { removeAppToolCapabilities } from './internal/tool-capabilities.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { parseAudience } from '../audience.js';
import { announceAppBecamePublic } from './announce.js';
import { closeLayoutWithApp } from '../app-ui/closed-record.js';
import { closeMapWithApp } from '../data-map/data-map-store.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { classifyContainerAfterWrite } from '../classification/classify-on-write.js';
import { appTarget } from '../classification/containers.js';

/** How an app presents itself: a rung that stops at `presentation` may write these. */
export const SETTINGS_PRESENTATION_FIELDS = ['name', 'description', 'descriptions', 'about', 'about_lang', 'tour_invite'] as const;

/** The longest text about an app, in characters: room for the 150 to 400 words it is meant for, and more. */
export const APP_ABOUT_MAX_CHARS = 8000;

/** A BCP 47 language tag as the about text's language: `fi`, `en`, `pt-BR`. */
const LANG_TAG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;

/** How an app is offered: needs the `operate` rung on a delegated app. */
export const SETTINGS_OFFERING_FIELDS = ['access_code', 'open_to', 'screenshot_public', 'listing', 'parked', 'forkable', 'protection'] as const;

/** The three `listing` values, in the order the catalogue offers them. */
export const APP_LISTINGS: readonly AppListing[] = ['listed', 'community', 'unlisted'];

/** Every field this service writes, in the order it writes them. */
export const SETTINGS_FIELDS = [...SETTINGS_PRESENTATION_FIELDS, ...SETTINGS_OFFERING_FIELDS] as const;

/** One settings field name. */
export type AppSettingsField = typeof SETTINGS_FIELDS[number];

/** Which app, in which storage bucket, changed by whom. */
export interface AppSettingsTarget {
    /** The storage bucket the app row lives in (the route's effectiveGaii). */
    ownerGaii: string;
    /** The owner's account name: the protection cache key and the download path. */
    ownerName: string;
    filename: string;
    /** The principal making the change, recorded in the app's audit log. */
    callerGaii: string;
}

/** What the service answers when the body cannot be carried out. Rendered as `CODE: message`. */
export interface AppSettingsRefusal {
    status: 400 | 404;
    code: 'INVALID_INPUT' | 'NOT_FOUND';
    message: string;
}

/** The body, as the route and the MCP tool receive it. Values are unchecked. */
export type AppSettingsInput = Partial<Record<AppSettingsField, unknown>>;

/** A body that passed validation, with only the fields it carried. */
export interface ParsedAppSettings {
    meta: { name?: string; description?: string; descriptions?: Record<string, string> };
    /**
     * Present when `about` or `about_lang` was in the body. `text` null takes the text off; a text
     * with no `lang` keeps the language the app's text already has (checked on write).
     */
    about?: { text?: string | null; lang?: string };
    /** Present when `access_code` was in the body; `code` undefined clears it. */
    accessCode?: { code: string | undefined };
    /** Present when `access` was in the body: the value to store, null for anyone. */
    access?: { store: string | null };
    /** Present when `screenshot_public` was in the body: show the screenshot to everyone. */
    screenshotPublic?: boolean;
    /** Present when `tour_invite` was in the body: false switches the tour's invitation off. */
    tourInvite?: boolean;
    /** From `listing`, or from the older `parked` boolean (true = unlisted, false = listed). */
    listing?: AppListing;
    forkable?: boolean;
    protection?: AppProtection;
}

/** The settings part of PATCH /v1/apps/:filename's answer, in the route's key order. */
export interface AppSettingsState {
    filename: string;
    name: string | undefined;
    description: string | undefined;
    /** The owner's text about the app (markdown), shown on the app page; null when there is none. */
    about: string | null;
    /** The language the text about the app is written in; null when there is no text. */
    about_lang: string | null;
    protected: boolean;
    /** Where the app is listed: listed, community (signed-in members only) or unlisted. */
    listing: AppListing;
    /** Who may open it: anyone, signed-in, organism:<id> or owner (services/app-access/access.ts). */
    open_to: AppAccess;
    /**
     * True when the owner shows the screenshot to everyone. False: the screenshot follows `open_to`
     * (an app anyone may open shows it to everyone either way).
     */
    screenshot_public: boolean;
    /** True when the app has a guided tour (its aimeat-tour block, services/app/tour.ts). */
    has_tour: boolean;
    /**
     * Whether a first-time visitor is invited to the tour once. False when the owner switched it off;
     * true otherwise, also while the app has no tour (nothing is shown then).
     */
    tour_invite: boolean;
    /** True for community and unlisted: the app is off every public surface. */
    parked: boolean;
    forkable: boolean;
    protection: AppProtection | null;
}

const bad = (message: string): { refusal: AppSettingsRefusal } =>
    ({ refusal: { status: 400, code: 'INVALID_INPUT', message } });

/** What the answer says after the listing changed. */
const LISTING_NOTES: Record<AppListing, string> = {
    listed: 'App listed. It is in the public catalogue again.',
    community: 'App listed to members. Everyone signed in to this node sees it in the community list; it is hidden from the public catalogue, search engines and other nodes. The link still opens it.',
    unlisted: 'App unlisted. It is hidden from every list but yours, and stays usable by you. The link still opens it.'
        + ' Unlisted does not close the app: anyone who knows the address opens it, unless open_to or an access code limits who may. Tell the person so.',
};

/** What the answer says after who may open the app changed; `store` is the stored value. */
function accessNote(store: string | null): string {
    if (store === null) return 'Anyone with the link can open the app.';
    if (store === 'signed-in') return 'Only people signed in to this node can open the app. Others are asked to sign in first.';
    if (store === 'owner') {
        return 'Only you, your agents and the apps you signed in to can open the app now. It is in nobody else\'s list or search, whatever its listing says,'
            + ' and another account that asks for it is told that there is no such app. It is not sold, and nobody else calls its tools, while this setting is on.';
    }
    return 'Only the members of the organism can open the app. Others are asked to sign in, and are refused if they are not members.';
}

/**
 * What becomes of the memberships sold before, when only the owner opens the app: the ones this node renews
 * wait without a charge (commerce/subscriptions.ts waitOf), and the ones the owner's own Stripe renews are
 * stopped there. Empty when nobody pays for a membership that renews.
 */
async function renewingMembersNote(storage: Storage, appId: string): Promise<string> {
    const renewing = (await listMembers(storage, appId)).filter(m => m.paid?.renews);
    const outside = renewing.filter(m => m.paid?.stripeSubscription).length;
    const here = renewing.length - outside;
    const said: string[] = [];
    if (here > 0) {
        said.push(`${here} paid ${here === 1 ? 'membership waits' : 'memberships wait'}: each runs to the end of its paid period, no card is charged,`
            + ` and the renewal is made when you open the app again, at the latest ${RENEWAL_WAIT_DAYS} days after that end.`);
    }
    if (outside > 0) {
        said.push(`${outside} ${outside === 1 ? 'membership renews' : 'memberships renew'} on your own Stripe account and are charged there until you pause them there.`);
    }
    return said.length ? ` ${said.join(' ')}` : '';
}

/**
 * Validate the settings fields present in `body`, in the route's order; the first refusal wins.
 * Fields the body does not carry are not touched, and fields that are not settings are ignored.
 */
export function parseOwnerSettingsInput(
    body: Record<string, unknown>,
): { settings: ParsedAppSettings } | { refusal: AppSettingsRefusal } {
    const settings: ParsedAppSettings = { meta: {} };
    if ('name' in body) {
        if (typeof body.name !== 'string') return bad('name must be a string');
        const trimmedName = body.name.trim();
        if (trimmedName.length < 1 || trimmedName.length > 120) return bad('name must be 1-120 characters');
        settings.meta.name = trimmedName;
    }
    if ('description' in body) {
        if (typeof body.description !== 'string') return bad('description must be a string');
        const trimmedDesc = body.description.trim();
        if (trimmedDesc.length > 10_000) return bad('description must be at most 10000 characters');
        if (trimmedDesc.length === 0) return bad('description cannot be empty — apps require a description');
        settings.meta.description = trimmedDesc;
    }
    // Per-locale descriptions (EN/FI, extensible): a `{ locale: text }` map. Each value is a
    // string of at most 10000 characters; blank values are dropped. Additive: the canonical
    // `description` stays.
    if ('descriptions' in body) {
        if (typeof body.descriptions !== 'object' || body.descriptions === null || Array.isArray(body.descriptions)) {
            return bad('descriptions must be an object mapping locale → text');
        }
        const cleaned: Record<string, string> = {};
        for (const [loc, val] of Object.entries(body.descriptions as Record<string, unknown>)) {
            if (typeof val !== 'string') return bad(`descriptions.${loc} must be a string`);
            const trimmed = val.trim();
            if (trimmed.length > 10_000) return bad(`descriptions.${loc} must be at most 10000 characters`);
            if (trimmed.length > 0) cleaned[loc] = trimmed;
        }
        settings.meta.descriptions = cleaned;
    }
    // The longer text about the app (TARGET-093): markdown for people, shown on the app page under
    // the description. An empty string takes it off. `about_lang` names the language it is written
    // in, because the page states that language to a search engine.
    if ('about' in body) {
        if (typeof body.about !== 'string') return bad('about must be a string (markdown); an empty string removes it');
        const text = body.about.replace(/\r\n/g, '\n').trim();
        if (text.length > APP_ABOUT_MAX_CHARS) return bad(`about must be at most ${APP_ABOUT_MAX_CHARS} characters`);
        settings.about = { text: text.length > 0 ? text : null };
    }
    if ('about_lang' in body) {
        if (typeof body.about_lang !== 'string' || !LANG_TAG.test(body.about_lang.trim())) {
            return bad('about_lang must be the language tag of the about text, such as "fi" or "en"');
        }
        settings.about = { ...settings.about, lang: body.about_lang.trim() };
    }
    if ('access_code' in body) {
        const accessCode = body.access_code;
        // Anything but a non-empty string clears the code, as the route always did.
        const newCode = typeof accessCode === 'string' && accessCode.length > 0 ? accessCode : undefined;
        if (newCode && (newCode.length < 4 || newCode.length > 64)) return bad('access_code must be 4-64 characters');
        settings.accessCode = { code: newCode };
    }
    if ('open_to' in body) {
        const parsed = parseAppAccessInput(body.open_to);
        if ('refusal' in parsed) return bad(parsed.refusal);
        settings.access = parsed;
    }
    if ('screenshot_public' in body) {
        if (typeof body.screenshot_public !== 'boolean') return bad('screenshot_public must be a boolean');
        settings.screenshotPublic = body.screenshot_public;
    }
    if ('tour_invite' in body) {
        if (typeof body.tour_invite !== 'boolean') return bad('tour_invite must be a boolean');
        settings.tourInvite = body.tour_invite;
    }
    if ('listing' in body) {
        if (typeof body.listing !== 'string' || !APP_LISTINGS.includes(body.listing as AppListing)) {
            return bad(`listing must be one of ${APP_LISTINGS.join(', ')}`);
        }
        settings.listing = body.listing as AppListing;
    }
    if ('parked' in body) {
        if (typeof body.parked !== 'boolean') return bad('parked must be a boolean');
        // `parked` is the older two-state switch. Next to `listing` it must say the same thing,
        // so a body cannot ask for two different states at once.
        if (settings.listing && (settings.listing !== 'listed') !== body.parked) {
            return bad(`parked: ${body.parked} contradicts listing: ${settings.listing}; send listing alone`);
        }
        settings.listing ??= body.parked ? 'unlisted' : 'listed';
    }
    if ('forkable' in body) {
        if (typeof body.forkable !== 'boolean') return bad('forkable must be a boolean');
        settings.forkable = body.forkable;
    }
    if ('protection' in body) {
        const sanitized = sanitizeProtection(body.protection);
        if (sanitized === undefined) {
            return bad('protection must be an object of booleans (obfuscate, domainLock, watermark, noRawDownload)');
        }
        settings.protection = sanitized;
    }
    return { settings };
}

/**
 * An `access` naming an organism the app's owner is not an active member of would hand the app to
 * people the owner cannot see: the refusal, or null. Asked before the first write by this service
 * and by PATCH /v1/apps/:filename, which writes other fields before the settings part.
 */
export async function appAccessMembershipRefusal(
    storage: Storage, ownerName: string, access: unknown,
): Promise<AppSettingsRefusal | null> {
    const audience = typeof access === 'string' ? parseAudience(access) : null;
    if (audience?.level !== 'organism') return null;
    const m = await storage.getMembership(audience.organismId!, ownerName);
    if (m && m.status === 'active') return null;
    return bad(`access names organism ${audience.organismId}, and the app's owner is not an active member of it`).refusal;
}

/**
 * Validate, write, audit and say what changed, for the settings fields present in `body`. The app
 * is looked up first, so a missing app is refused before any write. Emits 'apps' after a write.
 *
 * Refusals: INVALID_INPUT (400) for a malformed field or a body with no settings field, NOT_FOUND
 * (404) when `target` names no app. The route never reaches the first kind, because its own
 * pre-check refused them already with the same codes and messages.
 */
export async function applyOwnerSettingsUpdate(
    storage: Storage,
    config: AimeatConfig,
    target: AppSettingsTarget,
    body: AppSettingsInput,
): Promise<{ notes: string[] } | { refusal: AppSettingsRefusal }> {
    const input = body as Record<string, unknown>;
    if (!SETTINGS_FIELDS.some(f => f in input)) {
        return bad(`Provide at least one field to update (${SETTINGS_FIELDS.join(', ')}).`);
    }
    const parsed = parseOwnerSettingsInput(input);
    if ('refusal' in parsed) return parsed;
    const { settings } = parsed;
    const { ownerGaii, ownerName, filename, callerGaii } = target;

    const before = await storage.getApp(ownerGaii, filename);
    if (!before) {
        return { refusal: { status: 404, code: 'NOT_FOUND', message: `App "${filename}" not found in your uploads` } };
    }

    const accessRefusal = await appAccessMembershipRefusal(storage, ownerName, settings.access?.store ?? null);
    if (accessRefusal) return { refusal: accessRefusal };

    // The text about the app, settled before the first write: a text needs a language, and a
    // language alone needs a text to belong to. Undefined leaves it, null takes it off.
    let aboutWrite: AppAbout | null | undefined;
    if (settings.about) {
        const current = before.manifest?.about;
        const { text, lang } = settings.about;
        if (text === null) {
            aboutWrite = null;
        } else {
            const nextText = text ?? current?.text;
            const nextLang = lang ?? current?.lang;
            if (!nextText) return bad('about_lang needs a text about the app: send about with it');
            if (!nextLang) return bad('about_lang is required with a new text about the app: the language it is written in, such as "fi" or "en"');
            aboutWrite = { text: nextText, lang: nextLang };
        }
    }

    const notes: string[] = [];
    // Every change to how this app is offered lands in its audit log (services/app-audit/audit.ts),
    // under the principal that made it: the agent's GAII when an agent did, so the owner can tell
    // their own hand from their agents'.
    const audit = (action: AppAuditAction, detail?: Record<string, string | number | boolean | null>) =>
        recordAppAudit(storage, { ownerGhii: ownerGaii, filename, by: callerGaii, action, detail });

    // Rename / re-describe in place: the display name is metadata, the URL is keyed off
    // owner/filename, so this never changes the link. Only the latest version's manifest is
    // updated (the version the catalogue surfaces).
    const metaUpdate = settings.meta;
    if (metaUpdate.name !== undefined || metaUpdate.description !== undefined || metaUpdate.descriptions !== undefined) {
        await storage.updateAppMeta(ownerGaii, filename, metaUpdate);
        // The new name or description meets the detection rules written for apps (plan doc-mvdipuyqraas, L1.6).
        if (metaUpdate.name !== undefined || metaUpdate.description !== undefined) {
            classifyContainerAfterWrite({ storage, config }, appTarget(ownerGaii, filename), String(metaUpdate.name ?? filename), metaUpdate.description);
        }
        if (metaUpdate.name !== undefined) await audit('name', { name: metaUpdate.name });
        if (metaUpdate.description !== undefined || metaUpdate.descriptions !== undefined) await audit('description');
        if (metaUpdate.name !== undefined && metaUpdate.description !== undefined) {
            notes.push('Name and description updated. The app link is unchanged.');
        } else if (metaUpdate.name !== undefined) {
            notes.push('Name updated. The app link is unchanged.');
        } else {
            notes.push('Description updated.');
        }
    }

    if (aboutWrite !== undefined) {
        if (aboutWrite === null) {
            await storage.updateAppMeta(ownerGaii, filename, { about: null });
            await audit('about', { on: false });
            notes.push('The text about the app was removed. The app page shows the name and the description.');
        } else {
            const { text: nextText, lang: nextLang } = aboutWrite;
            await storage.updateAppMeta(ownerGaii, filename, { about: aboutWrite });
            // The text is public on the app page, so it meets the detection rules as the description does.
            classifyContainerAfterWrite({ storage, config }, appTarget(ownerGaii, filename),
                String(metaUpdate.name ?? before.manifest?.name ?? filename),
                [metaUpdate.description ?? before.manifest?.description ?? '', nextText].join('\n'));
            await audit('about', { on: true, lang: nextLang });
            notes.push(`The text about the app is set (${nextLang}). The app page shows it under the description.`);
        }
    }

    if (settings.accessCode) {
        const newCode = settings.accessCode.code;
        await storage.updateAppAccessCode(ownerGaii, filename, newCode);
        // The fact, never the code.
        await audit(newCode ? 'access_code.set' : 'access_code.cleared');
        notes.push(newCode
            ? 'Access code updated. Share the new code with recipients.'
            : 'Access code removed. The app is now publicly downloadable.');
        if (newCode) await removeAppToolCapabilities(storage, before.ownerName, filename, ownerGhiiOf(ownerGaii));
    }

    if (settings.access) {
        const store = settings.access.store;
        await storage.setAppAccess(ownerGaii, filename, store);
        await audit('access', { to: store ?? 'anyone' });
        notes.push(accessNote(store) + (store === 'owner' ? await renewingMembersNote(storage, `${before.ownerName}/${filename}`) : ''));
        // The listings, capabilities and sale records of an app only its owner opens leave public reach,
        // and come back with the app. Closing it a second time runs this again, for a write that failed.
        if (store === 'owner' || appIsOwnerOnly(before)) await settleOwnerOnlyRecords(storage, ownerGaii, before, store === 'owner');
        if (store && store !== 'owner') await removeAppToolCapabilities(storage, before.ownerName, filename, ownerGhiiOf(ownerGaii));
    }

    if (settings.screenshotPublic !== undefined) {
        await storage.updateAppMeta(ownerGaii, filename, { screenshotPublic: settings.screenshotPublic });
        await audit('screenshot_public', { on: settings.screenshotPublic });
        notes.push(settings.screenshotPublic
            ? 'Everyone sees the app\'s screenshot, also people who cannot open the app.'
            : 'The app\'s screenshot is shown to the people who can open the app.');
    }

    if (settings.tourInvite !== undefined) {
        await storage.updateAppMeta(ownerGaii, filename, { tourInviteOff: !settings.tourInvite });
        await audit('tour_invite', { on: settings.tourInvite });
        const current = await storage.getApp(ownerGaii, filename);
        const hasTour = !!current?.manifest?.tour?.tours?.length;
        notes.push(settings.tourInvite
            ? (hasTour
                ? 'A person who opens the app for the first time is invited to its tour once.'
                : 'The app has no tour yet. When a version declares one, a first-time visitor is invited to it once.')
            : 'Nobody is invited to the tour. The tour button stays in the app\'s header.');
    }

    if (settings.listing !== undefined) {
        await storage.setAppListing(ownerGaii, filename, settings.listing);
        await audit(settings.listing === 'listed' ? 'unparked' : settings.listing === 'community' ? 'community' : 'parked');
        notes.push(LISTING_NOTES[settings.listing]);
    }

    if (settings.forkable !== undefined) {
        await storage.setAppForkable(ownerGaii, filename, settings.forkable);
        await audit('forkable', { on: settings.forkable });
        notes.push(settings.forkable
            ? 'Forking enabled. Anyone can now fork this app into their own catalogue.'
            : 'Forking disabled. Only you and your agents can fork this app.');
    }

    if (settings.protection) {
        const toStore: AppProtection = Object.values(settings.protection).some(Boolean) ? settings.protection : {};
        await storage.updateAppMeta(ownerGaii, filename, { protection: toStore });
        invalidateProtectionCache(ownerName, filename);
        const on = Object.entries(toStore).filter(([, v]) => v).map(([k]) => k);
        await audit('protection', { flags: on.join(',') });
        notes.push(on.length
            ? `Copy-protection updated (${on.join(', ')}). Note: these raise the cost of casual copying and make leaks traceable — they cannot stop someone who can view the app from copying its HTML. To truly protect logic/data, move it into an extension.`
            : 'Copy-protection cleared.');
    }

    // The catalogue card shows name, parked and forkable, so the views watching 'apps' hear about
    // it here, where the write is, and not at each caller.
    emitChange('apps');
    // A change that makes the app really public (listed, open to anyone, no access code) announces it
    // on the public feed and the board, once (services/app/announce.ts). Only the three offering
    // fields can do that, so any other change reads nothing more.
    if (settings.listing !== undefined || settings.access || settings.accessCode) {
        const after = await storage.getApp(ownerGaii, filename);
        // What the app keeps and why, and the layout of its page, are told to those who may open it
        // (data-map-store.ts, app-ui/closed-record.ts).
        if (after) {
            await closeMapWithApp(storage, after, appDataMapId(filename));
            await closeLayoutWithApp(storage, after);
            if (appIsPublic(after) && !appIsPublic(before)) await openWaitingTools(storage, config, ownerGhiiOf(ownerGaii), filename);
        }
        await announceAppBecamePublic(storage, config, before, after, callerGaii);
    }
    return { notes };
}

/** The app's owner-scoped path, as PATCH /v1/apps/:filename answers it. */
export function appDownloadUrl(ownerName: string, filename: string): string {
    return `/v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(filename)}`;
}

/** The settings part of the answer, from an app record (or none, when it vanished mid-request). */
export function appSettingsState(app: AppRecord | null | undefined, filename: string): AppSettingsState {
    return {
        filename,
        name: app?.manifest?.name,
        description: app?.manifest?.description,
        about: app?.manifest?.about?.text ?? null,
        about_lang: app?.manifest?.about?.lang ?? null,
        protected: !!app?.accessCode,
        listing: appListingOf(app ?? {}),
        open_to: appAccessOf(app),
        screenshot_public: app?.manifest?.screenshotPublic === true,
        has_tour: !!app?.manifest?.tour?.tours?.length,
        tour_invite: app?.manifest?.tourInviteOff !== true,
        parked: !!app?.parked,
        forkable: !!app?.forkable,
        protection: app?.manifest?.protection ?? null,
    };
}

/**
 * The app's settings as they stand, read from storage: what the MCP tool answers after a write,
 * or when asked with no field to change. NOT_FOUND (404) when `target` names no app. It names the
 * listing with `listing` alone: an AI read the older `parked: true` on an app listed to signed-in
 * people and told the person the app was "parked".
 */
export async function ownerAppSettings(
    storage: Storage,
    _config: AimeatConfig,
    target: { ownerGaii: string; ownerName: string; filename: string },
): Promise<(Omit<AppSettingsState, 'parked'> & { download_url: string }) | { refusal: AppSettingsRefusal }> {
    const app = await storage.getApp(target.ownerGaii, target.filename);
    if (!app) {
        return { refusal: { status: 404, code: 'NOT_FOUND', message: `App "${target.filename}" not found in your uploads` } };
    }
    const { parked, ...state } = appSettingsState(app, target.filename);
    void parked;
    return { ...state, download_url: appDownloadUrl(target.ownerName, target.filename) };
}
