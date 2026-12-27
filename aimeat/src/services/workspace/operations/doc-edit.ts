/**
 * @file src/services/workspace/operations/doc-edit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Editing a workspace DOCUMENT in place: adding markdown to the end or under a named
 *   section, and replacing one section, without sending the rest of the document back.
 *
 *   WHY IT EXISTS. `aimeat_workspace_write` takes `{ title, markdown }` and replaces the whole
 *   document. So a session amending a 57,723-character design spec had two choices: retype all of it
 *   through a hand-authored tool parameter, whose failure mode is silent corruption, or record its
 *   finding in a separate document. Two sessions chose the second, correctly — and that is exactly
 *   how a decision record rots, because the questions drift away from the document they belong to.
 *
 *   CONCURRENCY IS WHERE THIS EITHER WORKS OR DESTROYS QUIETLY. Read, compute, then compare-and-swap;
 *   a losing writer re-reads and recomputes on top of what the winner stored. Two sessions appending
 *   to one spec both survive. DO NOT simplify the loop into a read followed by a write: the read and
 *   the write are two round trips, everything that matters happens between them, and the damage a
 *   blind write does is invisible — the losing text is simply not there, and nobody knows to look.
 *
 *   IT IS NOT A NEW BACKING. A document is a memory record at
 *   `organism.{org}.w.{ws}.{namespace}.{id}.draft` and stays one. This is a write operation on that
 *   record, going through the same guards, the same ceilings and the same fan-out as every other
 *   workspace write, which is why the whole file is gates plus a string edit.
 *
 *   THE EDIT TARGETS THE DRAFT, and seeds it from `.latest` when a published document has none —
 *   which is what "add this to the document" means for a document that is currently published. The
 *   live `.latest` stays live until somebody publishes, exactly as after `aimeat_workspace_write`.
 * @structure
 *   - WorkspaceDocError — one refusal type, one status code per failure, for every door
 *   - appendToDocument() — markdown at the end, or at the end of one named section
 *   - replaceDocumentSection() — one heading and its body, everything else byte-identical
 *   - editDocument() — the gates and the compare-and-swap retry both operations share
 * @usage
 *   const res = await appendToDocument({ storage, config }, caller,
 *     { organismId, wsId, space: 'notes', id: 'doc-x', markdown: '## Found\n\n…' });
 * @version-history
 *   2026-12-26 — A person outside the organism meets every refusal as a missing workspace (place/workspace-known.ts).
 *   2026-12-25 — An edit of an archived document answers ARCHIVED, no longer NOT_FOUND (security review
 *     portion 59, coherence C1).
 *   2026-12-23 — A section refusal names no heading of a document held from the caller (security review
 *     portion 41).
 *   2026-12-22 — The write takes its room before it lands (services/quota/room.ts).
 *   2026-12-13 — The memory ceilings are measured for the identity the draft is stored under, not for
 *     the editor (security audit 2026-12-13, F-4b1d9dd599). The agent policy reads the act from the key,
 *     as the draft write does, so an edit of a document under `meta.` waits where that write waits
 *     (coherence review 2026-12-13, C8).
 *   v1.6.0 — 2026-12-03 — An edit meets the workspace's agent policy as a write
 *     (services/place/agent-policy.ts).
 *   v1.5.1 — 2026-12-01 — An edit that fits raises the memory bands (80% and 95%), as /v1/memory does.
 *   v1.5.0 — 2026-10-16 — An HTML page is refused (NOT_A_MARKDOWN_PAGE): its text is written from its HTML.
 *   v1.4.0 — 2026-10-13 — The caller carries the session's scopes, and the organism namespace rule
 *     is asked with them: a session that covers organism:direct edits a document of a space that
 *     names extensions directly (services/place/fenced-space.ts, ruled by the developer on 2026-10-13).
 *   v1.3.0 — 2026-10-08 — The edit's record comes from provenanceForDocEdit
 *     (services/workspace-doc-provenance.ts): an edit that mixes a person's text with a model's is
 *     `assisted`, derived from the previous record, where an agent's one-line append had labelled a
 *     person's whole document ai-generated and a person's append had dropped an agent's stamp
 *     (aiprov E11). The record describes the document's markdown (aiprov E13).
 *   v1.2.1 — 2026-09-26 — The edit's provenance record is stored only once its swap lands: built and
 *     held before the write, stored by writeWorkspaceRecord's onLanded (secaudit 2026-09, N2). It was
 *     stored on every attempt, so each attempt that lost the swap left a record about bytes never stored.
 *   v1.2.0 — 2026-09-24 — The space is resolved from the workspace creator's copy of the manifest
 *     (readWorkspaceManifest takes the node id; secaudit 2026-09, A6-9).
 *   v1.1.0 — 2026-09-13 — A space the manifest does not declare is the shared 422 UNDECLARED_SPACE
 *     refusal (the developer's decision, the same answer every workspace write door gives), where it
 *     was 404 NO_SPACE with a sentence of its own. A caller the access rule refuses is told that
 *     first, so the refusal's list of declared spaces reaches only someone who may write here.
 *   v1.0.0 — 2026-09-02 — Initial (wish-workspace-append-ja-osiomuokkaus).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, AiProvenanceRecordRow, MemoryRecord } from '../../../storage/interface.js';
import { riskReaderOf } from '../../content/risk-read.js';
import { heldRecords } from '../../content/risk-titles.js';
import { checkOrganismNamespaceAccess } from '../../place/namespace-access.js';
import { knownWorkspace, workspaceMissingText } from '../../place/workspace-known.js';
import { readWorkspaceManifest } from '../../place/meta-read.js';
import { resolveSpace } from '../write-items.js';
import { type WriteObjectType } from '../../place/undeclared-space.js';
import { archivedRefusal } from './write-guards.js';
import { isRecordArchived } from '../../archive-record/state.js';
import { memoryCeilings } from '../../memory/ceilings.js';
import { memoryRoom, reserveRoom } from '../../quota/room.js';
import { validateMemoryWrite } from '../../schema-validator.js';
import { isHtmlPageValue } from '../../page/html-page.js';
import { writeWorkspaceRecord } from '../write.js';
import { findWorkspaceRecord } from '../../place/find-record.js';
import { storeHeldProvenance } from '../../ai-provenance/provenance.js';
import { provenanceForDocEdit } from '../internal/doc-provenance.js';
import { documentContentBytes } from '../../../utils/memory-content.js';
import { emitChange } from '../../event-bus.js';
import { checkMemoryQuotaAlarm } from '../../quota/alarm.js';
import { insertAt, isHeadingLine, locateSection, replaceRange } from '../internal/doc-markdown.js';

/**
 * How many times a losing writer re-reads and recomputes before answering 409.
 *
 * Six, the same number PATCH /v1/memory chose and for the same reason: with six writers contending,
 * each one only has to lose to the others once. A caller that genuinely exceeds this is not
 * contending, it is hammering, and a conflict that says so is more useful than a loop that hides it.
 */
const MAX_ATTEMPTS = 6;

/** A refusal, with the status code every door should answer with. */
export class WorkspaceDocError extends Error {
    constructor(
        public readonly code: string,
        public readonly statusCode: number,
        message: string,
        public readonly details?: Record<string, unknown>,
    ) {
        super(message);
        this.name = 'WorkspaceDocError';
    }
}

export interface DocEditDeps {
    storage: Storage;
    config: AimeatConfig;
}

/**
 * The session asking.
 *
 * `principal` is the raw session subject, because that is exactly what the memory door hands the
 * shared access rule — a gate fed a different value than the gate it is supposed to match is a gate
 * that has quietly diverged. `owner` is the bare account name, which is what the record's namespace
 * is built from: one owner per key, and workspace content belongs to the member's GHII.
 */
export interface DocEditCaller {
    principal: string;
    owner: string;
    roles: string[];
    /** The session's scope words. The fenced-space rule reads them through the organism namespace
     *  rule: a session that covers organism:direct edits a document of a space that names
     *  extensions directly (services/place/fenced-space.ts). Absent reads as not holding the word. */
    scopes?: readonly string[];
}

export interface DocEditResult {
    key: string;
    space: string;
    namespace: string;
    id: string;
    /** The document's version after this edit. */
    version: number;
    /** Size of the whole stored value, so a caller can watch a long document approach the ceiling. */
    bytes: number;
    /** The document had no draft and this edit started one from the published `.latest`. */
    seededFromPublished: boolean;
    /** The heading this edit landed under or replaced, when it named one. */
    section?: string;
    /** How many compare-and-swap attempts it took. More than one means somebody else was writing. */
    attempts: number;
}

/** What the calling surface asked for, minus the operation itself. */
interface EditTarget {
    organismId: string;
    wsId: string;
    space: string;
    id: string;
    /** Which door this came down, for the provenance record. */
    pipeline: string;
}

/**
 * Add markdown to the end of a document, or to the end of one named section.
 *
 * The insert never removes an existing character — see services/workspace/internal/doc-markdown.ts — so an
 * append cannot damage text it did not write, whichever half of the document it lands in.
 */
export async function appendToDocument(
    deps: DocEditDeps, caller: DocEditCaller,
    input: EditTarget & { markdown: string; section?: string },
): Promise<DocEditResult> {
    const block = requireMarkdown(input.markdown);
    const section = input.section?.trim();
    return editDocument(deps, caller, input, (current) => {
        if (!section) return { markdown: insertAt(current, current.length, block) };
        const found = locateSection(current, section);
        if ('error' in found) throw new WorkspaceDocError(found.error, 404, found.message, { ...found });
        return { markdown: insertAt(current, found.section.end, block), section: found.section.heading };
    });
}

/**
 * Replace one heading and its body, leaving every other byte of the document exactly as it was.
 *
 * THE REPLACEMENT CARRIES ITS OWN HEADING, and a block that does not start with one is refused
 * rather than guessed at. The alternative — keeping the old heading when the caller omits it — makes
 * the same call mean two different things depending on what the caller typed, and the failure is
 * silent: a section loses its title and the document quietly grows a headless paragraph. Carrying
 * the heading also makes renaming a section free, which is otherwise a whole-document rewrite.
 */
export async function replaceDocumentSection(
    deps: DocEditDeps, caller: DocEditCaller,
    input: EditTarget & { markdown: string; section: string },
): Promise<DocEditResult> {
    const block = requireMarkdown(input.markdown);
    const section = input.section?.trim();
    if (!section) {
        throw new WorkspaceDocError('INVALID_INPUT', 400, 'Name the section to replace with `section` — its heading text, exactly as the document spells it.');
    }
    if (!isHeadingLine(block)) {
        throw new WorkspaceDocError('INVALID_INPUT', 400,
            'The replacement must begin with the section\'s heading line (for example "## Concurrency"), because it replaces the heading as well as the body. Put the heading back at the top of `markdown` — changing it there is how a section gets renamed.');
    }
    return editDocument(deps, caller, input, (current) => {
        const found = locateSection(current, section);
        if ('error' in found) throw new WorkspaceDocError(found.error, 404, found.message, { ...found });
        return {
            markdown: replaceRange(current, found.section.start, found.section.end, block),
            section: found.section.heading,
        };
    });
}

/** The markdown a caller sent, or a refusal. Empty is a mistake, never a no-op that reports success. */
function requireMarkdown(markdown: unknown): string {
    if (typeof markdown !== 'string' || markdown.trim() === '') {
        throw new WorkspaceDocError('INVALID_INPUT', 400, 'Pass `markdown` — the text to add. An empty string would write nothing and report success.');
    }
    return markdown;
}

/**
 * A section refusal lists the document's headings. For a document whose words are held from this
 * caller for its content risk marks it keeps its code and names no heading.
 */
async function withoutHeldHeadings(
    deps: DocEditDeps, caller: DocEditCaller, source: MemoryRecord, refusal: WorkspaceDocError,
): Promise<WorkspaceDocError> {
    const reader = riskReaderOf({ principal: caller.principal, ownerGhii: `${caller.owner}@${deps.config.nodeId}`, roles: caller.roles });
    if (!(await heldRecords(deps, reader, [source])).size) return refusal;
    return new WorkspaceDocError(refusal.code, refusal.statusCode,
        'The named section is not one heading of this document. The document is held for its content risk marks, so its headings are not listed. '
        + 'Its owner or the workspace admin releases it (aimeat_content_risk { action: "release" }); without `section` an append goes to the end of the document.',
        { error: refusal.code, held: true });
}

/**
 * The gates, the read, the compute and the compare-and-swap that both operations share.
 *
 * THE ORDER IS THE DESIGN, and it is "refuse before you write":
 *   1. the space exists in the manifest, is memory-backed, and holds documents (UNDECLARED_SPACE
 *      otherwise, after the access rule has had its say)
 *   2. the caller may write this organism namespace at all — the SAME rule the memory door runs,
 *      reached with the record's own key
 *   3. the workspace is not archived
 *   4. the document exists, its value is a document, and the record is not archived
 *   5. the edit is computed, and a section that is missing or ambiguous refuses here
 *   6. the schema accepts the result, and it fits inside the memory ceilings
 *   7. only then the swap — and if somebody else got there first, back to 4 with their text
 */
async function editDocument(
    deps: DocEditDeps, caller: DocEditCaller, target: EditTarget,
    apply: (current: string) => { markdown: string; section?: string },
): Promise<DocEditResult> {
    try {
        return await editKnownDocument(deps, caller, target, apply);
    } catch (err) {
        if (!(err instanceof WorkspaceDocError) || await knownWorkspace(deps.storage, deps.config, target.organismId, target.wsId, caller)) throw err;
        throw new WorkspaceDocError('WS_NOT_FOUND', 404, workspaceMissingText(target.wsId));
    }
}

async function editKnownDocument(
    deps: DocEditDeps, caller: DocEditCaller, target: EditTarget,
    apply: (current: string) => { markdown: string; section?: string },
): Promise<DocEditResult> {
    const { storage, config } = deps;
    const root = `organism.${target.organismId}.w.${target.wsId}`;

    // 1. The space.
    const manifest = await readWorkspaceManifest(storage, target.organismId, target.wsId, config.nodeId);
    if (!manifest) {
        throw new WorkspaceDocError('WS_NOT_FOUND', 404, workspaceMissingText(target.wsId));
    }
    const space = resolveSpace(target.space, (manifest.objectTypes ?? []) as WriteObjectType[], undefined,
        { organismId: target.organismId, ws: target.wsId });
    if ('error' in space) {
        // The shared UNDECLARED_SPACE refusal, which lists the spaces the manifest declares. That is
        // manifest content, so a caller who may not write this workspace is refused for THAT first,
        // with the key the access rule would read for any content space here.
        const denied = await checkOrganismNamespaceAccess(deps,
            { principal: caller.principal, owner: caller.owner, roles: caller.roles, scopes: caller.scopes }, `${root}.probe`, 'write');
        if (denied) throw new WorkspaceDocError(denied.code, denied.status, denied.message);
        throw new WorkspaceDocError(space.refusal.code, space.refusal.status, space.refusal.message, space.refusal.details);
    }
    if (!space.isDoc) {
        throw new WorkspaceDocError('NOT_A_DOCUMENT_SPACE', 400,
            `Space "${space.name}" holds records, not documents, and a record has no markdown to append to. Write the whole record with aimeat_workspace_write.`);
    }

    const base = `${root}.${space.namespace}.${target.id}`;
    const draftKey = `${base}.draft`;
    const latestKey = `${base}.latest`;

    // 2. May this caller write here? The one rule the HTTP memory door answers to, asked with the
    //    key that is actually about to be written rather than with a stand-in. The agent policy reads
    //    the act from the key, as the draft write asks it ('auto'): a document space under `meta.` is
    //    a structure write there, and an edit named 'write' passed where the draft write waited for
    //    approval (coherence review 2026-12-13, C8).
    const refusal = await checkOrganismNamespaceAccess(deps,
        { principal: caller.principal, owner: caller.owner, roles: caller.roles, scopes: caller.scopes }, draftKey, 'write', undefined, { act: 'auto' });
    if (refusal) throw new WorkspaceDocError(refusal.code, refusal.status, refusal.message, refusal.details);

    // 3. Archived is read-only, and it means it on every surface.
    const wsArchived = await archivedRefusal(storage, `${root}.`);
    if (wsArchived) throw new WorkspaceDocError('ARCHIVED', 409, wsArchived);
    // The document itself: the reads below leave an archived copy out, so it is asked for by itself.
    if (await isRecordArchived(storage, base)) {
        throw new WorkspaceDocError('ARCHIVED', 409, 'This document is archived (read-only). Unarchive it before writing.');
    }

    const ownerGhii = `${caller.owner}@${config.nodeId}`;
    let lastVersion = 0;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        // 4. Re-read on EVERY attempt. This is the whole point of the loop: a writer that lost the
        //    swap must apply its edit to what the winner actually stored, not to the stale copy it
        //    started from.
        const draft = await findWorkspaceRecord(storage, draftKey);
        const published = draft ? null : await findWorkspaceRecord(storage, latestKey);
        const source = draft ?? published;
        if (!source) {
            throw new WorkspaceDocError('NOT_FOUND', 404,
                `No document "${target.id}" in space "${space.name}". Read the workspace index (aimeat_workspace_read) for the ids it holds, or create it with aimeat_workspace_write.`);
        }
        if (source.archived) {
            throw new WorkspaceDocError('ARCHIVED', 409, 'This document is archived (read-only). Unarchive it before writing.');
        }

        const value = source.value;
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new WorkspaceDocError('NOT_A_DOCUMENT', 422,
                `"${target.id}" is not stored as a document object, so it has no markdown to edit. Rewrite it with aimeat_workspace_write as { title, markdown }.`);
        }
        const doc = value as Record<string, unknown>;
        // An HTML page's text is written from its HTML (services/page/html-page.ts); editing the text
        // would change what search reads and nothing a reader sees, so the page is rewritten instead.
        if (isHtmlPageValue(doc)) {
            throw new WorkspaceDocError('NOT_A_MARKDOWN_PAGE', 422,
                `"${target.id}" is an HTML page, and its text is written from its HTML. Rewrite the page with aimeat_workspace_write as { title, html }.`);
        }
        const current = doc.markdown;
        if (typeof current !== 'string') {
            throw new WorkspaceDocError('NOT_A_DOCUMENT', 422,
                `"${target.id}" has no \`markdown\` field, so there is nothing to append to. Rewrite it with aimeat_workspace_write as { title, markdown }.`);
        }

        // 5. The edit. A missing or ambiguous section throws from here and is NOT retried: reading
        //    the document again would not make the heading appear or the collision go away.
        let edited: { markdown: string; section?: string };
        try {
            edited = apply(current);
        } catch (err) {
            throw err instanceof WorkspaceDocError ? await withoutHeldHeadings(deps, caller, source, err) : err;
        }
        const next = { ...doc, id: target.id, markdown: edited.markdown };

        // 6. The schema and the ceilings, on the value that would be stored.
        const valid = await validateMemoryWrite(draftKey, next, storage);
        if (!valid.valid) {
            throw new WorkspaceDocError('SCHEMA_VALIDATION_FAILED', 422,
                'The edited document does not match the schema locked on this space: ' + JSON.stringify(valid.errors),
                { key: draftKey, violations: valid.errors });
        }
        // Measured for the identity the draft stays under (step 7): the bytes land in its namespace. It
        // was measured for the editor, so an edit of a draft another member holds grew that member's
        // total past its ceiling and counted a key for the editor it never got (F-4b1d9dd599).
        const holder = draft?.ownerGaii ?? ownerGhii;
        const ceiling = await memoryCeilings(deps, holder, [{ key: draftKey, value: next }], new Map([[draftKey, draft ?? null]]));
        if (!ceiling.ok) {
            throw new WorkspaceDocError(ceiling.refusal.code, ceiling.refusal.status, ceiling.refusal.message);
        }
        // Provenance is stamped against the bytes that end up stored, the way PATCH /v1/memory does
        // it: the merged document is what a reader gets, and a statement about only the added block
        // would describe something nobody can read back. No caller declaration is accepted here —
        // see the note on these tools in scripts/check-ai-disclosure.ts.
        //
        // HELD, NOT STORED, until the swap below lands (onLanded). The draft names the record's id
        // in the same swap, so the record is built and checked here; an attempt that loses the
        // swap drops it. The store is append-only, so one stored first could not be taken back.
        //
        // The record describes the WHOLE document, so an edit that mixes a person's text with a
        // model's is `assisted`, derived from the record the document carried before
        // (services/workspace/internal/doc-provenance.ts), and it describes the markdown a reader is served.
        const held: AiProvenanceRecordRow[] = [];
        const aiProvenanceId = await provenanceForDocEdit(storage, config, {
            principal: caller.principal,
            previousId: source.aiProvenanceId ?? null,
            content: documentContentBytes(next),
            pipeline: target.pipeline,
            held,
        });

        // 7. The swap. The draft keeps whatever identity already holds it — an append is not the act
        //    that should move a record between owners, and moving it is not something a
        //    compare-and-swap against the OTHER owner's row could do atomically anyway.
        // The room is asked for once more, so edits at the same moment do not each take the last of it.
        const room = await reserveRoom(deps, memoryRoom(deps, holder, ceiling.measured.addedBytes, holder === ownerGhii ? caller : null));
        if (!room.ok) throw new WorkspaceDocError('QUOTA_EXCEEDED', 413, room.reason);
        const outcome = await writeWorkspaceRecord(deps, {
            key: draftKey,
            value: next,
            owner: draft?.ownerGaii ?? ownerGhii,
            prev: draft ?? null,
            ifVersion: draft ? draft.version : null,
            principal: caller.principal,
            ...(aiProvenanceId ? { aiProvenanceId } : {}),
            onLanded: () => storeHeldProvenance(storage, held),
        }).finally(room.release);
        // The memory bands from what the check measured, as on every other write (services/quota/alarm.ts).
        // After the write: the warning is a record that takes room too.
        void checkMemoryQuotaAlarm(deps.config, deps.storage, holder, ceiling.measured);
        if (!outcome.written) { lastVersion = outcome.version; continue; }

        emitChange('organisms');
        return {
            key: draftKey,
            space: space.name,
            namespace: space.namespace,
            id: target.id,
            version: outcome.version,
            bytes: Buffer.byteLength(JSON.stringify(next), 'utf8'),
            seededFromPublished: !draft && !!published,
            ...(edited.section ? { section: edited.section } : {}),
            attempts: attempt,
        };
    }

    throw new WorkspaceDocError('VERSION_CONFLICT', 409,
        `This document changed under ${MAX_ATTEMPTS} attempts in a row — somebody else is writing to it right now. It is at version ${lastVersion}; try again in a moment.`,
        { key: draftKey, currentVersion: lastVersion });
}
