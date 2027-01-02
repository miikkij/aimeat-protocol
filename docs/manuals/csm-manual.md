# CSM Manual -- Community Service Manifest

*AIMEAT Protocol -- Guide for Humans and AI*

---

## 1. What is CSM?

A **Community Service Manifest** (CSM) is a small YAML file that describes the shape of a community service. Think of it as a recipe card: it tells an AI assistant what data a service collects, what the privacy rules are, how moderation works, and how things should look on screen. You write the recipe, AI does the cooking.

CSM requires no programming, no servers, and no technical background. You describe *what* your community service is -- a hobby directory, a marketplace, a dating board, a news feed -- and AI takes it from there: generating forms, validating input and building views. The node itself checks one part: every record written under the service's keys must match `data_schema` (section 6, step 3). The privacy, retention and moderation rules in a CSM are instructions for the AI or the app that builds the service; the node stores them and does not act on them (sections 4.5 and 4.6). If you can fill out a form, you can write a CSM.

---

## 2. 60-Second Quickstart

Here is the smallest useful CSM -- a hobby directory in ten lines:

```yaml
csm: "1.0"
service:
  name: "Harrastehakemisto"
  type: "directory"
  description: "Find hobbies and like-minded people near you"
  locale: "fi"

data_schema:
  required:
    interests:
      type: array
      items: { type: string }
      minItems: 1
    location:
      type: object
      properties:
        city: { type: string }
      required: [city]
```

That is a complete, working CSM. You give this file to your AI assistant, and it already knows to ask users for their interests and city, display results as a browsable list, and treat the data as a community directory. Everything not specified -- consent defaults, moderation thresholds, UI layout -- falls back to sensible protocol defaults.

You can stop here and have a working service. Or you can keep reading to learn every knob and dial available.

---

## 3. Creating CSM with AI

CSM is designed so that both humans and AI can author it. The most natural way to create a CSM is to describe what you want in plain language and let your AI assistant generate the YAML.

### Example 1: Finnish hobby club

**You say:**

> "Haluan perustaa harrastekerhon Tapiolaan. Ihmiset kertovat kiinnostuksen kohteistaan ja milloin heille sopii. Näytetään samalla alueella asuvat samanhenkiset ihmiset."

**AI generates:**

```yaml
csm: "1.0"
service:
  name: "Tapiolan Harrastekerho"
  type: "directory"
  description: "Löydä harrastuksia ja samanhenkisiä ihmisiä Tapiolasta"
  locale: "fi"

schema_mode: "open"

data_schema:
  required:
    interests:
      type: array
      items: { type: string }
      minItems: 1
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string, default: "FI" }
      required: [city]
  optional:
    bio: { type: string, maxLength: 500 }
    availability:
      type: string
      enum: ["anytime", "mornings", "evenings", "weekends", "evenings-weekends"]
    seeking: { type: array, items: { type: string } }

consent_requirements:
  visibility_default: "federation"
  requires_consent: true
  consent_purpose: "community-discovery"
  data_retention: "until_revoked"

moderation:
  flags_enabled: true
  auto_hide_threshold: 5
  appeals_enabled: false

ui_hints:
  list_view: ["displayName", "interests", "location.city"]
  detail_view: ["displayName", "bio", "interests", "location", "availability", "seeking"]
  search_fields: ["interests", "location.city", "location.area"]
```

**Why the AI chose these fields:** You mentioned interests, availability, and location. The AI added `bio` and `seeking` as optional fields because hobby groups benefit from self-description. It set `schema_mode: "open"` so users or other AI agents can add custom fields later (e.g., skill level, preferred language). Consent is set to `requires_consent: true` because the service stores personal data.

### Example 2: Vintage electronics marketplace

**You say:**

> "Create a marketplace for vintage electronics. Sellers list items with price, condition, and photos. Buyers can search by category."

**AI generates:**

```yaml
csm: "1.0"
service:
  name: "Vintage Electronics Market"
  type: "marketplace"
  description: "Buy and sell vintage electronics"
  locale: "en"

schema_mode: "open"

data_schema:
  required:
    title:
      type: string
      minLength: 3
      maxLength: 200
    price:
      type: object
      properties:
        amount: { type: number, minimum: 0 }
        currency: { type: string, default: "EUR" }
      required: [amount]
    category:
      type: string
      enum: ["computers", "audio", "video", "gaming", "phones", "components", "other"]
    seller_gaii:
      type: string
  optional:
    description: { type: string, maxLength: 2000 }
    images: { type: array, items: { type: string }, maxItems: 10 }
    condition: { type: string, enum: ["new", "like_new", "good", "fair", "poor"] }
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string }
    shipping_options: { type: array, items: { type: string } }
    tags: { type: array, items: { type: string }, maxItems: 10 }

consent_requirements:
  visibility_default: "federation"
  requires_consent: true
  consent_purpose: "marketplace-listing"
  data_retention: "until_revoked"

moderation:
  flags_enabled: true
  auto_hide_threshold: 3
  appeals_enabled: true

ui_hints:
  list_view: ["title", "price.amount", "price.currency", "category", "condition"]
  detail_view: ["title", "description", "price", "category", "condition", "images", "location", "shipping_options", "seller_gaii"]
  search_fields: ["title", "category", "tags", "location.city"]
```

**Why the AI chose these fields:** The price is a money amount with a currency, stored as data on the listing. The CSM does not take payment: when a buyer pays, the app sells through the node's checkout (section 4.7). Categories were tailored to vintage electronics instead of the generic marketplace defaults. The `schema_mode: "open"` allows sellers to add custom fields like `year_manufactured` or `brand` without changing the CSM.

### Example 3: Dating with strict privacy

**You say:**

> "Add a dating feature with strict privacy. Age ranges only, no exact ages. Anonymous browsing. Profiles auto-expire after 90 days."

**AI generates:**

```yaml
csm: "1.0"
service:
  name: "Kohtaamispaikka"
  type: "directory"
  description: "Privacy-first dating directory with anonymous browsing"
  locale: "fi"

schema_mode: "strict"

data_schema:
  required:
    display_name:
      type: string
      minLength: 2
      maxLength: 50
    age_range:
      type: string
      enum: ["18-25", "26-35", "36-45", "46-55", "56+"]
    looking_for:
      type: array
      items: { type: string, enum: ["friendship", "dating", "relationship", "activity_partner"] }
      minItems: 1
    interests:
      type: array
      items: { type: string }
      minItems: 1
      maxItems: 15
  optional:
    bio: { type: string, maxLength: 500 }
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string }
    availability: { type: string, enum: ["anytime", "weekdays", "evenings", "weekends"] }
    languages: { type: array, items: { type: string }, maxItems: 5 }
    values: { type: array, items: { type: string }, maxItems: 10 }

consent_requirements:
  visibility_default: "dmz"
  requires_consent: true
  consent_purpose: "dating-discovery"
  data_retention: "90d"
  anonymous_browsing: true

moderation:
  flags_enabled: true
  auto_hide_threshold: 2
  appeals_enabled: true

ui_hints:
  list_view: ["display_name", "age_range", "interests", "location.city"]
  detail_view: ["display_name", "bio", "age_range", "looking_for", "interests", "location", "availability", "languages", "values"]
  search_fields: ["interests", "location.city", "looking_for", "age_range"]
```

**Why the AI chose these fields:** You said "strict privacy", so the AI used `schema_mode: "strict"` (no custom fields allowed), `visibility_default: "dmz"` (profiles only visible to verified community members, not the open federation), `anonymous_browsing: true`, and `data_retention: "90d"` to state how long a profile is kept. Age is a range enum, never an exact number. The moderation threshold is set low (2 flags) because dating services need aggressive moderation. Of these, the node enforces only `schema_mode` and the field rules; the app has to carry out the visibility, the 90 days and the threshold itself (sections 4.5 and 4.6 say how).

### Example 4: Quick prompt, minimal output

**You say:**

> "Community news board."

**AI generates:**

```yaml
csm: "1.0"
service:
  name: "Community News"
  type: "feed"
  description: "Community news feed with topic categorization"
  locale: "en"

data_schema:
  required:
    title: { type: string, minLength: 5, maxLength: 300 }
    content: { type: string, minLength: 10, maxLength: 10000 }
    author_gaii: { type: string }
    category:
      type: string
      enum: ["news", "announcement", "discussion", "event", "update", "question"]
```

Even a two-word prompt produces a valid CSM. AI fills in the sensible structure; you refine from there.

---

## 4. YAML Reference

This section documents every field in the CSM format. All fields use standard YAML syntax.

### 4.1 `csm` (required)

The CSM format version. Currently always `"1.0"`.

```yaml
csm: "1.0"
```

### 4.2 `service` (required)

Top-level metadata about the community service.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | yes | Human-readable service name. Can be in any language. |
| `type` | string | yes | A non-empty, free-form service type. Common examples follow. |
| `description` | string | yes | One-line summary of what this service does. |
| `version` | string | no | Version of this service definition. Defaults to `"1.0"`. |
| `author` | string | no | Who wrote the definition. |
| `semantic` | object | no | What the data means, as a JSON-LD `@context` and `@type`. Every prefix it uses must resolve; see the [CSM spec](../csm-spec.md), section 11. |
| `locale` | string | no | Primary language code (`"en"`, `"fi"`, `"sv"`, etc.). A note for whoever builds the service: the parser does not read it. |

**Common service types:**

| Type | Purpose | Example |
|------|---------|---------|
| `directory` | People or things listed for discovery | Hobby directory, dating profiles, video library |
| `marketplace` | Items for sale with prices | Flea market, vintage shop |
| `forum` | Threaded discussions | Opinion board, Q&A |
| `feed` | Chronological content stream | News feed, announcements |
| `dating` | Relationship-oriented directory | (Also works as `directory` with privacy flags) |
| `auction` | Time-limited bidding | Art auctions, estate sales |
| `opinion` | Polls and sentiment | Community polls, feedback boards |
| `media` | Video, audio, or image collections | Video directory, podcast library |

```yaml
service:
  name: "Kirpputori"
  type: "marketplace"
  description: "Osta ja myy tavaroita turvallisesti"
  locale: "fi"
```

### 4.3 `schema_mode` (optional)

Controls whether AI and users can add fields beyond what `data_schema` defines.

| Value | Meaning |
|-------|---------|
| `"open"` | Custom fields are allowed. AI can add fields like `year_manufactured` or `brand` while keeping the base schema intact. **This is the default.** |
| `"strict"` | Only the fields defined in `data_schema` are accepted. Use this for privacy-sensitive services like dating, where you want tight control over what data exists. |

```yaml
schema_mode: "strict"
```

### 4.4 `data_schema` (required)

The heart of the CSM. Defines what data each listing or profile contains.

**Structure:**

```yaml
data_schema:
  required:
    field_name:
      type: <type>
      # ...validation rules
  optional:
    field_name:
      type: <type>
      # ...validation rules
```

**Supported types:**

| Type | Description | Validation options |
|------|-------------|-------------------|
| `string` | Text value | `minLength`, `maxLength`, `enum`, `format` |
| `number`, `integer` | Numeric value | `minimum`, `maximum` |
| `boolean` | True/false | (none) |
| `array` | List of values | `items` (with nested type), `minItems`, `maxItems` |
| `object` | Nested structure | `properties`, `required` |

**String formats:** `uri`, `date-time`, `email`

**Every type** also takes `default` and `description`, which go into the schema as written. The node does not fill a default in when a write leaves the field out.

**Short form.** `min` and `max` work on every type that has limits: on a string they mean `minLength`/`maxLength`, on a number `minimum`/`maximum`, on an array `minItems`/`maxItems`. If a field states both forms, the long one wins.

**Required parts of an object.** Inside an object, a property is required unless it says `required: false` or has a `default`. To name the required properties yourself, give the object a list, as in `price` below: `required: [amount]`. The list then decides alone.

The node turns these rules into a JSON Schema and checks every write against it. A key not listed here (for example `pattern`) is accepted in the file and checks nothing.

**Examples of each type:**

```yaml
# Simple string with length limits
title:
  type: string
  minLength: 3
  maxLength: 200

# String with allowed values (enum)
condition:
  type: string
  enum: ["new", "like_new", "good", "fair", "poor"]

# Number with range
amount:
  type: number
  minimum: 0

# Boolean with default
anonymous:
  type: boolean
  default: false

# Array of strings
tags:
  type: array
  items: { type: string }
  maxItems: 10

# Array with enum items
looking_for:
  type: array
  items: { type: string, enum: ["friendship", "dating", "relationship"] }
  minItems: 1

# Nested object
price:
  type: object
  properties:
    amount: { type: number, minimum: 0 }
    currency: { type: string, default: "EUR" }
  required: [amount]

# Nested object with deeper structure (chapters in a video)
chapters:
  type: array
  items:
    type: object
    properties:
      title: { type: string }
      start_seconds: { type: number }
```

### 4.5 `consent_requirements` (optional)

States the privacy and data governance rules of the service. These fields tell AI how to handle user data.

**What the node does with them:** it reads them into the stored CSM (`services/csm/csm-parser.ts`) and acts on none of them. No write is refused because consent is missing, no record expires because of `data_retention`, and a record's visibility is whatever its own write sets, not `visibility_default`. The AI or app that builds the service carries them out:

- **Consent:** the app asks before it writes, and keeps the answer.
- **Retention:** a memory write can carry `ttl_hours` (at most 876000, a hundred years, counted from the creation of the record; `null` or no value means no end; `utils/memory-lifetime.ts`), and the node then stops serving the record when that time has passed and removes it. For `"90d"` the app writes each record with `ttl_hours: 2160`.
- **Visibility:** the app writes each record with the `visibility` it should have.

| Field | Type | Values | Description |
|-------|------|--------|-------------|
| `visibility_default` | string | `"private"`, `"local"`, `"dmz"`, `"federation"`, `"public"` | Who should see listings. `private` = only the person who wrote it. `local` = this node only. `dmz` = verified community members only. `federation` = all connected nodes (the parser's default). `public` = anyone, without signing in. Declared only: the app sets the visibility on each write. |
| `requires_consent` | boolean | `true` / `false` | Whether users must explicitly agree before their data is stored. Should be `true` for any service holding personal data. Declared only: the app asks. |
| `consent_purpose` | string | free text | Human-readable label for what the data is used for, for the app to show during consent. |
| `data_retention` | string | `"until_revoked"`, `"90d"`, `"365d"`, etc. | How long data should be kept. `until_revoked` means until the user deletes it. Declared only: the node expires a record only when its write carries `ttl_hours`. |
| `anonymous_browsing` | boolean | `true` / `false` | Whether users can browse listings without revealing their identity. A note for whoever builds the service: the parser does not read it. |
| `anonymous_option` | boolean | `true` / `false` | Whether users can post content anonymously. A note for whoever builds the service: the parser does not read it. |

```yaml
consent_requirements:
  visibility_default: "dmz"
  requires_consent: true
  consent_purpose: "dating-discovery"
  data_retention: "90d"
  anonymous_browsing: true
```

### 4.6 `moderation` (optional)

States the community safety rules of the service. Every service with user-generated content should have moderation.

**What the node does with them:** it stores them with the CSM and acts on none of them. The node's own flag counting does not read a CSM: when something is flagged, it counts as hidden at the threshold of its organism, or else at the node-wide setting `AIMEAT_AUTO_HIDE_THRESHOLD` (default 5; `routes/flags.ts`). A CSM's `auto_hide_threshold` is for the app to apply when it lists records.

| Field | Type | Description |
|-------|------|-------------|
| `flags_enabled` | boolean | Whether community members should be able to flag inappropriate content. Declared only. |
| `auto_hide_threshold` | integer | Number of flags before the app should hide a listing pending review. Lower = stricter. Dating services typically use 2; general directories use 5. Declared only: the node uses its own threshold, above. |
| `appeals_enabled` | boolean | Whether users should be able to appeal moderation decisions. Declared only. |

```yaml
moderation:
  flags_enabled: true
  auto_hide_threshold: 3
  appeals_enabled: true
```

### 4.7 Prices and payment are not part of a CSM

A CSM describes data. It does not take payment, hold money or charge a fee. A price that belongs to a listing is a data field, like `price: { amount, currency }` in the marketplace template, and the node checks it like any other field.

When something is sold on the node, the sale goes through the node's checkout:

- A **money price** is paid with a payment provider the seller connects (for example their own Stripe account, set with `aimeat_commerce_psp_set`). The thing sold is an offer, an app tool or an extension action with that price.
- Every offer, app tool, app, extension action and EXCHANGE listing also has a **pacing amount** in morsels per use. A morsel paces how much a person's agents do. It is never a price, a fee or a currency, so a CSM states no fee in morsels.

The parser reads no `economy` block. Earlier versions of this manual showed one with `listing_fee_morsels` and `escrow_*` fields; the node never acted on it, and the templates no longer contain it. Leave it out. For connecting an outside payment API to an integration, see the [MSM Manual](./msm-manual.md).

### 4.8 `scoring` (optional)

Content ranking rules for feeds and news services. The node does not act on this block: it is a statement of intent for whoever builds the service.

| Field | Type | Description |
|-------|------|-------------|
| `freshness_weight` | number (0-1) | How much recency matters in ranking. |
| `engagement_weight` | number (0-1) | How much interaction (views, replies) matters. |
| `relevance_weight` | number (0-1) | How much topic match matters. |
| `decay_half_life_hours` | number | How quickly old content drops in ranking. |

```yaml
scoring:
  freshness_weight: 0.6
  engagement_weight: 0.3
  relevance_weight: 0.1
  decay_half_life_hours: 24
```

### 4.9 `limits` (optional)

File and upload constraints for media services. The node does not act on this block either; put an upload limit where the upload happens.

| Field | Type | Description |
|-------|------|-------------|
| `max_file_size_mb` | number | Maximum upload size in megabytes. |
| `allowed_formats` | array | List of accepted file extensions. |

```yaml
limits:
  max_file_size_mb: 5000
  allowed_formats: ["mp4", "webm", "mov", "avi"]
```

### 4.10 `ui_hints` (optional)

Suggestions for how AI should render the service. These are hints, not commands -- AI uses them as guidance when building views.

| Field | Type | Description |
|-------|------|-------------|
| `list_view` | array | Fields to show in the browse/list view (the card or row). |
| `detail_view` | array | Fields to show on the full detail page. |
| `search_fields` | array | Fields that should be searchable/filterable. |
| `sort_options` | array | Fields available for sorting. |
| `card_image_field` | string | Field name to use as the card thumbnail. |

Use dot notation for nested fields: `"price.amount"`, `"location.city"`.

```yaml
ui_hints:
  list_view: ["title", "price.amount", "price.currency", "category"]
  detail_view: ["title", "description", "price", "images", "location"]
  search_fields: ["title", "category", "tags"]
  card_image_field: "thumbnail_url"
```

---

## 5. Service Types Gallery

This section shows complete, real-world CSM files for each major service type. These are taken directly from the AIMEAT example library.

### 5.1 Directory -- Harrastehakemisto (Hobby Directory)

A Finnish hobby directory where people list their interests and find others nearby.

```yaml
csm: "1.0"
service:
  name: "Harrastehakemisto"
  type: "directory"
  description: "Löydä harrastuksia ja samanhenkisiä ihmisiä läheltäsi"
  locale: "fi"

schema_mode: "open"

data_schema:
  required:
    interests:
      type: array
      items: { type: string }
      minItems: 1
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string, default: "FI" }
      required: [city]
  optional:
    bio: { type: string, maxLength: 500 }
    availability:
      type: string
      enum: ["anytime", "mornings", "evenings", "weekends", "evenings-weekends"]
    seeking: { type: array, items: { type: string } }

consent_requirements:
  visibility_default: "federation"
  requires_consent: true
  consent_purpose: "community-discovery"
  data_retention: "until_revoked"

moderation:
  flags_enabled: true
  auto_hide_threshold: 5
  appeals_enabled: false

ui_hints:
  list_view: ["displayName", "interests", "location.city"]
  detail_view: ["displayName", "bio", "interests", "location", "availability", "seeking"]
  search_fields: ["interests", "location.city", "location.area"]
```

**What makes it tick:** Minimal required fields (interests + city) keep the barrier to entry low. Open schema lets users organically add fields like skill level or group size. Visibility is `federation` so hobbyists from neighboring nodes can discover each other.

### 5.2 Marketplace -- Kirpputori (Flea Market)

A general buy-and-sell marketplace: listings with a money price, a condition and shipping options.

```yaml
csm: "1.0"
service:
  name: "marketplace"
  type: "marketplace"
  description: "Buy and sell items: listings with a money price, a condition and shipping options"
  locale: "en"

schema_mode: "open"

data_schema:
  required:
    title:
      type: string
      minLength: 3
      maxLength: 200
    price:
      type: object
      properties:
        amount: { type: number, minimum: 0 }
        currency: { type: string, default: "EUR" }
      required: [amount]
    category:
      type: string
      enum: ["electronics", "clothing", "home", "vehicles", "services", "other"]
    seller_gaii:
      type: string
  optional:
    description: { type: string, maxLength: 2000 }
    images: { type: array, items: { type: string }, maxItems: 10 }
    condition: { type: string, enum: ["new", "like_new", "good", "fair", "poor"] }
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string }
    shipping_options: { type: array, items: { type: string } }
    tags: { type: array, items: { type: string }, maxItems: 10 }

consent_requirements:
  visibility_default: "federation"
  requires_consent: true
  consent_purpose: "marketplace-listing"
  data_retention: "until_revoked"

moderation:
  flags_enabled: true
  auto_hide_threshold: 3
  appeals_enabled: true

ui_hints:
  list_view: ["title", "price.amount", "price.currency", "category", "condition"]
  detail_view: ["title", "description", "price", "category", "condition", "images", "location", "shipping_options", "seller_gaii"]
  search_fields: ["title", "category", "tags", "location.city"]
```

**What makes it tick:** `price` is an object with an amount and a currency, so a listing states a money price as data. Selling the item goes through the node's checkout (section 4.7); the CSM itself takes no payment and charges no fee. Moderation threshold is tighter (3 flags) because financial transactions demand higher trust. Appeals are enabled so legitimate sellers can contest flags.

### 5.3 Dating -- Kohtaamispaikka (Meeting Place)

A privacy-first dating directory with anonymous browsing and profiles kept for 90 days.

```yaml
csm: "1.0"
service:
  name: "dating-directory"
  type: "directory"
  description: "Privacy-first dating profile directory with DMZ visibility and anonymous browsing"
  locale: "en"

schema_mode: "strict"

data_schema:
  required:
    display_name:
      type: string
      minLength: 2
      maxLength: 50
    age_range:
      type: string
      enum: ["18-25", "26-35", "36-45", "46-55", "56+"]
    looking_for:
      type: array
      items: { type: string, enum: ["friendship", "dating", "relationship", "activity_partner"] }
      minItems: 1
    interests:
      type: array
      items: { type: string }
      minItems: 1
      maxItems: 15
  optional:
    bio: { type: string, maxLength: 500 }
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string }
    availability: { type: string, enum: ["anytime", "weekdays", "evenings", "weekends"] }
    languages: { type: array, items: { type: string }, maxItems: 5 }
    values: { type: array, items: { type: string }, maxItems: 10 }

consent_requirements:
  visibility_default: "dmz"
  requires_consent: true
  consent_purpose: "dating-discovery"
  data_retention: "90d"
  anonymous_browsing: true

moderation:
  flags_enabled: true
  auto_hide_threshold: 2
  appeals_enabled: true

ui_hints:
  list_view: ["display_name", "age_range", "interests", "location.city"]
  detail_view: ["display_name", "bio", "age_range", "looking_for", "interests", "location", "availability", "languages", "values"]
  search_fields: ["interests", "location.city", "looking_for", "age_range"]
```

**What makes it tick:** Three privacy rules work together. First, `schema_mode: "strict"` prevents any unexpected fields from creeping in -- only the defined fields exist, and the node refuses a write with any other. Second, `visibility_default: "dmz"` says profiles stay within the verified community rather than being broadcast across the federation. Third, `anonymous_browsing: true` says people can look before they reveal themselves. The 90-day retention and the lowest moderation threshold (2 flags) say stale profiles go and inappropriate behavior is caught fast. Only the first is enforced by the node; the app writes each profile with `visibility` and `ttl_hours: 2160`, and applies the threshold itself (sections 4.5 and 4.6).

### 5.4 Auction -- Huutokauppa

Time-limited auctions with a starting price, an optional reserve and buy-now price, and an end time.

```yaml
csm: "1.0"
service:
  name: "auction"
  type: "marketplace"
  description: "Time-limited auction listings with a starting price, an optional reserve and buy-now price, and an end time"
  locale: "en"

schema_mode: "strict"

data_schema:
  required:
    title:
      type: string
      minLength: 5
      maxLength: 200
    description:
      type: string
      minLength: 10
      maxLength: 3000
    starting_price:
      type: object
      properties:
        amount: { type: number, minimum: 0 }
        currency: { type: string, default: "EUR" }
      required: [amount]
    category:
      type: string
      enum: ["art", "collectibles", "electronics", "antiques", "vehicles", "real_estate", "other"]
    seller_gaii:
      type: string
    ends_at:
      type: string
      format: date-time
  optional:
    reserve_price:
      type: object
      properties:
        amount: { type: number, minimum: 0 }
        currency: { type: string }
    buy_now_price:
      type: object
      properties:
        amount: { type: number, minimum: 0 }
        currency: { type: string }
    images: { type: array, items: { type: string }, maxItems: 20 }
    condition: { type: string, enum: ["new", "like_new", "good", "fair", "poor"] }
    location:
      type: object
      properties:
        city: { type: string }
        country: { type: string }
    shipping_options: { type: array, items: { type: string } }
    provenance: { type: string, maxLength: 1000 }

consent_requirements:
  visibility_default: "federation"
  requires_consent: true
  consent_purpose: "auction-listing"
  data_retention: "365d"

moderation:
  flags_enabled: true
  auto_hide_threshold: 2
  appeals_enabled: true

ui_hints:
  list_view: ["title", "starting_price.amount", "starting_price.currency", "category", "ends_at"]
  detail_view: ["title", "description", "starting_price", "reserve_price", "buy_now_price", "category", "condition", "images", "location", "ends_at", "provenance"]
  search_fields: ["title", "category", "location.city"]
```

**What makes it tick:** Auctions require `ends_at` (a datetime) as a required field -- every auction has a deadline. `reserve_price` is optional so sellers can set a hidden floor. `provenance` lets art and antique sellers document item history. The strict schema reflects the higher stakes of an auction. The bidding rules (a minimum increment, who wins) and the payment belong to the app or extension that runs the auction; the CSM holds the listing.

### 5.5 News Feed

A community news feed with content scoring and topic categories.

```yaml
csm: "1.0"
service:
  name: "news-feed"
  type: "feed"
  description: "Community news feed with freshness scoring and topic categorization"
  locale: "en"

schema_mode: "open"

data_schema:
  required:
    title: { type: string, minLength: 5, maxLength: 300 }
    content: { type: string, minLength: 10, maxLength: 10000 }
    author_gaii: { type: string }
    category:
      type: string
      enum: ["news", "announcement", "discussion", "event", "update", "question"]
  optional:
    summary: { type: string, maxLength: 500 }
    source_url: { type: string, format: uri }
    tags: { type: array, items: { type: string }, maxItems: 10 }
    images: { type: array, items: { type: string }, maxItems: 5 }
    location:
      type: object
      properties:
        city: { type: string }
        region: { type: string }
        country: { type: string }
    priority: { type: string, enum: ["normal", "important", "urgent"] }
    expires_at: { type: string, format: date-time }

consent_requirements:
  visibility_default: "federation"
  requires_consent: false
  consent_purpose: "news-distribution"
  data_retention: "365d"

moderation:
  flags_enabled: true
  auto_hide_threshold: 5
  appeals_enabled: true

scoring:
  freshness_weight: 0.6
  engagement_weight: 0.3
  relevance_weight: 0.1
  decay_half_life_hours: 24

ui_hints:
  list_view: ["title", "category", "author_gaii", "summary"]
  detail_view: ["title", "content", "category", "author_gaii", "tags", "source_url", "images", "location"]
  search_fields: ["title", "content", "tags", "category", "location.city"]
```

**What makes it tick:** The `scoring` block gives AI a formula for ranking content. Freshness dominates at 60%, so new posts appear first. The 24-hour decay half-life means yesterday's news drops to half relevance. `requires_consent: false` because news is public content, not personal data. The `expires_at` optional field lets announcements auto-remove after their relevance window.

### 5.6 Opinion Board / Forum

A discussion forum with anonymous posting and embedded polls.

```yaml
csm: "1.0"
service:
  name: "opinion-board"
  type: "forum"
  description: "Public opinion board with optional anonymous posting and structured discussions"
  locale: "en"

schema_mode: "open"

data_schema:
  required:
    title: { type: string, minLength: 3, maxLength: 200 }
    body: { type: string, minLength: 10, maxLength: 5000 }
    topic:
      type: string
      enum: ["general", "politics", "technology", "environment", "culture", "economy", "health", "education"]
  optional:
    author_display_name: { type: string, maxLength: 50 }
    anonymous: { type: boolean, default: false }
    tags: { type: array, items: { type: string }, maxItems: 5 }
    poll:
      type: object
      properties:
        question: { type: string }
        options: { type: array, items: { type: string }, minItems: 2, maxItems: 10 }
        expires_at: { type: string, format: date-time }
    reply_to: { type: string }
    sentiment: { type: string, enum: ["positive", "negative", "neutral", "mixed"] }

consent_requirements:
  visibility_default: "federation"
  requires_consent: false
  consent_purpose: "public-discussion"
  data_retention: "until_revoked"
  anonymous_option: true

moderation:
  flags_enabled: true
  auto_hide_threshold: 3
  appeals_enabled: true

ui_hints:
  list_view: ["title", "topic", "author_display_name", "anonymous"]
  detail_view: ["title", "body", "topic", "author_display_name", "tags", "poll", "sentiment"]
  search_fields: ["title", "body", "tags", "topic"]
```

**What makes it tick:** The `anonymous_option: true` in consent and the `anonymous` boolean field work together -- when someone posts anonymously, their identity is not stored or displayed. The `poll` object lets any post include an embedded poll with multiple options and an expiry. The `reply_to` field enables threading: a post can reference another post's ID to create discussion chains. `sentiment` lets AI or users tag the emotional tone of contributions.

### 5.7 Video Directory

A community media library with chapters, transcripts, and format limits.

```yaml
csm: "1.0"
service:
  name: "video-directory"
  type: "directory"
  description: "Community video directory with categorization and size limits"
  locale: "en"

schema_mode: "open"

data_schema:
  required:
    title: { type: string, minLength: 3, maxLength: 200 }
    video_url: { type: string, format: uri }
    creator_gaii: { type: string }
    category:
      type: string
      enum: ["tutorial", "entertainment", "documentary", "music", "news", "sports", "education", "other"]
  optional:
    description: { type: string, maxLength: 2000 }
    thumbnail_url: { type: string, format: uri }
    duration_seconds: { type: number, minimum: 1 }
    tags: { type: array, items: { type: string }, maxItems: 15 }
    language: { type: string }
    resolution: { type: string, enum: ["360p", "480p", "720p", "1080p", "4k"] }
    file_size_mb: { type: number, minimum: 0, maximum: 5000 }
    transcript: { type: string, maxLength: 50000 }
    chapters:
      type: array
      items:
        type: object
        properties:
          title: { type: string }
          start_seconds: { type: number }
    license: { type: string, enum: ["cc-by", "cc-by-sa", "cc-by-nc", "cc0", "all-rights-reserved"] }

consent_requirements:
  visibility_default: "federation"
  requires_consent: false
  consent_purpose: "video-sharing"
  data_retention: "until_revoked"

moderation:
  flags_enabled: true
  auto_hide_threshold: 3
  appeals_enabled: true

limits:
  max_file_size_mb: 5000
  allowed_formats: ["mp4", "webm", "mov", "avi"]

ui_hints:
  list_view: ["title", "category", "creator_gaii", "duration_seconds", "thumbnail_url"]
  detail_view: ["title", "description", "video_url", "category", "creator_gaii", "tags", "duration_seconds", "resolution", "language", "chapters", "license"]
  search_fields: ["title", "description", "tags", "category", "language"]
```

**What makes it tick:** The `limits` block states the upload constraints (5 GB max, specific formats) for whoever builds the upload; the node does not enforce it. `chapters` let creators mark sections with timestamps, and `transcript` enables full-text search across spoken content. The `license` field makes content rights explicit -- AI can use this to filter reusable content or warn about restricted material.

---

## 6. How AI Uses Your CSM

When you give a CSM file to an AI assistant, here is what happens:

**Step 1: AI reads the schema.** It looks at `data_schema` to understand what information the service needs. Required fields become mandatory questions; optional fields become follow-up prompts.

**Step 2: AI asks users the right questions.** For a hobby directory, AI asks about interests and location. For a marketplace, it asks about the item title, price, and condition. The field types guide how AI asks: an `enum` becomes a multiple-choice selector, an `array` becomes a list where users can add items, a `number` with `minimum: 0` tells AI to reject negative values.

**Step 3: The node validates input.** When the service is registered, the node turns `data_schema` into a JSON Schema and locks it on the service's keys. Every write is checked against it: `minLength`, `maxLength`, `minItems`, `maxItems`, `minimum`, `maximum`, `enum` values and required fields. A title that is too short or a negative price is refused with the rule it broke, and AI asks the user to fix it.

**Step 4: AI checks consent.** If `requires_consent: true`, AI presents a consent screen explaining the `consent_purpose` and `data_retention` before storing any data. Users see exactly what they are agreeing to. This step is the AI's or the app's: the node does not refuse a write when consent is missing (section 4.5).

**Step 5: AI builds the interface.** The `ui_hints` guide layout: `list_view` fields appear in browse mode, `detail_view` fields appear when you click into an item, and `search_fields` become filter options. AI adapts these hints to whatever platform it is running on -- a chat interface, a web app, a mobile screen.

**Step 6: AI layers smart features on top.** Beyond the basic schema, AI adds intelligence that the CSM does not need to specify:
- **Marketplace:** Price trend analysis, similar item suggestions, seller reputation display.
- **Directory:** Compatibility scoring, location-based recommendations, activity suggestions.
- **Dating:** Match percentage based on shared interests and values, conversation starters.
- **News feed:** Personalized ranking using the `scoring` weights, duplicate detection, summarization.
- **Auction:** Bid timing advice, price history, sniping alerts.

The CSM defines *what* data exists. AI decides *how* to make it useful.

---

## 7. Extending Beyond the Spec

When `schema_mode` is `"open"` (the default), AI and users can add custom fields that go beyond the base schema. The base fields remain standardized and interoperable across the federation, while custom fields add domain-specific richness.

**Example: Vintage electronics marketplace**

The base marketplace CSM defines `title`, `price`, `category`, and `condition`. A vintage electronics community might add:

```yaml
# These custom fields coexist with the base schema
year_manufactured: 1987
brand: "Commodore"
model: "Amiga 500"
working_condition: "boots but no video output"
original_packaging: true
manual_included: false
```

AI recognizes these as custom extensions. It can display them, search them, and even use them for smart features (e.g., grouping items by decade), all while the base `title`, `price`, and `category` fields keep the listing compatible with any other marketplace node in the federation.

**When to use strict mode instead:**

Set `schema_mode: "strict"` when you need tight control over what data exists. This is important for:
- **Dating services** -- you do not want unexpected fields leaking personal information.
- **Auctions** -- the bidding logic depends on a predictable schema.
- **Compliance-sensitive services** -- where every field must be documented and approved.

In strict mode, any field not defined in `data_schema` is rejected.

---

## 8. Sharing CSMs

A CSM file is just a `.yaml` file. You can share it the same way you share any document:

- **Give it to another community.** They save it, point their AI at it, and they have the same service running in their node. A Finnish `Harrastehakemisto` CSM works identically when deployed by a Swedish node or a Japanese node -- the schema is universal, only the content language changes.

- **Federation.** A CSM registered with `federate: true` takes part in the catalogue sync with peer nodes that accept your catalogue: the actions tagged to the service (`csm:<name>`, or a category equal to the service type) are sent to them. The listings themselves are memory records, and each one reaches another node only as its own visibility allows. Two nodes that run the same base schema can read each other's records field for field; whether another node shows your listings in its own search is up to that node.

- **Forking and customizing.** Copy a CSM, change the `service.name`, adjust the categories or fields, and you have a new service. The video directory CSM becomes a podcast library by swapping `video_url` for `audio_url` and adjusting the `allowed_formats`.

- **Community libraries.** Collections of CSM files can be published and shared. An aimeat node operator might maintain a gallery of CSMs that community members can browse and activate with a single prompt to their AI assistant.

**Registering on a node.** The owner registers a CSM with `POST /v1/csm` (raw YAML with `Content-Type: text/yaml`, or JSON `{ "yaml": "..." }`), at most 1024 kB. A new CSM's name gets the owner's account name and a dot in front (for the account `alice`, `alice.` before the name) when it does not already carry them, and the answer gives the final name. The node compiles `data_schema` into a JSON Schema and locks it on the memory keys that start with `csm.<service name>`, so every record written there with `POST /v1/memory` is checked. `GET /v1/csm/templates` lists the built-in templates and `GET /v1/csm/templates/{type}` returns one as YAML to start from. An AI connected over MCP does the same with the tool `aimeat_csm` (actions `list`, `get`, `versions`, `templates`, `from_sample`, `create`, `update`, `set_visibility` and `delete`, and `lock_get`, `lock_set` and `lock_remove` for a schema lock on a memory key; `services/csm/csm-service.ts`, `tool-catalog/definitions/csm.ts`).

For details on operating a node, managing multiple services, and federation configuration, see the [Service Owner Manual](./service-owner-manual.md).

---

*CSM version 1.0 -- AIMEAT Protocol*
