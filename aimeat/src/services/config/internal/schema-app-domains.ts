/**
 * @file src/services/config/internal/schema-app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows for an app on its own domain (config/app-domains.ts). Its own file
 *   because schema.ts is near the line ceiling; spread into the schema beside the visibility rows.
 * @structure APP_DOMAINS_CONFIG_FIELDS
 * @usage import { APP_DOMAINS_CONFIG_FIELDS } from './schema-app-domains.js';
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import { isIP } from 'node:net';
import type { AppDomainsConfig } from '../../../config/app-domains.js';
import type { ConfigFieldShape } from '../field-def.js';
import { oneOf } from '../schema-validators.js';

/** A list of addresses of one IP family; empty is allowed (no record of that kind is shown). */
const ipList = (family: 4 | 6) => (v: unknown) =>
  Array.isArray(v) && v.every(s => typeof s === 'string' && isIP(s.trim()) === family);

const hostName = (v: unknown) =>
  typeof v === 'string' && (v === '' || /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i.test(v));

export const APP_DOMAINS_CONFIG_FIELDS: ConfigFieldShape<keyof AppDomainsConfig>[] = [
  { key: 'appDomainsPolicy', dotPath: 'app_domains.policy', envVar: 'AIMEAT_APP_DOMAINS', type: 'string', ...oneOf('auto', 'self', 'operator', 'off'), immutable: false, description: 'Who may give an app an address of its own (a domain the owner holds, such as calendar.example.com). self: the owner adds it and the operators are told. operator: the owner asks with a reason and an end date, and an operator approves; an owner the operators trust to open apps to the internet adds it directly. off: nobody adds one, and the addresses already live keep working until removed. auto (default): self on a node that shows its content to everyone, operator on one that shows it only to signed-in accounts', range: 'auto|self|operator|off' },
  { key: 'appDomainsMaxPerApp', dotPath: 'app_domains.max_per_app', envVar: 'AIMEAT_APP_DOMAINS_MAX_PER_APP', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 50, immutable: false, description: 'The most addresses of its own one app may have', range: '1-50' },
  { key: 'appDomainsMaxPerOwner', dotPath: 'app_domains.max_per_owner', envVar: 'AIMEAT_APP_DOMAINS_MAX_PER_OWNER', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1000, immutable: false, description: 'The most addresses one person may give their apps in all', range: '1-1000' },
  { key: 'appDomainsIpv4', dotPath: 'app_domains.ipv4', envVar: 'AIMEAT_APP_DOMAINS_IPV4', type: 'object', list: true, validate: ipList(4), immutable: false, description: 'The IPv4 addresses of the server that answers apps\' own addresses, one per line (comma-separated in the environment). An owner\'s A record names these, and the node checks that it does. The deployment guide\'s section "Apps on their own domains" sets up the web server for them' },
  { key: 'appDomainsIpv6', dotPath: 'app_domains.ipv6', envVar: 'AIMEAT_APP_DOMAINS_IPV6', type: 'object', list: true, validate: ipList(6), immutable: false, description: 'The IPv6 addresses of that server, one per line. An owner\'s AAAA record names these. Empty: the owner is asked for no AAAA record' },
  { key: 'appDomainsCnameTarget', dotPath: 'app_domains.cname_target', envVar: 'AIMEAT_APP_DOMAINS_CNAME_TARGET', type: 'string', validate: hostName, immutable: false, description: 'The name an owner\'s CNAME record points at, for an address under their own domain (calendar.example.com). It must resolve to the addresses above. Empty: the owner is asked for A and AAAA records only' },
  { key: 'appDomainsTaskToken', dotPath: 'app_domains.task_token', envVar: 'AIMEAT_APP_DOMAINS_TASK_TOKEN', type: 'string', validate: v => typeof v === 'string' && (v === '' || (v as string).length >= 32), immutable: true, adminDisplay: 'configured', description: 'The token the server\'s certificate task signs in with (at least 32 characters; secret). Set the same value in the task\'s environment. Empty: no certificate is fetched for any address' },
  { key: 'appDomainsDnsFake', dotPath: 'app_domains.dns_fake', envVar: 'AIMEAT_APP_DOMAINS_DNS_FAKE', type: 'string', validate: v => typeof v === 'string' && (v as string).length <= 1024, immutable: true, description: 'Test nodes only: a JSON file the address check reads in place of DNS. Empty everywhere else' },
];
