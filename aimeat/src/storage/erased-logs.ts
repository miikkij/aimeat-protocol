/**
 * @file src/storage/erased-logs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure does to the node's logs that name the person, as one rule both
 *   storage providers run (sqlite and postgres-kysely: pseudonymiseSiteChangeLog in node-infra,
 *   eraseModerationParty in moderation). services/owner/erasure.ts calls both with the one pseudonym
 *   the erasure drew, the one the person's held app addresses take, so the log and the addresses name
 *   the same party.
 *
 *   THE SITE CHANGE LOG is the operator's record of what changed on the node, and it stays: a line
 *   names who made the change (`changedBy`, the bare account name, the GHII or an agent's GAII) and,
 *   in three summary forms, an account the change was about. The person's identities in `changedBy`
 *   and those three forms take the pseudonym; every other word of a line stays.
 *
 *   MODERATION. A flag on the person's own content (a memory target `<identity>::<key>`, an agent, a
 *   board post, an action, an app) goes with its appeals: the content went with the account, and an
 *   active flag on the same address would hide what the next holder of the released name writes there.
 *   So does a flag on a post that goes with theirs: a reply under it, or a post on a board they own. An
 *   action id two providers use names neither, so a flag on it stays. A flag on an AI statement stays,
 *   because the statement stays under a pseudonym. The person's own appeals go with the account too.
 *   A decision the person made as a reviewer stays, because it is the node's record of a moderation
 *   decision on someone else's content, and names the pseudonym.
 *   Flags the person raised are deleted by the per-identity cascade already (flaggedBy).
 *
 *   WHY THE NAME CANNOT STAY. A deleted username is released for reuse (decision 2026-08-10), so a
 *   line that kept it would read as the next holder's change, and a flag that kept it would act on the
 *   next holder's content.
 * @structure siteChangeLogNamings(name, pseudonym) · moderationTargets(identities)
 * @usage for (const { from, to } of siteChangeLogNamings(name, pseudonym)) … replace(summary, from, to)
 * @version-history
 *   v1.1.0 — 2026-12-26 — The flags on the person's board posts, actions and apps and on their outside apps'
 *     content go too; moderationTargets gives the endings of the account's identities (security review
 *     portion 72, F-baa78e5a19).
 *   v1.0.0 — 2026-11-19 — Initial: the erasure left the erased person's bare name in the site change
 *     log of their app deletes (feature audit 2026-11-19).
 */

/**
 * The summary forms that name an account in a site change log line, with what each becomes. A fork
 * names the source app's owner (services/app/lifecycle.ts forkApp: `(by <owner>)`); an operator's
 * delete names the operator and the app's owner (routes/apps/catalogue-admin.ts:
 * `Operator <name> deleted …` and `owned by "<owner>"`). Each form carries its delimiters, so a name
 * inside a longer word or a filename never matches.
 */
export function siteChangeLogNamings(name: string, pseudonym: string): Array<{ from: string; to: string }> {
    return [
        { from: `(by ${name})`, to: `(by ${pseudonym})` },
        { from: `owned by "${name}"`, to: `owned by "${pseudonym}"` },
        { from: `Operator ${name} deleted`, to: `Operator ${pseudonym} deleted` },
    ];
}

/**
 * Whether an identity is one of the account's: it equals one of `exact`, or it ends with one of
 * `suffixes`, which is the end every agent (`claude#alice@node`) and outside app (`eco:shop#alice@node`)
 * of that GHII has, a removed one included. A provider asks it of the holder a flag's target names (the
 * part of `<identity>::<key>` before the first `::`, or the whole target when it has none, as an agent's
 * has) and of the author, provider or owner of the content a target names by its id. An ending is
 * compared as text, not with LIKE, which ignores the case on SQLite.
 */
export function moderationTargets(identities: string[]): { exact: string[]; suffixes: string[] } {
    return {
        exact: [...identities],
        suffixes: identities.filter(id => id.includes('@') && !id.includes('#')).map(ghii => `#${ghii}`),
    };
}
