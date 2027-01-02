# AIMEAT documentation

Use these guides with the version of the code in the same checkout.
The [file catalog](catalog.md) gives every file in `docs/` and `aimeat/docs/` a
purpose and maintenance status. [Maintenance](maintenance.md) explains the checks.

## Start here

| You want to | Read |
|---|---|
| Understand what AIMEAT provides | [Feature guide](AIMEAT-Feature-List.md) |
| Read the protocol | [AIMEAT Core 2027-02](AIMEAT-Core-2027-02.md) (current since 2027-01-02) and its [conformance evidence](AIMEAT-Core-2027-02-evidence.md); the [Platform reference](AIMEAT-Platform-reference.md) for what the node builds on it. Superseded, kept as history: [Core 2027-01](AIMEAT-Core-2027-01.md) (2026-12-28 to 2027-01-02), [Core 2026-12](AIMEAT-Core-2026-12.md) (2026-12-03 to 2026-12-28), [Core 2026-11](AIMEAT-Core-2026-11.md) (normative from node 4.0.0), [Core v4.0](AIMEAT-RFC-v4.0-Core-full.md), [Platform v4.0](AIMEAT-RFC-v4.0-Platform-full.md) and their [errata](AIMEAT-RFC-v4.0-errata.md) |
| Find an API operation | [API reference](a-endpoints.md), [OpenAPI](../openapi.yaml) |
| Connect an agent | [Agent guide](building-an-aimeat-compatible-agent.md), [client connection paths](c-platform-notes.md) |
| Connect an external application | [Ecosystem guide](building-an-aimeat-compatible-ecosystem-app.md) |
| Build a hosted app | The target node's `/v1/prompts/build-app-atelier-2` for a new app that keeps records, or `/v1/prompts/build-app-atelier` for every other app, then [app development](portal-developer-guide.md) |
| Configure a node | [Configuration](b-config.md), [environment examples](coding-guidelines/environment-configs.md) |
| Develop the platform | [Development guides](coding-guidelines/README.md), [CLAUDE.md](../CLAUDE.md), [frontend guide](frontend-development-guide.md), [installed web app and push notifications](aimeat-pwa-guide.md) |
| Approve and run a node in an organisation | [IT adoption package](it-adoption/README.md): the go-live checklist, shared responsibility, identity, data, AI models, security, hardening, compliance mapping, known limitations, and templates for the organisation's own records |
| Operate a node | [Operations guides](operations/README.md): [production deployment](operations/production-deployment.md), [backup and restore](operations/backup-and-restore.md), [upgrading](operations/upgrading.md), [federation](operations/federation.md), [bookkeeping settings](operations/bookkeeping.md); [deployment checks](security/deployment-checklist.md), [observability](../aimeat/docs/observability-guide.md), [incident response](security/incident-response.md) |
| Know what the node promises about people's data | [Data ownership](data-ownership.md), [data classification, compliance register and cookie banner](data-classification.md) |
| Work with shared data | [Workspace contracts](agent-workspace-contracts.md), [memory contracts](coding-guidelines/memory-contracts.md) |
| Build services | [Service owner manual](manuals/service-owner-manual.md), [CSM](csm-spec.md), [extensions](manuals/service-extensions-manual.md) |
| Build an app with agents, a cortex or an extension | [Extension, cortex and app stack](guides/building-extension-cortex-app-stack.md), [agent-data dashboard](guides/agent-data-dashboard-cookbook.md), [protecting your work with extensions](guides/protecting-your-work-with-extensions.md), the [agent commissioner example](examples/agent-commissioner.html) |
| Describe data so that others can read it | [Interest profile fields](aimeat-interest-profile-spec.md), [semantic annotations and the core ontology](aimeat-semantic-ontology.md) |
| Review identity-wallet support | [Current EUDIW status](aimeat-eudiw-integration.md), [credential format](aimeat-vc-spec.md) |

## Which source decides

- **API fields and routes:** `openapi.yaml`, checked against the implementation.
- **Configuration:** `aimeat/src/config.ts`, the `aimeat/src/config/` folder, the configuration field schema (`aimeat/src/services/config/`) and `.env.example`.
- **Development rules:** `CLAUDE.md`, its path rules and current node skills.
- **App-building instructions:** the target node's build-app prompt, skills and appdev knowledge base.
- **Runtime behavior:** the current implementation and tests. A past test result does not prove the current release.
- **Plans and decisions for ongoing work:** Lifecycle Central. Build notes belong in the node's development-note workspaces.

The protocol edition (Core 2027-02, named by its date), the API path version (`v1`) and the node package version are separate version lines.
[package.json](../aimeat/package.json) has the implementation version, and `/v1/changelog` on any node says what each release changed ([CHANGELOG.md](../CHANGELOG.md) ends at 3.15.0).

## Two folders, different purposes

`docs/` holds the project specifications, guides and reference examples.
Some of its examples are also runtime assets: the build copies `msm-examples/`
and `extensions/` into the npm package.

[`aimeat/docs/`](../aimeat/docs/README.md) holds package-local documentation and
runtime CSM schemas and bundles. Keep these assets in place unless the loaders,
package build and their tests are changed together. Similarly named CSM files
in the two trees have different content; they are not interchangeable copies.

## History and local material

Plans, design specifications and build notes live on the node, in the AIMEAT development
organism: plans and specifications in its Development workspace, build notes in Platform
Development Notes. The repository keeps the protocol, the contracts and the guides. The archive
of earlier plans and manual test plans was removed on 2026-10-11; git history keeps every file.

`docs/internal/` also contains local, gitignored working material. It is not part
of the public documentation set.
