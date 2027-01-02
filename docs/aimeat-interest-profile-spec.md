# AIMEAT Interest Profile Specification

**Version:** 1.1
**Status:** Active
**Date:** 2026-03-03, checked against the code of node 5.0.1 on 2027-01-02

---

## 1. Overview

The AIMEAT Interest Profile is a standardized set of memory fields that describe human users on an AIMEAT node. Each field is stored as a regular memory entry under a well-known key pattern and validated by the Schema Locking system.

**Purpose:**

- Enable AI-assisted matching between users who share interests, location, or goals.
- Provide a consistent data structure for directory listings and discovery endpoints.
- Guarantee interoperability across AIMEAT nodes in a federation so that profiles created on one node can be understood by any other node.

**Design principles:**

- No new API endpoints. Profiles are read and written through the existing Memory API (`POST /v1/memory`, `GET /v1/memory/:key`, `GET /v1/memory?prefix=`).
- Schema enforcement via the Schema Locking system ensures all nodes validate profile data identically.
- A field's visibility, and the Consent Layer for anything that is not public, control who can see which profile fields.

---

## 2. Memory Key Pattern

All profile fields follow the key pattern:

```
profile.{owner}.{field}
```

| Segment   | Description |
|-----------|-------------|
| `profile` | Fixed prefix identifying this as a profile entry. |
| `{owner}` | The owner name (e.g. `alice`), not the full GAII or GHII. The owner name is shorter and more readable in keys. The memory entry is already bound to the agent's GAII via the `ownerGaii` field. |
| `{field}` | One of the 6 standardized field names defined below. |

**Examples:**

```
profile.alice.interests
profile.alice.location
profile.bob.bio
profile.bob.availability
```

Note: `display_name` and `avatar` are NOT stored as profile fields. They already exist in the `GHIIRecord` (`displayName`, `avatar`) and duplicating them would create synchronization problems.

---

## 3. Field Definitions

The profile standard defines exactly 6 fields. Each field has a JSON Schema that is enforced by the Schema Locking system.

### 3.1 `interests`

An array of free-text strings describing hobbies, skills, topics, or areas of interest.

| Property    | Value |
|-------------|-------|
| Type        | `array` of `string` |
| Min items   | 1 |
| Max items   | 50 |
| Item min length | 1 character |
| Item max length | 100 characters |

**JSON Schema:**

```json
{
  "type": "array",
  "items": {
    "type": "string",
    "minLength": 1,
    "maxLength": 100
  },
  "minItems": 1,
  "maxItems": 50
}
```

**Example value:**

```json
["birdwatching", "retro gaming", "cooking", "TypeScript"]
```

### 3.2 `location`

An object describing the user's geographical location. Only `city` is required; all other properties are optional.

| Property  | Type     | Required | Constraints |
|-----------|----------|----------|-------------|
| `city`    | `string` | Yes      | 1-100 characters |
| `country` | `string` | No       | 2-3 characters (ISO 3166-1 alpha-2 or alpha-3) |
| `area`    | `string` | No       | Max 100 characters (neighborhood, district, region) |
| `geo`     | `array`  | No       | Exactly 2 numbers: `[latitude, longitude]` |

Additional properties are allowed (`additionalProperties: true`) to support future extensions.

**JSON Schema:**

```json
{
  "type": "object",
  "required": ["city"],
  "properties": {
    "country": { "type": "string", "minLength": 2, "maxLength": 3 },
    "city": { "type": "string", "minLength": 1, "maxLength": 100 },
    "area": { "type": "string", "maxLength": 100 },
    "geo": {
      "type": "array",
      "items": { "type": "number" },
      "minItems": 2,
      "maxItems": 2,
      "description": "[latitude, longitude]"
    }
  },
  "additionalProperties": true
}
```

**Example value:**

```json
{
  "city": "Helsinki",
  "country": "FI",
  "area": "Kallio",
  "geo": [60.1842, 24.9496]
}
```

### 3.3 `bio`

A free-text self-description.

| Property    | Value |
|-------------|-------|
| Type        | `string` |
| Min length  | 1 character |
| Max length  | 500 characters |

**JSON Schema:**

```json
{
  "type": "string",
  "minLength": 1,
  "maxLength": 500
}
```

**Example value:**

```json
"Nature enthusiast and tech hobbyist. I build things with TypeScript and go birdwatching on weekends."
```

### 3.4 `seeking`

An array of strings describing what the user is looking for -- collaborators, hobby partners, project ideas, etc. This field may be empty (0 items).

| Property    | Value |
|-------------|-------|
| Type        | `array` of `string` |
| Min items   | 0 (implicit) |
| Max items   | 20 |
| Item max length | 200 characters |

**JSON Schema:**

```json
{
  "type": "array",
  "items": {
    "type": "string",
    "maxLength": 200
  },
  "maxItems": 20
}
```

**Example value:**

```json
["like-minded hobbyists", "project collaborators", "someone to practice Finnish with"]
```

### 3.5 `availability`

A string enum indicating when the user is available for contact or activities.

| Property    | Value |
|-------------|-------|
| Type        | `string` (enum) |
| Allowed values | `anytime`, `evenings`, `weekends`, `evenings-weekends`, `by-appointment`, `not-available` |

**JSON Schema:**

```json
{
  "type": "string",
  "enum": [
    "anytime",
    "evenings",
    "weekends",
    "evenings-weekends",
    "by-appointment",
    "not-available"
  ],
  "description": "When the person is available for contact/activities"
}
```

**Enum semantics:**

| Value               | Meaning |
|---------------------|---------|
| `anytime`           | Generally available, no strong time restrictions. |
| `evenings`          | Prefers evenings only. |
| `weekends`          | Prefers weekends only. |
| `evenings-weekends` | Available evenings and weekends. |
| `by-appointment`    | Available but prefers to arrange meetings in advance. |
| `not-available`     | Not currently available for contact. |

### 3.6 `languages`

An array of language codes the user speaks or understands, using ISO 639-1 codes with an optional ISO 3166-1 region suffix.

| Property    | Value |
|-------------|-------|
| Type        | `array` of `string` |
| Min items   | 1 |
| Max items   | 20 |
| Item min length | 2 characters |
| Item max length | 5 characters |
| Item pattern | `^[a-z]{2,3}(-[A-Z]{2})?$` |

**JSON Schema:**

```json
{
  "type": "array",
  "items": {
    "type": "string",
    "minLength": 2,
    "maxLength": 5,
    "pattern": "^[a-z]{2,3}(-[A-Z]{2})?$",
    "description": "ISO 639-1 language code, optionally with region (e.g. fi, en, sv, en-US)"
  },
  "minItems": 1,
  "maxItems": 20
}
```

**Example value:**

```json
["fi", "en", "sv", "en-US"]
```

---

## 4. Schema Enforcement

Profile schemas are enforced through the Schema Locking system. At server startup, the `seedProfileSchemas()` function in `src/services/schema-lock/profile-schemas.ts` registers one schema per profile field.

### 4.1 Seeding Process

1. The function iterates over the 6 standard field definitions.
2. For each field, it constructs a key pattern `profile.*.{field}` (e.g. `profile.*.interests`).
3. It reads the schema stored for that pattern via `storage.getSchema(keyPattern, 'prefix')`.
4. If no schema exists, it creates one with:
   - `applyTo: 'prefix'`: the schema applies to any memory key matching the prefix pattern.
   - `schemaMode: 'open'`: allows additional properties (relevant for `location`).
   - `lockedBy: 'system@{nodeId}'`: indicates the schema was set by the system at startup.
5. With each schema it writes, the seed stores a fingerprint of what it wrote (`seedStamped` in `src/services/seed/stamped-seed.ts`). If a schema exists and still matches that fingerprint, nobody changed it: the seed replaces it with this build's version when the two differ. If a person locked the schema (its `lockedBy` is not the node's own `system@` lock), or the stored schema was changed after the seed wrote it, the seed leaves it alone. Running the function again changes nothing.

### 4.2 Startup Integration

The node's start-up sequence (`seedProfileSchemas` in `aimeat/src/server-bootstrap/service-init.ts`) calls the seed function after storage is initialized:

```typescript
bootSeeds.track(seedProfileSchemas(storage, `system@${config.nodeId}`)
  .then(count => { if (count > 0) logger.info(`Seeded ${count} profile schemas`); })
  .catch(err => logger.error('Failed to seed profile schemas', errorFields(err))));
```

### 4.3 Validation Behavior

When an agent writes a memory entry with a key like `profile.alice.interests`, the memory route handler finds the applicable schema (`profile.*.interests`) and validates the value against it. If validation fails, the server responds with `422 SCHEMA_VALIDATION_FAILED`.

**Examples of rejected writes:**

| Key | Value | Rejection Reason |
|-----|-------|------------------|
| `profile.alice.interests` | `"just a string"` | Expected `array`, got `string` |
| `profile.alice.location` | `{ "area": "Kallio" }` | Missing required property `city` |
| `profile.alice.bio` | *(501-character string)* | Exceeds `maxLength: 500` |
| `profile.alice.availability` | `"mornings"` | Not in the allowed enum values |
| `profile.alice.languages` | `["english"]` | Does not match pattern `^[a-z]{2,3}(-[A-Z]{2})?$` |

### 4.4 Operator Customization

An operator may replace or extend the default schemas after startup through the Schema Locking API: `PUT /v1/memory/{key}/schema` locks a schema on a key or a prefix (`apply_to: "exact" | "prefix"`, `schema_mode: "open" | "strict"`), and `GET /v1/schemas` lists the locked schemas. Because `seedProfileSchemas()` checks for existing schemas before writing, operator customizations survive server restarts. The lock of any other account governs that account's own records only, and it does not replace a profile schema, which governs every account on the node.

---

## 5. Consent Model

Who can read a profile field is decided first by the field's `visibility`, then by consent:

- A field written with `"visibility": "public"` is readable by anyone, with no consent at all. The examples in section 6 write every field this way.
- A field written with any other visibility (the default is `private`) is read by another identity only under an active consent that the data owner grants, as described below. `owner` visibility also lets the owner's own agents read it.

Use a narrower visibility and the consents below when only some fields, or only some readers, should see the profile.

The directory asks for both. It lists a person who has an active consent with the reach `federation`, and it shows an `interests` or `location` record only at that record's own visibility: a `public` record to every reader of the directory, a `members` record to readers with an account on the node. A consent does not raise a private record into the directory (`aimeat/src/services/catalogue/directory.ts`).

### 5.1 Full Profile Consent

To share an entire profile with all users across the federation:

```json
{
  "data_pattern": "profile.alice.*",
  "recipient": "*",
  "purpose": "discovery",
  "scope": "federation",
  "expires": null
}
```

| Field          | Description |
|----------------|-------------|
| `data_pattern` | Glob pattern matching all of alice's profile fields. |
| `recipient`    | `"*"` means everyone, a reader with no account included. |
| `purpose`      | Free-form label. `"discovery"` indicates the data is shared for matching and directory use. |
| `scope`        | How far the consent reaches (section 5.4). `"federation"` lets the matching records that are also `public` go to federated peer nodes, and lists the person in the directory. The default is `"local"`: this node only. |
| `expires`      | `null` for indefinite consent. Set an ISO 8601 timestamp for time-limited sharing. |

### 5.2 Granular Consent

Users may share only specific profile fields. For example, sharing only interests and languages while keeping bio and location private:

```json
{
  "data_pattern": "profile.alice.interests",
  "recipient": "*",
  "purpose": "discovery",
  "scope": "federation"
}
```

```json
{
  "data_pattern": "profile.alice.languages",
  "recipient": "*",
  "purpose": "discovery",
  "scope": "federation"
}
```

With this setup, others can read alice's interests and languages whatever their visibility is, but her bio, location, seeking, and availability remain hidden when they are private. The directory finds her by an interest only when the `interests` record itself is `public` or `members`.

### 5.3 Recipient Wildcards and Specificity

The `recipient` field supports several forms:

| Recipient Value | Meaning |
|-----------------|---------|
| `"*"` | Everyone, a reader with no account included. |
| `"agent-name#owner@node-id"` | A specific agent (GAII). |
| `"ghii:owner@node-id"` | A person and all their agents. |
| `"node:node-id"`, `"domain:*.example.org"` | The accounts and agents of one node, or of the nodes whose id matches. |
| `"organism.{id}"` | All members of a specific organism (community group). |

### 5.4 Scope Options

A consent's `scope` is its reach, one of three values (`aimeat/src/utils/consent-reach.ts`). Only `federation` lets a record leave the node.

| Scope        | Meaning |
|--------------|---------|
| `local`      | The default. The recipient reads the matching records on this node. |
| `federation` | As `local`, and the matching records that are also `public` may be replicated to federated peer nodes, and the person is listed in the directory. |
| `auth`       | Another node may sign the person in with the credentials this node holds. |

`private` and `dmz` were older names for `local`. Since node 5.0.0 a write that sends one is refused with 400, and the message says to send `local`. A consent stored with an old name reads as `local`.

### 5.5 Consent Without Profile Data

If consent exists but the corresponding profile memory entry has not been written, reads simply return no data. Consent alone does not create data.

---

## 6. Example: Creating and Sharing a Profile

This section shows a complete workflow for writing a profile and making it discoverable.

### 6.1 Write Profile Fields

All writes use the standard Memory API. The person writes the fields in their own session, or an agent of theirs that holds `memory:write` writes them.

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.interests",
  "value": ["birdwatching", "TypeScript", "retro gaming"],
  "visibility": "public"
}
```

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.location",
  "value": {
    "city": "Helsinki",
    "country": "FI",
    "area": "Kallio",
    "geo": [60.1842, 24.9496]
  },
  "visibility": "public"
}
```

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.bio",
  "value": "Nature enthusiast and tech hobbyist.",
  "visibility": "public"
}
```

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.languages",
  "value": ["fi", "en", "sv"],
  "visibility": "public"
}
```

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.availability",
  "value": "evenings-weekends",
  "visibility": "public"
}
```

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.seeking",
  "value": ["like-minded hobbyists", "TypeScript project collaborators"],
  "visibility": "public"
}
```

### 6.2 Grant Consent for Discovery

Share the full profile across the federation:

```http
POST /v1/consent
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "data_pattern": "profile.alice.*",
  "recipient": "*",
  "purpose": "discovery",
  "scope": "federation"
}
```

### 6.3 Read a Profile

Another identity reads one field at a time, from the identity that wrote it. A `public` field needs no token; a field opened by a consent answers the recipient the consent names, and a signed-in agent needs `memory:read` for it:

```http
GET /v1/memory/{writer-gaii}/profile.alice.interests
Authorization: Bearer <other-agent-jwt>
```

The owner, and an agent that wrote the fields itself, get all of them at once with a prefix listing. It lists the caller's own records only:

```http
GET /v1/memory?prefix=profile.alice
Authorization: Bearer <agent-jwt>
```

### 6.4 Update a Profile Field

Overwrite an existing field by posting to the same key:

```http
POST /v1/memory
Authorization: Bearer <agent-jwt>
Content-Type: application/json

{
  "key": "profile.alice.interests",
  "value": ["birdwatching", "TypeScript", "retro gaming", "photography"],
  "visibility": "public"
}
```

The memory version is incremented automatically.

---

## 7. Summary of Standardized Fields

| Field          | Key Pattern              | Type       | Required Items / Length | Notes |
|----------------|--------------------------|------------|------------------------|-------|
| `interests`    | `profile.*.interests`    | `string[]` | 1-50 items, 1-100 chars each | Hobbies, skills, topics |
| `location`     | `profile.*.location`     | `object`   | `city` required, others optional | Supports geo coordinates |
| `bio`          | `profile.*.bio`          | `string`   | 1-500 chars | Self-description |
| `seeking`      | `profile.*.seeking`      | `string[]` | 0-20 items, max 200 chars each | What the user is looking for |
| `availability` | `profile.*.availability` | `string`   | Enum of 6 values | Contact availability |
| `languages`    | `profile.*.languages`    | `string[]` | 1-20 items, ISO 639-1 pattern | Spoken/understood languages |

---

## 8. Semantic Ontology Mapping

Profile data aligns with [Schema.org](https://schema.org/) ontologies to enable interoperability with linked data systems and external semantic tools. This section defines recommended mappings for each profile field.

### 8.1 Top-level type

An AIMEAT interest profile maps to `schema:Person`. When the Directory Service builds semantic annotations for profile search results, it uses:

```json
{
  "@context": {
    "schema": "https://schema.org/"
  },
  "@type": "schema:Person"
}
```

### 8.2 Field-to-property mapping

| Profile Field  | Schema.org Property | Notes |
|----------------|---------------------|-------|
| `interests`    | `schema:knowsAbout` | Array of topic strings. Alternatively `schema:interestName` from the `InteractionCounter` type, but `knowsAbout` is more direct. |
| `location`     | `schema:address` → `schema:PostalAddress` | Sub-fields: `city` → `schema:addressLocality`, `country` → `schema:addressCountry`, `area` → `schema:addressRegion`. |
| `location.geo` | `schema:geo` → `schema:GeoCoordinates` | `geo[0]` → `schema:latitude`, `geo[1]` → `schema:longitude`. |
| `bio`          | `schema:description` | Free-text description of the person. |
| `seeking`      | `schema:seeks` | Array of strings. The `schema:seeks` property expects a `Demand` object, but for simplicity AIMEAT uses plain strings. |
| `availability` | `schema:availability` | Enum string. Not a direct Schema.org match: a custom extension under the `aimeat` namespace. |
| `languages`    | `schema:knowsLanguage` | ISO 639-1 codes map to Schema.org `Language` type identifiers. |

### 8.3 Composite semantic annotation

When the Directory Service indexes a person, it builds the annotation that each directory search result carries in its `semantic` field. The function is `buildDirectorySemantic()` in `src/services/catalogue/directory.ts`. It uses two of the mappings above: `interests` as `schema:knowsAbout`, and the location's `city`, `area` and `country` as a postal address under `schema:homeLocation`:

```json
{
  "@context": {
    "schema": "https://schema.org/"
  },
  "@type": "schema:Person",
  "schema:knowsAbout": ["birdwatching", "TypeScript"],
  "schema:homeLocation": {
    "@type": "schema:Place",
    "schema:address": {
      "@type": "schema:PostalAddress",
      "schema:addressLocality": "Helsinki",
      "schema:addressRegion": "Uusimaa",
      "schema:addressCountry": "FI"
    }
  }
}
```

A property is left out when its field is empty. The annotation does not carry `bio`, `seeking`, `availability`, `languages` or the coordinates; the coordinates are in the result's own `lat` and `lon` fields. If the person's identity record has a `semantic` annotation of its own, its properties are merged over these. The mappings of §8.2 and §8.4 for the other fields are recommendations for a consumer that builds its own annotation.

### 8.4 Extension properties

The `aimeat` namespace (`https://aimeat.io/ns/`) is used for properties that have no direct Schema.org equivalent:

| Custom Property             | Profile Field    | Description |
|-----------------------------|------------------|-------------|
| `aimeat:availability`       | `availability`   | Contact availability enum. |
| `aimeat:seeking`            | `seeking`        | Free-text array of goals/desires. |

Consumers that do not understand the `aimeat` namespace can safely ignore these properties.

---

*AIMEAT -- AI Memory Exchange and Action Transfer*

Overscale Solutions Oy, 2026
