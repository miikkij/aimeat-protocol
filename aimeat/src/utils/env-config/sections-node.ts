/**
 * @file src/utils/env-config/sections-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Node identity, storage, security, modes, economy, features, quota config sections. Extracted from src/utils/env-config.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — AIMEAT_NODE_MODE (consumer accounts phase 4).
 *   v1.0.4 — 2026-12-26 — The admin password prints as ****, and the database address through maskDbUrl
 *     (security review portion 77, F-71bbe41e9b, F-b8b0ff8c9d).
 *   v1.0.3 — 2026-12-23 — A secret entry gives its unset words and its partial form only; formatConfig
 *     masks by the setting's row (security review portion 50, C7).
 *   v1.0.2 — 2026-10-16 — AIMEAT_BURN_RATE states its default as the loader prints it (QA audit D8-04).
 *   v1.0.1 — 2026-10-14 — AIMEAT_OTK_GRACE_MS removed with the connectivity-key routes.
 *   v1.0.0 — 2026-07-13 — Extracted from env-config.ts (max-file-lines)
 */

import type { AimeatConfig } from '../../config.js';
import type { ConfigSection } from './shared.js';
import { maskDbUrl } from '../db-url-mask.js';

export function nodeSections(config: AimeatConfig): ConfigSection[] {
  return [
    {
      title: 'Node Identity',
      entries: [
        {
          envVar: 'AIMEAT_NODE_ID',
          description: 'Unique name for this node on the network',
          value: config.nodeId,
          defaultVal: 'aimeat-local-001-dev',
        },
        {
          envVar: 'AIMEAT_NODE_TYPE',
          description: 'Node role: full (all features), relay (forward only), mirror (read-only)',
          value: config.nodeType,
          defaultVal: 'full',
        },
        {
          envVar: 'AIMEAT_NODE_MODE',
          description: 'What kind of place this node is: standard, or consumer (accounts sold to people who do not know each other: new content starts private, nobody registers by themselves)',
          value: config.nodeMode,
          defaultVal: 'standard',
        },
        {
          envVar: 'AIMEAT_BASE_URL',
          description: 'Public URL where this node is reachable',
          value: config.baseUrl,
          defaultVal: 'http://localhost:<port>',
        },
        {
          envVar: 'AIMEAT_PORT',
          description: 'HTTP port the server listens on',
          value: String(config.port),
          defaultVal: '40050',
        },
      ],
    },
    {
      title: 'Storage',
      entries: [
        {
          envVar: 'AIMEAT_STORAGE',
          description: 'Storage backend (memory | sqlite | postgres-kysely)',
          value: config.storageProvider,
          defaultVal: 'memory',
        },
        {
          envVar: 'AIMEAT_SQLITE_PATH',
          description: 'SQLite database file path (when sqlite)',
          value: config.storageProvider === 'sqlite' ? config.sqlitePath : '(n/a — not using sqlite)',
          defaultVal: './data/aimeat.db',
        },
        {
          envVar: 'DATABASE_URL',
          description: 'PostgreSQL connection URL (when postgres-kysely)',
          value: config.storageProvider === 'postgres-kysely'
            ? `(not set — required for ${config.storageProvider})`
            : '(n/a — not using postgres-kysely)',
          defaultVal: '(none)',
          masked: config.storageProvider === 'postgres-kysely' ? maskDbUrl(config.dbUrl ?? '') : '(n/a — not using postgres-kysely)',
        },
      ],
    },
    {
      title: 'Security',
      entries: [
        {
          envVar: 'AIMEAT_ADMIN_PASSWORD',
          description: 'Password for the operator admin panel',
          value: '(auto-generated on startup)',
          defaultVal: '(auto-generated)',
        },
        {
          envVar: 'AIMEAT_JWT_TTL',
          description: 'Legacy / agent JWT lifetime (in seconds)',
          value: String(config.jwtTtlSeconds),
          defaultVal: '3600',
        },
        {
          envVar: 'AIMEAT_ACCESS_TTL',
          description: 'Owner access-token (JWT) lifetime (in seconds)',
          value: String(config.accessTtlSeconds),
          defaultVal: '900',
        },
        {
          envVar: 'AIMEAT_REFRESH_IDLE_DAYS',
          description: 'Owner refresh-cookie idle window (in days)',
          value: String(config.refreshIdleDays),
          defaultVal: '30',
        },
        {
          envVar: 'AIMEAT_REFRESH_ABSOLUTE_DAYS',
          description: 'Owner refresh-cookie hard cap (in days)',
          value: String(config.refreshAbsoluteDays),
          defaultVal: '90',
        },
        {
          envVar: 'AIMEAT_REFRESH_GRACE_MS',
          description: 'Refresh-rotation grace window (in milliseconds)',
          value: String(config.refreshGraceMs),
          defaultVal: '60000',
        },
      ],
    },
    {
      title: 'Modes',
      entries: [
        {
          envVar: 'AIMEAT_DEV_MODE',
          description: 'Developer mode — localhost webhooks, credential reset preserves data',
          value: config.devMode ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_TEST_MODE',
          description: 'Test mode — re-registration wipes account (E2E test isolation)',
          value: config.testMode ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_ANONYMOUS',
          description: 'Anonymous mode — anyone can use the node without registering',
          value: config.anonymousMode ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_SCREENSHOT_AUTO',
          description: 'Auto-generate app thumbnails for apps with none (needs a headless browser)',
          value: config.screenshotAutoCapture ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_SCREENSHOT_INTERVAL_MIN',
          description: 'Minutes between auto-screenshot scans',
          value: String(config.screenshotIntervalMin),
          defaultVal: '15',
        },
        {
          envVar: 'AIMEAT_SCREENSHOT_SETTLE_MS',
          description: 'Ms to wait after page load before capturing (lets late-rendering apps finish)',
          value: String(config.screenshotSettleMs),
          defaultVal: '6000',
        },
        {
          envVar: 'AIMEAT_CORS_ALLOWED_ORIGINS',
          description: 'Allowed CORS origins (comma-separated, or * for all)',
          value: config.corsAllowedOrigins.join(', '),
          defaultVal: '*',
        },
      ],
    },
    {
      title: 'Morsel Pacing (a pacer, not money)',
      entries: [
        {
          envVar: 'AIMEAT_WELCOME_BONUS',
          description: 'Morsels given to new users when they register',
          value: String(config.welcomeBonus),
          defaultVal: '100',
        },
        {
          envVar: 'AIMEAT_DAILY_ALLOWANCE',
          description: 'Morsels given to each user every day',
          value: String(config.dailyAllowance),
          defaultVal: '50',
        },
        {
          envVar: 'AIMEAT_DAILY_ALLOWANCE_CAP',
          description: 'Maximum morsels a user can accumulate from daily allowances',
          value: String(config.dailyAllowanceCap),
          defaultVal: '500',
        },
        {
          envVar: 'AIMEAT_BURN_RATE',
          description: 'Fraction of morsels destroyed per transaction (0 to 1)',
          value: String(config.burnRate),
          defaultVal: '0.1',
        },
        {
          envVar: 'AIMEAT_MAX_OPERATOR_MINT_PER_DAY',
          description: 'Maximum morsels the operator can create per day',
          value: String(config.maxOperatorMintPerDay),
          defaultVal: '10000',
        },
        {
          envVar: 'AIMEAT_BOARD_POST_BASE_COST',
          description: 'Base pacing in morsels to post on a board',
          value: String(config.boardPostBaseCost),
          defaultVal: '5',
        },
        {
          envVar: 'AIMEAT_BOARD_POST_COST_PER_KB',
          description: 'Additional morsels per KB of board post content',
          value: String(config.boardPostCostPerKb),
          defaultVal: '2',
        },
      ],
    },
    {
      title: 'Features',
      entries: [
        {
          envVar: 'AIMEAT_EXTENDED_FEATURES',
          description: 'Enable boards, federation, storage, and validation features',
          value: config.extendedFeaturesEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_PERSONAL_NODES_ENABLED',
          description: 'Allow users to connect personal nodes via WebSocket tunnel',
          value: config.personalNodesEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_EXTENSIONS_ENABLED',
          description: 'Enable sandboxed extension system',
          value: config.extensionsEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
      ],
    },
    {
      title: 'Quotas & Limits',
      entries: [
        {
          envVar: 'AIMEAT_MEMORY_QUOTA_MB',
          description: 'Maximum memory storage per user (MB)',
          value: String(config.memoryQuotaMb),
          defaultVal: '10',
        },
        {
          envVar: 'AIMEAT_MEMORY_MAX_VALUE_SIZE_KB',
          description: 'Maximum single memory value size (KB)',
          value: String(config.memoryMaxValueSizeKb),
          defaultVal: '1024',
        },
        {
          envVar: 'AIMEAT_MEMORY_MAX_KEYS',
          description: 'Maximum memory keys per agent',
          value: String(config.memoryMaxKeysPerAgent),
          defaultVal: '1000',
        },
        {
          envVar: 'AIMEAT_STORAGE_QUOTA_MB',
          description: 'Maximum file storage per user (MB)',
          value: String(config.storageQuotaMb),
          defaultVal: '100',
        },
        {
          envVar: 'AIMEAT_STORAGE_MAX_FILE_SIZE_MB',
          description: 'Maximum single file upload size (MB)',
          value: String(config.storageMaxFileSizeMb),
          defaultVal: '50',
        },
        {
          envVar: 'AIMEAT_TABLE_FILE_MAX_MB',
          description: 'Largest Excel, CSV or JSON file read as a table (MB)',
          value: String(config.tableFileMaxMb),
          defaultVal: '50',
        },
        {
          envVar: 'AIMEAT_TABLE_FILE_MAX_ROWS',
          description: 'Most rows read from one Excel sheet',
          value: String(config.tableFileMaxRows),
          defaultVal: '50000',
        },
        {
          envVar: 'AIMEAT_MAX_ACTIONS_PER_AGENT',
          description: 'Maximum action definitions per agent',
          value: String(config.maxActionsPerAgent),
          defaultVal: '20',
        },
        {
          envVar: 'AIMEAT_APP_MAX_SIZE_MB',
          description: 'Maximum app file upload size (MB)',
          value: String(config.appMaxSizeMb),
          defaultVal: '5',
        },
        {
          envVar: 'AIMEAT_AGENT_PORTING_FEE',
          description: 'Morsels charged for agent porting',
          value: String(config.agentPortingFeeMorsels),
          defaultVal: '50',
        },
      ],
    },
  ];
}
