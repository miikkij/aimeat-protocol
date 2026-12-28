/**
 * @file src/services/config/internal/schema-content-defaults.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows for the content starting levels (config/content-defaults.ts, plan
 *   doc-mvcn6c7e4e5q V5): the level content gets when its caller names none. Spread into the
 *   visibility rows (config-schema-visibility.ts), so they stand in the Config tab's Visibility
 *   section; config-schema.ts is at the line ceiling.
 * @structure CONTENT_DEFAULT_CONFIG_FIELDS
 * @usage import { CONTENT_DEFAULT_CONFIG_FIELDS } from './schema-content-defaults.js';
 * @version-history
 *   2026-12-28 — visibility.hide_accounts_from_strangers (security review portion 87).
 *   2026-12-26 — visibility.room_default and visibility.presence_default (consumer accounts phase 4).
 *   2026-12-25 — visibility.hide_unlisted_agents (consumer accounts phase 1, row 7).
 *   v1.2.0 — 2026-11-07 — csm.default_visibility: who may read a CSM registered without a visibility.
 *     Its own section, csm, on the Config tab (public/views/admin/config-tab.js DOMAINS).
 *   v1.1.0 — 2026-10-18 — visibility.app_upload_default says it is the level an asset-library upload asks for with 'default'.
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V5.1-V5.6, V5.8).
 */
import { CONTENT_DEFAULT_VALUES, type ContentDefaultsConfig } from '../../../config/content-defaults.js';
import type { ConfigFieldShape } from '../field-def.js';
import { oneOf } from '../schema-validators.js';

const V = CONTENT_DEFAULT_VALUES;
const choice = (values: readonly string[]) => ({ ...oneOf(...values), range: values.join('|') });
const WINS = 'A level the writer names always wins; this is only the level when none is named.';

export const CONTENT_DEFAULT_CONFIG_FIELDS: ConfigFieldShape<keyof ContentDefaultsConfig>[] = [
  { key: 'defaultMemoryVisibility', dotPath: 'visibility.memory_default', envVar: 'AIMEAT_DEFAULT_MEMORY_VISIBILITY', type: 'string', ...choice(V.memory), immutable: false, description: `Who may read a record that is saved without saying who may. private: only the account it belongs to. owner: the account and all of its agents. members: everyone signed in here. ${WINS}` },
  { key: 'defaultFileVisibility', dotPath: 'visibility.file_default', envVar: 'AIMEAT_DEFAULT_FILE_VISIBILITY', type: 'string', ...choice(V.file), immutable: false, description: `Who may read a file that a person or an agent uploads without saying who may. private: only the account it belongs to. owner: the account and all of its agents. members: everyone signed in here. ${WINS}` },
  { key: 'defaultAppUploadVisibility', dotPath: 'visibility.app_upload_default', envVar: 'AIMEAT_DEFAULT_APP_UPLOAD_VISIBILITY', type: 'string', ...choice(V.appUpload), immutable: false, description: `Who may read a file that an app uploads through the asset library without saying who may, such as a game's pictures and sounds (the upload asks for the level set here). public: anyone, so every player sees them. private, owner or members: as for other files. An upload that asks for nothing gets the file level above. ${WINS}` },
  { key: 'defaultBoardVisibility', dotPath: 'visibility.board_default', envVar: 'AIMEAT_DEFAULT_BOARD_VISIBILITY', type: 'string', ...choice(V.board), immutable: false, description: `Who may read a board that is created without saying who may. public: anyone. private: only its owner. ${WINS}` },
  { key: 'defaultOrganismVisibility', dotPath: 'visibility.organism_default', envVar: 'AIMEAT_DEFAULT_ORGANISM_VISIBILITY', type: 'string', ...choice(V.organism), immutable: false, description: `Who may find an organism that is created without saying who may. public: anyone, and it is in the public list. listed: it is in the list, its content is for members. private: only its members know it. ${WINS}` },
  { key: 'defaultShareAccess', dotPath: 'visibility.share_access_default', envVar: 'AIMEAT_DEFAULT_SHARE_ACCESS', type: 'string', ...choice(V.share), immutable: false, description: `Who may open a workspace the first time it is shared without saying who may. open: anyone with the link. account: anyone signed in here. organism: only the members of the workspace's organism. ${WINS}` },
  { key: 'defaultDatapackageVisibility', dotPath: 'visibility.datapackage_default', envVar: 'AIMEAT_DEFAULT_DATAPACKAGE_VISIBILITY', type: 'string', ...choice(V.datapackage), immutable: false, description: `Who may read a data package that is published without saying who may. public: anyone, and it is in the catalogue. members: everyone signed in here. private: only the account it belongs to. ${WINS}` },
  { key: 'defaultAgentListed', dotPath: 'visibility.agent_listed_default', envVar: 'AIMEAT_DEFAULT_AGENT_LISTED', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'A new agent is shown in the public list of agents. Off: a new agent is in no public list, and its owner still sees it. Agents that already exist keep what they have' },
  { key: 'hideUnlistedAgents', dotPath: 'visibility.hide_unlisted_agents', envVar: 'AIMEAT_HIDE_UNLISTED_AGENTS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'An agent that is not in the public list of agents is also hidden from strangers. Off: anyone who knows the agent\'s address can read its public card. On: the address answers a stranger as if the agent did not exist. Its owner, their contacts, the members of an organism they are in and buyers of its published offers still reach it' },
  { key: 'hideAccountsFromStrangers', dotPath: 'visibility.hide_accounts_from_strangers', envVar: 'AIMEAT_HIDE_ACCOUNTS_FROM_STRANGERS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'An account is hidden from strangers until its holder makes something public. Off: anyone who knows an account name can read its public profile. On: the profile answers a stranger as if nobody had the name. The person, their agents, their contacts, the members of an organism they are in and the operator still read it, and everyone does once the account has an app, a page, an agent or a place in the member list that is open to everyone' },
  { key: 'csmDefaultVisibility', dotPath: 'csm.default_visibility', envVar: 'AIMEAT_CSM_DEFAULT_VISIBILITY', type: 'string', ...choice(V.csm), immutable: false, description: `Who may read a new data description (CSM): the shape and rules of the data an outside program sends here. public: anyone, without signing in, so the program's author can read what to send. members: everyone signed in here. private: only the account that made it, and its agents and apps. The owner changes it per description, also to the members of one organism. Descriptions that already exist keep what they have. ${WINS}` },
  { key: 'realtimeRoomDefault', dotPath: 'visibility.room_default', envVar: 'AIMEAT_REALTIME_ROOM_DEFAULT', type: 'string', ...choice(V.room), immutable: false, description: `Whether a new live room (a multiplayer game, a shared drawing) is in the public list of rooms. public: anyone sees it in the list. private: it is in no list, and whoever has its address still joins it. ${WINS}` },
  { key: 'presenceDefault', dotPath: 'visibility.presence_default', envVar: 'AIMEAT_PRESENCE_DEFAULT', type: 'string', ...choice(V.presence), immutable: false, description: 'Who sees when a person is online, while the person has not chosen it themselves. everyone: every account signed in here. contacts: only the person\'s contacts. nobody: nobody. The person changes it on their own account and that choice always wins; accounts that have not chosen follow this setting at once' },
];
