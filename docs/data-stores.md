# Data stores

<!-- Written by `pnpm build:data-stores` from aimeat/security/data-stores.json and the lists it names. Do not edit it by hand. -->

Every table an AIMEAT node keeps, whose it is, and what happens to it when a person erases their account,
exports their data, moves to another server or is restored from a backup. For an operator who answers for
people's data, and for a developer who adds a table. What the node promises is in [data-ownership.md](data-ownership.md).

## How to read it

- **Erasure** says what `DELETE /v1/owners/{name}` does with the row. A pseudonym (`erased:<hash>`) takes the place of the name when the row is somebody else's record too, or when the law keeps it.
- **Export** names the sections of the account export (`GET /v1/owners/{name}/export`).
- **Restore of one account** says whether an operator who restores one account from a backup gets the row back.
- **Move.** A move to another server carries what the table "What a move carries" lists. Everything else stays at the old server.
- **Restore of the whole server.** Every table comes back as it was in the backup, with two exceptions. An account erased after the backup is erased again. In the tables marked *right*, a permission or a sign-in that ended after the backup stays ended.

`pnpm check:data-stores` refuses a new table, a new column that can name a person and a new reserved memory key that this register does not answer for. `test/unit/data-stores.test.ts` erases a real account on both databases and compares every column with what is said here.

## What belongs to one person

These rows are one account's own, or its agents' and apps'.

| Table | What it holds | Erasure | Export | Restore of one account |
|---|---|---|---|---|
| `AccountEvent` | Events of an account, such as a sign-in or a changed setting. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `actorGaii`. | Yes: `account_events` | No. The server's own record of what happened, or a count of it. |
| `AccountEventArchive` | Older account events, moved from AccountEvent. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `actorGaii`. | Yes: `account_events` | No. The server's own record of what happened, or a count of it. |
| `AccountSchemaLock` | A structure the person set on their own records. | The row is deleted when the person is in `account`. | Yes: `structure_locks` | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `Action` | Work an agent offers. | The row is deleted when the person is in `providerGaii`. | Yes: `actions_published`, `ecosystem_app_data` | No. A setting or an address a program works by. The person sets it again. |
| `Agent` (*right*) | The person's AI agents, their keys and permissions. | The row is deleted when the person is in `owner`. In other people's rows a pseudonym takes the place of the name in `stoppedBy`. The name is taken out of `registeredBy`. | Yes: `agents` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `AgentActivity` | What an agent did, counted by day. | The row is deleted when the person is in `agentGaii`. | Yes: `agents.activity` | No. The server's own record of what happened, or a count of it. |
| `AgentDirective` | The instructions the person gave an agent. | The row is deleted when the person is in `agentGaii`. | Yes: `agents.directives` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `AgentEnrolmentGrant` (*right*) | A one-time permission for an agent to join the account. | The row is deleted when the person is in `owner`, `createdBy`. | No. A credential: it never leaves the node. The cascade takes the ones the person opened as the operator, for another account's agents. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `AgentMessage` | Messages to and from the person's agents. | The row is deleted when the person is in `agentGaii`. In other people's rows a pseudonym takes the place of the name in `senderGaii`. | Yes: `agents.messages` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `AgentOnboarding` | How far an agent's first steps are. | The row is deleted when the person is in `agentGaii`. | Yes: `agents.onboarding` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `AgentTask` | Work given to the person's agents. | The row is deleted when the person is in `agentGaii`. | Yes: `agent_tasks` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `AgentTaskEvent` | What happened in a task. | The row is deleted with AgentTask. | Yes: `agent_tasks` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `AgentUsageDaily` | AI use of an agent by day. | The row is deleted when the person is in `agentGaii`, `ownerGhii`. | Yes: `ai_usage_daily` | No. The server's own record of what happened, or a count of it. |
| `AgentUsageEvent` | One AI call of an agent, with its cost. | The row is deleted when the person is in `agentGaii`, `ownerGhii`. The name stays in `consumerGhii`: the row is the usage of the account that pays; the other account it names is the receiver, by a recorded decision. | Yes: `ai_usage_events` | No. The server's own record of what happened, or a count of it. |
| `AgentUsageEventArchive` | Older AI calls, moved from AgentUsageEvent. | The row is deleted when the person is in `agentGaii`, `ownerGhii`. The name stays in `consumerGhii`: the same as in AgentUsageEvent. | Yes: `ai_usage_events` | No. The server's own record of what happened, or a count of it. |
| `AgentV2Message` | A message of the agent interface, version 2. | The row is deleted when the person is in `owner`. | Yes: `agent_v2_messages` | No |
| `AgentV2PushConfig` (*right*) | Where an agent asked to be told about its tasks. | The row is deleted when the person is in `owner`. | Yes: `agent_v2_push_configs` | No |
| `AgentV2Task` | A task of the agent interface, version 2. | The row is deleted when the person is in `owner`. | Yes: `agent_v2_tasks` | No |
| `AiDecision` | A decision an AI made and its review. | The row is deleted when the person is in `ownerGhii`, `principal`. | Yes: `ai_decisions` | No. The server's own record of what happened, or a count of it. |
| `AiProvenance` | Which model and which identity made a piece of content. It answers who made content that outlives the account. | A pseudonym takes the place of the name in `ownerGhii`, `principal`. | Yes: `ai_provenance` | No |
| `App` | A published app and its versions. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `operatorHiddenBy`, `operatorSeoBlockedBy`. | Yes: `published_apps` | Yes |
| `AppDomain` | An own internet address of an app. | The row is deleted when the person is in `ownerGhii`. | Yes: `app_domains` | No |
| `AppDownload` | How many times an app was downloaded. | `ownerGaii`: the count is deleted with its app. | Yes: `published_apps` | No |
| `AppDraft` | An app the person has not published. | The row is deleted when the person is in `ownerGaii`. | Yes: `app_spaces`, `app_drafts` | Yes |
| `Appeal` | An appeal against a decision about content. | The row is deleted when the person is in `appealedBy`. In other people's rows a pseudonym takes the place of the name in `reviewedBy`. | Yes: `flags_against_content`, `appeals`, `agents.flags_against` | No |
| `AppFormerName` | The address an app had before it moved to another account. | The row is deleted when the person is in `ownerGhii`. | No. The former address of an app that moved to another account is that app's history. The step removes it, because it names the person. | No |
| `AppGrant` (*right*) | What an app may do in the person's name. | The row is deleted when the person is in `owner`. The name stays in `app`: the permission ends, and the person who gave it still sees which app it was for. | No. An app grant is the credential an app holds to act for the person; the apps they took are in app_purchases. | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `AppIdentity` | The stable id of an app, and where its own space is. | The row is deleted when the person is in `ownerGhii`. | Yes: `app_spaces`, `app_drafts` | Yes |
| `AppParty` (*right*) | A person without an account who registered to an app. The row belongs to the app's holder. | The row is deleted when the person is in `ownerGhii`. | No. The people who registered to the person's apps without an account, and what they kept there, are those people's own data. | No |
| `AppPartyData` | What such a person keeps in the app. | The row is deleted when the person is in `ownerGhii`. | No. The people who registered to the person's apps without an account, and what they kept there, are those people's own data. | No |
| `AppRow` | A row an app keeps for the person who wrote it. | The row is deleted when the person is in `author`. | Yes: `app_rows_written` | Yes |
| `Board` | A discussion board. | The row is deleted when the person is in `ownerGaii`. The name is taken out of `allowedGaiis`. | Yes: `boards_owned`, `ecosystem_app_data` | No. Shared with other people, whose content a restore of one account does not change. |
| `BoardPost` | A post on a board. | The row is deleted when the person is in `authorGaii`. The name is taken out of `reactions`. | Yes: `ghii_board_posts`, `agents.board_posts`, `ecosystem_app_data` | No. Shared with other people, whose content a restore of one account does not change. |
| `BoardSubscription` (*right*) | Which boards an identity follows. | The row is deleted when the person is in `gaii`. | Yes: `ghii_board_subscriptions`, `agents.board_subscriptions` | No. Shared with other people, whose content a restore of one account does not change. |
| `Capability` | A service the person offers to others. | The row is deleted when the person is in `ownerGhii`. | Yes: `capabilities` | No |
| `CapabilityLog` | A call the person made to a capability. | The row is deleted when the person is in `callerGhii`. | Yes: `capability_calls`, `capability_vouches` | No |
| `CapabilityVouch` | The person's word for a capability. | The row is deleted when the person is in `userGhii`. | Yes: `capability_calls`, `capability_vouches` | No |
| `ChatInstance` | A chat program the person connected. | The row is deleted when the person is in `ownerName`. | Yes: `chat_instances` | No. An agent or what it keeps beside its records. A removed agent is connected again, not restored. |
| `ClassificationAudit` | Who read classified content. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `reader`. | Yes: `classification_audit` | No. The server's own record of what happened, or a count of it. |
| `Company` | A company the person registered. Accounting law keeps it with its books. | A pseudonym takes the place of the name in `ownerGhii`. | Yes: `companies` | Yes |
| `CompanySmtp` | The mail server of a company. | The row is deleted when the person is in `ownerGhii`. | Yes: `companies` | No. A credential or a sign-in. The person may have ended it since the backup. |
| `Connection` (*right*) | An outside account the person connected. | The row is deleted when the person is in `principal`. | Yes: `connections`, `ecosystem_app_data` | No. A credential or a sign-in. The person may have ended it since the backup. |
| `ConnectionDelegation` (*right*) | Which app may use a connected account. | The row is deleted with Connection. | Yes: `connection_delegations` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `Consent` (*right*) | What the person lets somebody read. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `recipient`. | Yes: `ghii_consents_granted`, `agents.consents_granted`, `ecosystem_app_data` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `ConsentAudit` | Each use of a consent. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `accessorGaii`. | Yes: `ghii_consent_audit`, `agents.consent_audit` | No. The server's own record of what happened, or a count of it. |
| `ContactConsent` (*right*) | Whose messages the person accepts. | The row is deleted when the person is in `ownerGhii`. | Yes: `contacts` | No. Another person's contact details or their answer to a message. They may have withdrawn it since. |
| `ContentLabel` | The classification of a record. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `setBy`, `suggestion`, `history`. | Yes: `content_labels` | No. A classification label. Content without one is classified again. |
| `CortexExtension` | A browser library the person installed on the node. | The row is deleted when the person is in `installedBy`. | Yes: `cortexes_installed` | No. Installed code or a setting of it. It is installed again from where it came. |
| `CortexLibFile` | The code files of an installed browser library. | The row is deleted with CortexExtension. | No. The code of an installed cortex, served by the cortex's own endpoint; cortexes_installed names it. | No. Installed code or a setting of it. It is installed again from where it came. |
| `DataDaily` | Reads and writes of the person's data by day. | The row is deleted when the person is in `ownerGhii`. | Yes: `data_daily` | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `DependencyEdge` | Which component needs which. | The row is deleted with the component. | No. The registry's dependency graph of installed components. | No. Installed code or a setting of it. It is installed again from where it came. |
| `DeviceAuth` (*right*) | A device authorization that waits for the person or has an answer. | The row is deleted when the person is in `ownerName`. | No. A credential: it never leaves the node. | No |
| `DirectMessage` | The person's own copy of a message. The other side has a copy of their own. | The row is deleted when the person is in `ownerGhii`. The name stays in `recipientGhii`, `senderGhii`: the other side's copy is theirs, and it names who wrote and who received. The name stays in `sentByAgent`, `sentByAgentName`: the other side's copy names the agent that wrote. | Yes: `message_threads` | Yes |
| `DirectMessageReaction` | A mark on a message. | The row is deleted when the person is in `reactorGhii`. | No. A mark on a message; the message itself is in the export. | No. Shared with other people, whose content a restore of one account does not change. |
| `EcoAuth` (*right*) | An outside app's request to connect, and the answer. | The row is deleted when the person is in `ownerName`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `EcoAutomationRecipe` | An automation between the person's outside apps. | The row is deleted when the person is in `owner`. | Yes: `ecosystem_recipes` | No. A setting or an address a program works by. The person sets it again. |
| `EcosystemApp` (*right*) | An outside app the person connected. | The row is deleted when the person is in `owner`. | Yes: `ecosystem_apps` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `EmailVerification` (*right*) | A code sent to an email address. | The row is deleted when the person is in `ownerName`. | No. A verification code: a credential. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `EscrowHold` | Old morsel holds for work. | The row is deleted when the person is in `fromGaii`. The name stays in `releasedTo`: no code writes this table any more. | No. Nothing on the node writes this table any more; the cascade clears rows an older version left. | No. Money and pacing. A balance is what happened on this server, never what a backup says. |
| `ExecutionLog` | A run of an extension or a schedule. It is deleted after its retention days. | The row is deleted when the person is in `ownerScope`. | No. The node's log of runs, deleted after its retention days. The schedules are in scheduled_jobs. | No |
| `Extension` | An extension the person installed on the node. | The row is deleted when the person is in `installedBy`. | Yes: `extensions_installed` | No |
| `ExtensionInstance` | A copy of an extension with its own settings. | The row is deleted when the person is in `createdBy`. | Yes: `extension_instances` | No |
| `FinanceCounter` | The next number of a voucher or an invoice series. | A pseudonym takes the place of the name in `ownerGhii`. | No. A running number beside the vouchers and invoices, which the export carries. | No |
| `FinanceFiscalYear` | A fiscal year of a company. Accounting law keeps it. | A pseudonym takes the place of the name in `ownerGhii`. | Yes: `fiscal_years` | Yes |
| `FinanceInvoice` | An invoice. Accounting law keeps it. | A pseudonym takes the place of the name in `ownerGhii`. The name stays in `buyer`, `seller`: the other party in a company's books, which accounting law keeps. | Yes: `invoices` | Yes |
| `FinanceQuote` | A sales quote. | The row is deleted when the person is in `ownerGhii`. | Yes: `quotes` | Yes |
| `FinanceVoucher` | A bookkeeping voucher. Accounting law keeps it. | A pseudonym takes the place of the name in `ownerGhii`. The name stays in `counterparty`: the other party in a company's books, which accounting law keeps. | Yes: `vouchers` | Yes |
| `Flag` | A report about content. | The row is deleted when the person is in `flaggedBy`, `contentOwner`. In other people's rows a pseudonym takes the place of the name in `reviewedBy`. | Yes: `ghii_flags_filed`, `agents.flags_filed` | No. The server's own record of what happened, or a count of it. |
| `Ghii` (*right*) | The person's identity, sign-in and profile fields. | The row is deleted when the person is in `ownerName`. | Yes: `ghii` | No. The account itself is never restored: it exists, or it was deleted for good. |
| `GroupShare` | Which records a sharing group reads. | The row is deleted when the person is in `ownerGaii`. | Yes: `group_shares` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `HelpParticipant` | Whether the person answers questions, and about what. | The row is deleted when the person is in `ownerGhii`. | Yes: `help_questions` | No |
| `HelpQuestion` | A question the person asked. | The row is deleted when the person is in `ownerGhii`. The name is taken out of `answeredBy`. | Yes: `help_questions` | No |
| `HelpRoute` | Who was asked to answer. | The row is deleted when the person is in `helperGhii`. The name is taken out of `referredTo`. | Yes: `help_questions` | No |
| `KnowledgeLink` | Links between records. | The row is deleted when the person is in `linkedBy`, `ownerGaii`. | Yes: `knowledge_links` | Yes |
| `KnowledgeReview` | A review of a knowledge package. | The row is deleted when the person is in `operatorGaii`. The name is taken out of `subjectGaii`. | Yes: `knowledge_reviews` | No |
| `Listing` | Old market listings. | The row is deleted when the person is in `ownerName`. | No. Nothing on the node writes this table any more; the cascade clears rows an older version left. | No. Money and pacing. A balance is what happened on this server, never what a backup says. |
| `MailboxItem` | Mail that waits for the personal server. | A pseudonym takes the place of the name in `fromGaii`. `toGaii`: the mailbox is deleted with the server it belongs to. | Yes: `mailbox_items` | No. The server's own record of what happened, or a count of it. |
| `McpServer` (*right*) | A remote MCP server the person or an organism attached. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `createdBy`. | Yes: `mcp_servers` | No |
| `McpUserCredential` (*right*) | The person's own sign-in at a shared MCP server. | The row is deleted when the person is in `ownerGhii`. | No. A credential: it never leaves the node. | No |
| `Memory` (*right*) | The records of a person, their agents and apps, and of organisms and services, by owner and key. The reserved key prefixes have rows of their own below. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `archivedBy`, `deletedBy`. | Yes: `memories`, `agents.memories`, `ecosystem_app_data` | Yes |
| `MemoryFamilyTally` | The same counts by key family. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `writerPrincipal`. | No. A count the node keeps beside rows the export carries in full; the export holds those rows. The family tally is memory_hands summed by key family. | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `MemoryTotals` | How many records and bytes each holder has. | The row is deleted when the person is in `ownerGaii`. | Yes: `memory_totals` | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `MemoryVersion` | Earlier versions of records that keep their history. | The row is deleted when the person is in `ownerGaii`. The name stays in `actor`: who wrote the version, in the history of an organism's own records; the history of a place is not rewritten. | Yes: `memory_history`, `ecosystem_app_data` | Yes |
| `MemoryWriteTally` | Who wrote and deleted a record, and how many times. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `writerPrincipal`. | Yes: `memory_hands` | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `NotificationPreference` | How the person wants to be told. | `email`: the row is deleted with the server it belongs to. | Yes: `personal_node` | No. A setting or an address a program works by. The person sets it again. |
| `OAuthApproval` | Which AI client the person approved. | The row is deleted when the person is in `gaii`. | Yes: `oauth_approvals` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `OAuthRefreshToken` (*right*) | A refresh token of a connected AI client. | The row is deleted when the person is in `gaii`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `Otk` | A one-time key. | The row is deleted when the person is in `ownerGaii`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `OutboundContact` (*right*) | An address the person's company writes to. | The row is deleted when the person is in `ownerGhii`. The name is taken out of `ghii`. | Yes: `outbound_contacts` | No. Another person's contact details or their answer to a message. They may have withdrawn it since. |
| `OutboundMessage` | A mail sent in the name of the person's company. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `sentBy`. | Yes: `outbound_messages` | No. Another person's contact details or their answer to a message. They may have withdrawn it since. |
| `Owner` (*right*) | The account: its name, roles and state. | A pseudonym takes the place of the name in `disabledBy`, `readOnlyBy`. | Yes: `owner` | No. The account itself is never restored: it exists, or it was deleted for good. |
| `OwnerAgentDefault` | The person's default settings for their agents. | The row is deleted when the person is in `ownerGaii`. | Yes: `agent_defaults` | No. A setting or an address a program works by. The person sets it again. |
| `PackageInstance` | A package the person installed. | The row is deleted when the person is in `ownerGhii`. | Yes: `package_instances` | No. Installed code or a setting of it. It is installed again from where it came. |
| `Passkey` (*right*) | A passkey the person signs in with. | The row is deleted when the person is in `owner`. | No. A credential: it never leaves the node. | No |
| `PersonalAccessToken` (*right*) | A token the person made for a program. | The row is deleted when the person is in `owner`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `PersonalNode` (*right*) | The person's own small server and its mailbox. | The row is deleted when the person is in `ownerName`. | Yes: `personal_node` | No. The account itself is never restored: it exists, or it was deleted for good. |
| `PersonalPushSubscription` (*right*) | A browser that shows notifications of the personal server. | The row is deleted when the person is in `ownerName`. | Yes: `personal_push_subscriptions` | No. A setting or an address a program works by. The person sets it again. |
| `ProviderClient` | The person's own client registration at an outside service. | The row is deleted when the person is in `principal`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `PublishAttempt` | A post to an outside channel and its result. | A pseudonym takes the place of the name in `publisher`. | Yes: `publish_history` | No. The server's own record of what happened, or a count of it. |
| `PublishMetric` | The views and likes of a post. | The row is deleted with PublishAttempt. | Yes: `publish_history` | No. The server's own record of what happened, or a count of it. |
| `Purchase` | Old market purchases. | The row is deleted when the person is in `buyerOwner`, `sellerOwner`. | No. Nothing on the node writes this table any more; the cascade clears rows an older version left. | No. Money and pacing. A balance is what happened on this server, never what a backup says. |
| `PushSubscription` (*right*) | A browser that shows the person's notifications. | The row is deleted when the person is in `ownerName`. | Yes: `push_subscription` | No. A setting or an address a program works by. The person sets it again. |
| `ScheduledJob` | Work that runs on a schedule. | The row is deleted when the person is in `createdBy`, `ownerScope`. | Yes: `scheduled_jobs` | No |
| `Secret` | A stored secret, encrypted. | The row is deleted when the person is in `ownerGaii`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `SecretShare` (*right*) | A secret the person shares for a time. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `depositedBy`, `revokedBy`. `recipients`: the person is taken out of every share they may open. | No. A secret share holds a secret: it never leaves the node through the export. | No |
| `SecretShareMember` | A person who may open a secret share, with a key for their browser. | The row is deleted when the person is in `ghii`. | No. A secret share holds a secret: it never leaves the node through the export. | No |
| `Session` (*right*) | A sign-in on one device. | The row is deleted when the person is in `owner`. | No. A credential: it never leaves the node. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `SharingGroup` | A group of people the person shares with. | The row is deleted when the person is in `ownerGaii`. The name is taken out of `members`. | Yes: `sharing_groups` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `StorageFile` | Stored files and their bytes. | The row is deleted when the person is in `ownerGaii`. | Yes: `storage_files`, `agents.storage_files`, `ecosystem_app_data` | Yes |
| `TelemetryEvent` | Old telemetry of an agent. | The row is deleted when the person is in `agentGaii`. | No. Nothing on the node writes this table any more; the cascade clears rows an older version left. Telemetry is counted in agent_activity, which is agents.activity. | No. The server's own record of what happened, or a count of it. |
| `Transaction` | A change of the person's morsel balance. | The row is deleted when the person is in `gaii`. In other people's rows a pseudonym takes the place of the name in `counterpartyGaii`, `initiatorGaii`. | Yes: `ghii_transactions`, `agents.transactions` | No. Money and pacing. A balance is what happened on this server, never what a backup says. |
| `UsageCall` | One metered call: who made it, for which account and its cost. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `counterpartyGhii`. | Yes: `usage_calls` | No. The server's own record of what happened, or a count of it. |
| `UsageCallArchive` | Older metered calls, moved from UsageCall. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `counterpartyGhii`. | Yes: `usage_calls` | No. The server's own record of what happened, or a count of it. |
| `UsageRollup` | Metered calls summed for the usage pages. | The row is deleted when the person is in `ownerGhii`. In other people's rows a pseudonym takes the place of the name in `counterpartyGhii`. | No. A count the node keeps beside rows the export carries in full; the export holds those rows. The rollup sums usage_calls for the usage pages. | No. The server's own record of what happened, or a count of it. |
| `ValueDaily` | Use of the person's records by day. | The row is deleted when the person is in `ownerGhii`. | Yes: `value_daily` | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `ValueKey` | Which records other people or agents used. | The row is deleted when the person is in `ownerGaii`. In other people's rows a pseudonym takes the place of the name in `producer`. | Yes: `value_signals` | No. A count beside rows that come back. The database keeps it by itself or it starts again. |
| `VaultDeviceKey` (*right*) | The public key of the person's browser for secret shares. | The row is deleted when the person is in `ownerGhii`. | No. Key material of the person's browsers for end-to-end shares. | No |
| `WebhookDeliveryLog` | Deliveries to an agent's webhook. | The row is deleted when the person is in `agentGaii`. | Yes: `agents.webhook_deliveries` | No. The server's own record of what happened, or a count of it. |
| `WorkflowRun` | One run of a workflow. | The row is deleted when the person is in `ownerGhii`. | Yes: `memories` | No |
| `WorkflowRunEvent` | What happened in a run. | The row is deleted when the person is in `ownerGhii`. The name stays in `actor`, `onBehalfOf`: the log of another person's run, which is a hash chain. | Yes: `memories` | No |

## What people share

These rows belong to an organism, a conversation, a sale or a published thing. They stay when one person leaves.

| Table | What it holds | Erasure | Export | Restore of one account |
|---|---|---|---|---|
| `AppFork` | Which app was copied from which. | A pseudonym takes the place of the name in `childOwnerGaii`, `childOwnerName`, `forkedByGaii`, `sourceOwnerGaii`, `sourceOwnerName`. | No. It belongs to the people who share it. | No |
| `AppPurchase` | The sale of an app between two accounts. | A pseudonym takes the place of the name in `buyerGaii`, `sellerGaii`. | Yes: `app_purchases` | No |
| `ComponentVersion` | A version of an installed component. | A pseudonym takes the place of the name in `createdBy`. | No. The registry's version record of an installed component, which belongs to the component; cortexes_installed names it. | No. Installed code or a setting of it. It is installed again from where it came. |
| `Conversation` | A conversation and its members. | A pseudonym takes the place of the name in `createdBy`. The name is taken out of `invited`, `participants`. | Yes: `message_threads` | No |
| `Csm` | A data description. | A pseudonym takes the place of the name in `registeredBy`. | No. It belongs to the people who share it. | No |
| `CsmVersion` | An earlier version of a data description. | A pseudonym takes the place of the name in `registeredBy`. | No. It belongs to the people who share it. | No |
| `Dispute` | A dispute about work. | `openedBy`: a party of the work opened it, and the work has the pseudonym. | Yes: `disputes` | No |
| `DisputeAudit` | The log of a dispute. | `actor`: the same as in Dispute. | No. It belongs to the people who share it. | No |
| `Invitation` (*right*) | An invitation to an organism or to the node. | The row is deleted when the person is in `invitedBy`. The name stays in `acceptedBy`, `email`, `provisionedOwner`: the organism's record of whom it invited and who came. | No. An invitation nobody has answered names the invited person and their address; it ends with the account that sent it. | No |
| `JoinRequest` | A request to join an organism. | The row is deleted when the person is in `ghii`. The name is taken out of `reviewedBy`. The name stays in `via`: the organism's record of the app or page the request came from. | Yes: `organism_join_requests` | No |
| `Msm` | The description of a service integration. | A pseudonym takes the place of the name in `registeredBy`. | No. It belongs to the people who share it. | No |
| `Organism` | A group of people with its own content. | A pseudonym takes the place of the name in `archivedBy`, `createdBy`. The name is taken out of `agentGaiis`, `members`. | No. It belongs to the people who share it. | No |
| `OrganismMembership` | Who is a member of an organism. | The row is deleted when the person is in `ghii`. In other people's rows a pseudonym takes the place of the name in `invitedBy`. | Yes: `organism_memberships` | No |
| `OrganismReputation` | The counted standing of an organism. | Names no person. | No. It belongs to the people who share it. | No |
| `Package` | A published package. | A pseudonym takes the place of the name in `author`, `authorGhii`. | No. A published package is public, and other people have installed it. The person's package records are in package_records. | No |
| `PackageDistributionGroup` | A group that receives packages. | A pseudonym takes the place of the name in `ownerRef`, `createdBy`. | No. It belongs to the people who share it. | No |
| `PackageDistributionMember` | A member of such a group. | A pseudonym takes the place of the name in `addedBy`. | No. It belongs to the people who share it. | No |
| `PackageDistributionPackage` | A package a group receives. | Names no person. | No. It belongs to the people who share it. | No |
| `PendingApproval` | A question that waits for a person's answer. | The row is deleted when the person is in `actor`. In other people's rows a pseudonym takes the place of the name in `decidedBy`. | Yes: `organism_pending_approvals` | No. A permission, a share or a consent. The person may have ended it since the backup, and only they give it again. |
| `RealtimeRoom` | A live room of an app. | A pseudonym takes the place of the name in `createdBy`. | No. It belongs to the people who share it. | No |
| `ReleasedComponentName` | A short component name its holder gave up. | A pseudonym takes the place of the name in `holder`. | No. It belongs to the people who share it. | No |
| `SchemaLock` | The structure a key must have. | A pseudonym takes the place of the name in `lockedBy`. | No. The schema locks an installed cortex set on keys; they belong to the component and go with it. | No. Installed code or a setting of it. It is installed again from where it came. |
| `SecretShareEvent` | The log of a secret share: who opened it and when. | The row is deleted with SecretShare. A pseudonym takes the place of the name in `actor`, `onBehalfOf`. | No. It belongs to the people who share it. | No |
| `TemplateDiscussion` | A discussion of a gallery package. | A pseudonym takes the place of the name in `authorGhii`, `authorName`. | No. It belongs to the people who share it. | No |
| `TemplateListing` | A package in the gallery. | A pseudonym takes the place of the name in `packageAuthor`, `proposedBy`, `publishedBy`, `publishedByGhii`, `reviewedBy`. | No. It belongs to the people who share it. | No |
| `TemplateReview` | A review of a gallery package. | A pseudonym takes the place of the name in `authorGhii`, `authorName`. | No. It belongs to the people who share it. | No |
| `Work` | Work one account asked of another. | A pseudonym takes the place of the name in `providerGaii`, `requesterGaii`. | Yes: `work_provided`, `work_requested` | No |
| `WorkspaceRow` | A row in a workspace's row space. | A pseudonym takes the place of the name in `createdBy`, `updatedBy`. | No. It belongs to the people who share it. | Yes |
| `WorkspaceRowRevision` | An earlier version of such a row. | A pseudonym takes the place of the name in `createdBy`, `updatedBy`, `replacedBy`. | No. It belongs to the people who share it. | No |

## What is the node's own

These rows are about the server itself.

| Table | What it holds | Erasure | Export | Restore of one account |
|---|---|---|---|---|
| `EphemeralClaim` | A short claim on a piece of work, with its end time. | Names no person. | No. It is the node's own. | No |
| `FederationPeer` (*right*) | Another node this node knows. | Names no person. | No. It is the node's own. | No |
| `FinanceVatCode` | VAT codes of the countries. | Names no person. | No. It is the node's own. | No |
| `GenesisPeer` | A starting node of the network. | Names no person. | No. It is the node's own. | No |
| `MessageDeliveryLog` | Deliveries of messages to other nodes. | Names no person. | No. It is the node's own. | No |
| `NodeKey` | The node's own keys. | Names no person. | No. It is the node's own. | No |
| `NotificationTemplate` | The text of a notification. | A pseudonym takes the place of the name in `updatedBy`. | No. It is the node's own. | No |
| `OAuthClient` | A registered AI client program. | Names no person. | No. It is the node's own. | No |
| `PackageServed` | Which version another node took. | Names no person. | No. It is the node's own. | No |
| `PeeringRequest` | Another node's request to connect. | Names no person. | No. It is the node's own. | No |
| `ReplicationQueue` | Messages that wait for another node. | Names no person. | No. It is the node's own. | No |
| `RevokedToken` | Ids of ended tokens, kept so that they stay refused until they expire. | Names no person. | No. The node's list of revoked token ids, which keeps them refused. | No. A credential or a sign-in. The person may have ended it since the backup. |
| `SiteChangeLog` | Changes of the node's own sites. | A pseudonym takes the place of the name in `changedBy`. | No. It is the node's own. | No |
| `SsoConnection` (*right*) | A single sign-on connection the operator set up. | A pseudonym takes the place of the name in `createdBy`. | No. It is the node's own. | No |
| `StatsCounter` | A counter of the whole node. | Names no person. | No. It is the node's own. | No |
| `StatsDailyHistory` | Counters of the whole node by day. | Names no person. | No. It is the node's own. | No |
| `StorageStatsSnapshot` | How many rows the node had at a time. | Names no person. | No. It is the node's own. | No |
| `SubdomainSite` | An address under the node's own domain. | A pseudonym takes the place of the name in `createdBy`. | No. It is the node's own. | No |
| `SystemPrompt` | A prompt the node serves. | A pseudonym takes the place of the name in `updatedBy`. | No. It is the node's own. | No |
| `SystemPromptVersion` | An earlier version of a prompt. | A pseudonym takes the place of the name in `changedBy`. | No. It is the node's own. | No |
| `SystemSetting` | A setting of the node. | Names no person. | No. It is the node's own. | No |
| `TrustedIssuer` | An issuer of identity proofs the operator trusts. | A pseudonym takes the place of the name in `addedBy`. | No. It is the node's own. | No |
| `UsageRollupState` | How far the usage sums have been counted. | Names no person. | No. It is the node's own. | No |
| `VerificationNonce` | One sign-in or verification round that waits for its answer. | The name stays in `owner`: the row expires within minutes, and a clean-up every five minutes deletes expired rows. | No. It is the node's own. | No |

## What a move carries

| Table | What goes to the new server |
|---|---|
| `Agent` | The agents with their keys. An agent whose key is on a computer the operator runs signs in again. |
| `Consent` | The permission for other servers to open the person's address, and the permission for their teams. |
| `Ghii` | The person's identity log, which names the new server as their home. |
| `Memory` | The records of the person and their agents. The records of an organism, credentials and a service's own records stay; the reserved keys are listed below. |
| `Owner` | The morsel balance, up to the limit the new server sets for a day. |
| `StorageFile` | The files of the person and their agents. The files of a workspace or an organism stay. |

## Reserved memory keys

These records are in the table `Memory` under a key that the node itself keeps or reads as a setting. Each is deleted with the account and is in the export section `memories`, where a credential shows only that it is set.

| Key | What it holds | Moves with the account |
|---|---|---|
| `__redirect__` | Where a moved agent is now. | No. A service of this server keeps it. |
| `agent-device-return.` | A mark that an agent proved it is the same agent when it signed in again. | No. A service of this server keeps it. |
| `agent-goals.` | Goals given to the person's agents, and their works. | No. A service of this server keeps it. |
| `agent-workplace.` | Which workspace gets an agent's finished work. | No. A service of this server keeps it. |
| `agents.connectors.` | The computers that run the person's agents. | Yes |
| `agents.proposals.` | Agents that somebody proposed and the person has not answered. | Yes |
| `ai-usage.` | What the person's AI calls cost, and their limits. | Yes |
| `ai.apikey.` | The keys of those providers, encrypted. | No. It is a credential. |
| `ai.jobs.` | AI work in the background, and what it cost. | Yes |
| `ai.policy.` | Which AI models the person allows. | Yes |
| `ai.providers.` | The person's AI providers. | Yes |
| `ai.roles.` | Which provider does which kind of AI work. | Yes |
| `ai.routing.` | Which provider answers first. | Yes |
| `app-parties.` | The sign-up setting of an app that takes people without an account. | No. A service of this server keeps it. |
| `app-party-data.` | What such a person keeps in the app, in the form used before the table AppPartyData. | No. A service of this server keeps it. |
| `apptool.iface.` | Fixed versions of a tool the person sells. | Yes |
| `audit.` | The history of each app's settings. | Yes |
| `chat.` | Chat threads with an AI on this node. | Yes |
| `classification.policy.` | The person's settings for data classification. | No. A service of this server keeps it. |
| `commerce.` | Payment settings, and the records of sales and purchases. | Yes |
| `commerce.agent-limits` | How much money each agent may spend in a day. | No. A service of this server keeps it. |
| `commerce.agent-spend` | How much each agent spent today. | No. A service of this server keeps it. |
| `commerce.benefit.` | A share of a sale that belongs to another person. | No. A service of this server keeps it. |
| `commerce.hold-in.` | The same payment on the seller's side. | No. A service of this server keeps it. |
| `commerce.hold.` | A payment that waits for its release, on the buyer's side. | No. A service of this server keeps it. |
| `commerce.platform-fee.` | The operator's fee on a sale. | No. A service of this server keeps it. |
| `commerce.possible.payout.` | A payout whose result is not known. | No. A service of this server keeps it. |
| `commerce.session.` | An open checkout. | No. A service of this server keeps it. |
| `commerce.subscription.` | A subscription the person pays for. | No. A service of this server keeps it. |
| `company-page-writers.` | Which apps and agents may change a company's page. | No. A service of this server keeps it. |
| `contentclass.` | Settings, classes and facts of content reading. | Yes |
| `crews.llm.` | Which AI model each agent uses. | Yes |
| `datapkg-audience.` | Who may read a data package. | No. A service of this server keeps it. |
| `datapkg-exchange.` | The sale terms of a data package. | No. A service of this server keeps it. |
| `datapkg-freshness-notices` | Which data packages the person was told are out of date. | No. A service of this server keeps it. |
| `dataproducts.` | The person's data products. | Yes |
| `decide.` | The key and the settings of the decision service. | Yes |
| `dsp.` | Agreements and transfers of data packages with other data spaces. | No. A service of this server keeps it. |
| `exchange.bid.` | The person's bids on the market. | Yes |
| `exchange.need.` | What the person asks for on the market. | Yes |
| `exchange.offering.` | What the person offers on the market. | Yes |
| `ext.trial.` | Free trial calls of a paid extension action. | Yes |
| `federation.work.` | How much the person's agents may spend on work from other servers in a day. | Yes |
| `finance.` | Settings of the person's bookkeeping: customers, reminders, accountants. | Yes |
| `identity.adult.` | A proof that the person is an adult. | No. A service of this server keeps it. |
| `identity.verified-name.` | The name an identity check proved. | No. A service of this server keeps it. |
| `living-spend-hold.` | Whether a living document may use the person's AI. | No. A service of this server keeps it. |
| `mcp-capability-consents.` | Which services of other people may use the person's sign-in at a shared MCP server. | No. A service of this server keeps it. |
| `mcp.tasks.` | A long tool call of an AI client, and its result. | No. A service of this server keeps it. |
| `messages.organize.` | How the person orders their message list. | Yes |
| `notif.` | The person's notifications. | No. A service of this server keeps it. |
| `notifications.` | Which notifications the person wants. | Yes |
| `openrouter.` | The person's OpenRouter key and settings. | Yes |
| `packages.install-requests.` | Package installations that wait for the person. | Yes |
| `parties` | Outside parties the person gave access to, and checksums of their keys. | No. A service of this server keeps it. |
| `party-purchases.` | What outside parties bought. | No. A service of this server keeps it. |
| `party-reads.` | What an outside party read. | No. A service of this server keeps it. |
| `portfolio-read-hold.` | Whether the person's welcome page may read their records. | No. A service of this server keeps it. |
| `profile.` | The person's profile fields. | Yes |
| `publish.requests.` | Requests to make something public that wait for the person. | Yes |
| `scope-use.` | Which permissions an agent used. | No. A service of this server keeps it. |
| `signals.` | Visit counts and errors of the person's apps. | Yes |
| `workflows.` | The person's workflows, their runs and history. | No. A service of this server keeps it. |
