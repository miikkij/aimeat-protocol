/**
 * @file src/config/content-defaults.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's starting levels for content (plan doc-mvcn6c7e4e5q, V5): the level a
 *   record, a file, a board, an organism, a workspace share, a data package and an agent's directory
 *   listing get when the caller does not name one. A level the caller names always wins.
 *
 *   THE CODE DEFAULT OF EVERY SETTING IS TODAY'S BEHAVIOUR (decision 11.2), so a running node changes
 *   nothing until its operator decides. `.env.example` names the recommended value of each, and
 *   `aimeat init` writes those for a new node (cli/init-wizard/steps-core.ts).
 *
 *   A default is computed BEFORE the publish gate (services/publishing/publish-gate.ts) is asked, so a default
 *   of public for an agent's write without publish:public is a raise to public and asks the owner,
 *   exactly as an explicit public does.
 *
 *   Not settings here: an extension's ext: memory stays public unless the write says otherwise
 *   (decision 11.4), and the exchange market stays public (decision 11.6).
 *
 *   Its own file because config.ts is at the line ceiling; spread into the config through
 *   visibilityDefaults() (config/visibility.ts). It imports nothing. The doors read the values
 *   through services/content-defaults.ts.
 * @structure ContentDefaultsConfig · contentDefaults(env) · CONTENT_DEFAULT_VALUES
 * @usage
 *   import { contentDefaults } from './content-defaults.js';
 *   const config = { ...contentDefaults(), ... };
 * @version-history
 *   2026-12-28 — hideAccountsFromStrangers (visibility.hide_accounts_from_strangers), default off (security
 *     review portion 87).
 *   2026-12-26 — realtimeRoomDefault and presenceDefault, both at today's behaviour (consumer accounts phase 4).
 *   2026-12-25 — hideUnlistedAgents (visibility.hide_unlisted_agents), default off (consumer accounts phase 1, row 7).
 *   v1.2.0 — 2026-11-07 — csmDefaultVisibility (csm.default_visibility): who may read a CSM registered
 *     without a visibility. Code default public, what GET /v1/csm answered for every CSM before.
 *   v1.1.0 — 2026-10-18 — defaultAppUploadVisibility answers only `visibility: 'default'`; an upload with no visibility keeps the file default for every caller.
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V5.1-V5.6, V5.8).
 */

/** The accepted values of each setting, one list per setting, read by the config rows too. */
export const CONTENT_DEFAULT_VALUES = {
  memory: ['private', 'owner', 'members'],
  file: ['private', 'owner', 'members'],
  appUpload: ['public', 'private', 'owner', 'members'],
  board: ['public', 'private'],
  organism: ['public', 'listed', 'private'],
  share: ['open', 'account', 'organism'],
  datapackage: ['public', 'members', 'private'],
  csm: ['public', 'members', 'private'],
  room: ['public', 'private'],
  presence: ['everyone', 'contacts', 'nobody'],
} as const;

export type DefaultMemoryVisibility = typeof CONTENT_DEFAULT_VALUES.memory[number];
export type DefaultFileVisibility = typeof CONTENT_DEFAULT_VALUES.file[number];
export type DefaultAppUploadVisibility = typeof CONTENT_DEFAULT_VALUES.appUpload[number];
export type DefaultBoardVisibility = typeof CONTENT_DEFAULT_VALUES.board[number];
export type DefaultOrganismVisibility = typeof CONTENT_DEFAULT_VALUES.organism[number];
export type DefaultShareAccess = typeof CONTENT_DEFAULT_VALUES.share[number];
export type DefaultDatapackageVisibility = typeof CONTENT_DEFAULT_VALUES.datapackage[number];
export type DefaultCsmVisibility = typeof CONTENT_DEFAULT_VALUES.csm[number];
export type DefaultRoomVisibility = typeof CONTENT_DEFAULT_VALUES.room[number];
export type DefaultPresence = typeof CONTENT_DEFAULT_VALUES.presence[number];

export interface ContentDefaultsConfig {
  /** A memory record written without a visibility (POST/PATCH /v1/memory, bulk, aimeat_memory_write). Code default private. */
  defaultMemoryVisibility: DefaultMemoryVisibility;
  /**
   * A stored file uploaded without a visibility, by any caller, and one uploaded with
   * `visibility: 'default'` by anyone but an app grant. Code default private.
   */
  defaultFileVisibility: DefaultFileVisibility;
  /**
   * A stored file an app grant uploads with `visibility: 'default'`, the word AIMEAT.assets.upload
   * sends when the app names none. Code default public: the library sent 'public' itself until V5.2,
   * and an asset a player cannot read draws nothing.
   */
  defaultAppUploadVisibility: DefaultAppUploadVisibility;
  /** A board created without a visibility. Code default public, what AIMEAT.social.createBoard sent. */
  defaultBoardVisibility: DefaultBoardVisibility;
  /** An organism created without a visibility (and with no shape that names one). Code default public. */
  defaultOrganismVisibility: DefaultOrganismVisibility;
  /** A workspace share made for the first time without `access`. Code default open. */
  defaultShareAccess: DefaultShareAccess;
  /** A data package version published without a visibility. Code default public. */
  defaultDatapackageVisibility: DefaultDatapackageVisibility;
  /** A new agent appears in the public agent directory (no `unlisted` tag). Code default true. */
  defaultAgentListed: boolean;
  /**
   * An agent tagged `unlisted` answers a caller who has no relation to it as an agent that does not
   * exist (services/known/agent.ts). Code default false: its address answers whoever has it.
   */
  hideUnlistedAgents: boolean;
  /**
   * An account with nothing public answers a caller who has no relation to it as a name nobody has
   * (services/known/account.ts). Code default false: its public profile answers whoever has the name.
   */
  hideAccountsFromStrangers: boolean;
  /**
   * A CSM registered with POST /v1/csm without a visibility. Code default public: a writer reads the
   * shape it must send without signing in, which is what every CSM answered before 2026-11-07.
   */
  csmDefaultVisibility: DefaultCsmVisibility;
  /**
   * A live room made without `is_public`. Code default public: the room is in GET /v1/realtime/rooms.
   * A private room is in no list; whoever has its id still reads its facts and joins.
   */
  realtimeRoomDefault: DefaultRoomVisibility;
  /**
   * Who sees when a person is online, while the person has not chosen. Code default everyone (every
   * account signed in here). The person's own choice on the presence page always wins.
   */
  presenceDefault: DefaultPresence;
}

function pick<T extends string>(values: readonly T[], raw: string | undefined, fallback: T): T {
  return raw !== undefined && (values as readonly string[]).includes(raw) ? raw as T : fallback;
}

export function contentDefaults(env: NodeJS.ProcessEnv = process.env): ContentDefaultsConfig {
  const v = CONTENT_DEFAULT_VALUES;
  return {
    defaultMemoryVisibility: pick(v.memory, env.AIMEAT_DEFAULT_MEMORY_VISIBILITY, 'private'),
    defaultFileVisibility: pick(v.file, env.AIMEAT_DEFAULT_FILE_VISIBILITY, 'private'),
    defaultAppUploadVisibility: pick(v.appUpload, env.AIMEAT_DEFAULT_APP_UPLOAD_VISIBILITY, 'public'),
    defaultBoardVisibility: pick(v.board, env.AIMEAT_DEFAULT_BOARD_VISIBILITY, 'public'),
    defaultOrganismVisibility: pick(v.organism, env.AIMEAT_DEFAULT_ORGANISM_VISIBILITY, 'public'),
    defaultShareAccess: pick(v.share, env.AIMEAT_DEFAULT_SHARE_ACCESS, 'open'),
    defaultDatapackageVisibility: pick(v.datapackage, env.AIMEAT_DEFAULT_DATAPACKAGE_VISIBILITY, 'public'),
    defaultAgentListed: env.AIMEAT_DEFAULT_AGENT_LISTED !== 'false',
    hideUnlistedAgents: env.AIMEAT_HIDE_UNLISTED_AGENTS === 'true',
    hideAccountsFromStrangers: env.AIMEAT_HIDE_ACCOUNTS_FROM_STRANGERS === 'true',
    csmDefaultVisibility: pick(v.csm, env.AIMEAT_CSM_DEFAULT_VISIBILITY, 'public'),
    realtimeRoomDefault: pick(v.room, env.AIMEAT_REALTIME_ROOM_DEFAULT, 'public'),
    presenceDefault: pick(v.presence, env.AIMEAT_PRESENCE_DEFAULT, 'everyone'),
  };
}
