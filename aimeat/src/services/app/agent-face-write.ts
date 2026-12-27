/**
 * @file src/services/app/agent-face-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing an app's agent face from an AI's tool call: the action face_set of
 *   aimeat_app_manage, on the node MCP and over PUT /v1/apps/:owner/:filename/agent-face for the
 *   connector and the CLI. The face is one PUBLIC memory record, apps.<filename>.agentface
 *   (services/app/agent-face.ts), so this is the shared memory write (services/memory/write.ts) with the
 *   key, the level, the size and the namespace fixed.
 *
 *   WHY AN ACTION. The face is one of the four things an app owes, and from an app's second version
 *   a publish without it is refused (owed-gate.ts). The appdev MCP surface, where an app is built,
 *   carried no tool that writes it: aimeat_memory_write is on the agent surface only, and the face
 *   was written by the app's own code (AIMEATAgentFace.publish) once a signed-in person opened the
 *   app. An instruction review on 2026-11-08 asked for every owed item on the surface where building
 *   starts. aimeat_app_manage is on that surface already, so this adds an action and no tool.
 *
 *   WHERE IT LANDS. In the app OWNER's own namespace, whoever calls: the owner owns the app, so the
 *   face is written in the owner's name (Jouni, 2026-12-03). That is also the record the app's
 *   address serves: the address reads the owner's copy first and the owner's agents' copies after it
 *   (getOwnerScopePublicMemory, a decision of face.ts v1.1.0 that stands). Until 2026-12-03 an agent's
 *   face_set wrote the agent's own copy, answered ok, and the address went on serving the owner copy
 *   the app's AIMEATAgentFace.publish had written. The face key is not one of the keys the server
 *   trusts, so no memory:write-as-owner grant is asked; the caller is the owner or one of the owner's
 *   agents, and an ecosystem app or a federated session is refused. The answer names the record the
 *   address serves after the write (`served`), so a caller never has to trust an ok.
 * @structure AgentFaceWriteResult · AgentFaceServed · writeAgentFace(deps, caller, ownerName, name, markdown, provenance, pipeline) ·
 *   faceSetAnswer(out), the answer every door gives
 * @usage const out = await writeAgentFace({ storage, config }, caller().principalView, owner, name, markdown, { declared, declaredId }, 'mcp.app_manage.face_set');
 * @version-history
 *   v2.0.2 — 2026-12-07 — The answers call it the app's description for AIs: "agent face" is this
 *     project's own name, and a person who met it in a refusal did not know what it meant.
 *   v2.0.1 — 2026-12-07 — `served` reads the signed-in copy on a closed node, where a public write is
 *     stored at that level; the answer said no face was served when the address served this one.
 *   v2.0.0 — 2026-12-03 — The face is written in the app owner's namespace, never the caller's, and
 *     the answer carries `served`: the record the app's address serves after the write.
 *   v1.0.0 — 2026-11-25 — Initial (wish-agentti-saa-nykyiset-aimeat-ohjeet-ja-tekee-sovitun-ty-n-lop, item 4).
 */
import { agentFaceKey, AGENT_FACE_MAX_BYTES } from './agent-face.js';
import { writeMemoryRecord } from '../memory/write.js';
import { getOwnerScopePublicMemory } from '../owner-scope/memory.js';
import { resolveAppFilename } from '../app-record/app-ref.js';
import type { MemoryWriteCaller, MemoryWriteFanout, MemoryWriteInput, MemoryWriteResult } from '../memory/write-types.js';

/** The record the app's address serves after the write: whose namespace, which version, and whether it is this write. */
export interface AgentFaceServed { owner_gaii: string; version: number; this_write: boolean }

/** What the face write answers: the shared write's result with the file and what the address serves, or a refusal of the face itself. */
export type AgentFaceWriteResult = (MemoryWriteResult & { filename: string; served?: AgentFaceServed | null })
  | { ok: false; status: 400 | 403 | 404; code: 'INVALID_INPUT' | 'FORBIDDEN' | 'NOT_FOUND'; message: string };

/**
 * Write the face of one of `ownerName`'s apps into `ownerName`'s own namespace, replacing the one
 * there. `name` is the app's name or its file name (services/app-record/app-ref.ts). The caller is the
 * owner or one of the owner's agents; the door has checked that. Refuses an ecosystem app, a
 * federated session, an unknown app and an empty or oversized face before anything is written.
 */
export async function writeAgentFace(
  deps: MemoryWriteFanout,
  caller: Omit<MemoryWriteCaller, 'targetGaii'>,
  ownerName: string,
  name: string,
  markdown: unknown,
  provenance: { declared?: MemoryWriteInput['declaredProvenance']; declaredId?: string },
  pipeline: string,
): Promise<AgentFaceWriteResult> {
  // An ecosystem app writes into its own namespace and never the owner's (utils/gaii.ts), and a
  // session minted for another node's principal is not the owner's either.
  if (caller.roles.includes('ecosystem') || caller.federated) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'The app owner or one of the owner\'s agents writes the app\'s description for AIs.' };
  }
  const filename = await resolveAppFilename(deps.storage, { ownerName }, name);
  if (!(await deps.storage.getAppByOwnerName(ownerName, filename))) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `You have no app "${name}". Publish it first; the description for AIs describes a published app.` };
  }
  if (typeof markdown !== 'string' || !markdown.trim()) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'markdown is required: the app\'s whole description for AIs as one markdown document.' };
  }
  const bytes = Buffer.byteLength(markdown, 'utf8');
  if (bytes > AGENT_FACE_MAX_BYTES) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: `The app's description for AIs is ${bytes} bytes; at most ${AGENT_FACE_MAX_BYTES} are served. Say what the app does and leave its records out.` };
  }
  const key = agentFaceKey(filename);
  const written = await writeMemoryRecord(deps, { ...caller, targetGaii: `${ownerName}@${deps.config.nodeId}` }, {
    // A public record asks the node's publish gate, as every public write does.
    gatePublic: true,
    key,
    value: markdown,
    visibility: 'public',
    ttlHours: null,
    declaredProvenanceId: provenance.declaredId,
    declaredProvenance: provenance.declared,
    pipeline,
    ownerScoped: true,
  });
  if (!written.ok) return { ...written, filename };
  // Read back what the address reads, so the answer says what an AI opening the app now gets.
  const served = await getOwnerScopePublicMemory(deps.storage, deps.config.nodeId, ownerName, key, deps.config);
  return {
    ...written, filename,
    served: served ? {
      owner_gaii: served.ownerGaii, version: served.version,
      this_write: served.ownerGaii === written.record.ownerGaii && served.version === written.record.version,
    } : null,
  };
}

/** The answer face_set gives on every door, from a write that succeeded. */
export function faceSetAnswer(out: Extract<AgentFaceWriteResult, { ok: true }>): Record<string, unknown> {
  const served = out.served ?? null;
  const elsewhere = served
    ? `the description that is version ${served.version} under ${served.owner_gaii}`
    : 'its converted page, because no description it may serve exists';
  return {
    filename: out.filename, key: out.record.key, version: out.record.version, visibility: out.record.visibility,
    owner_gaii: out.record.ownerGaii,
    served,
    ...(out.publishRequest ? { publish_request: out.publishRequest } : {}),
    note: out.publishRequest
      ? `Stored in the owner's record and waiting for the owner to allow it public; until then the app's address serves ${elsewhere}.`
      : served?.this_write
        ? `Stored in the owner's record (version ${out.record.version}). An AI that opens the app's address now reads this description. Write it again when the app changes what it does.`
        : `Stored in the owner's record (version ${out.record.version}), but the app's address serves ${elsewhere}. Read it with aimeat_memory_read { key: "${out.record.key}", owner_scope: true }.`,
  };
}
