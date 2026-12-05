/**
 * @file src/data/business-starter-package.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Example package "business-starter": a package that brings a shared place and a workspace
 *   with example rows, and no app. Installing it makes one place the installer owns ("My business")
 *   with one workspace ("Business basics"): the details of the business, what it sells and at what
 *   price, and its customers, each list with a few example rows, plus a space for notes.
 *
 *   WHY IT IS HERE. It is the smallest whole example of an install bundle that carries example rows
 *   (services/install/set-spec.ts `rows`, set-examples.ts): a person sees on the Packages page what a
 *   package of this kind makes before they install it, and after it what to say to their AI so that
 *   the examples become their own details (skill aimeat-package-fill). The content is invented and
 *   belongs to no trade; a package for one trade is made outside this repository, the same way.
 *
 *   ONE PART. The package's only component is the install bundle (a `memory` component whose JSON has
 *   `spec: "aimeat.install-bundle/1"`); installing a package that carries one runs the set install
 *   (services/install/bundle-owner.ts) instead of writing the component as a record.
 * @structure businessStarterPackage()
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 11).
 */
import type { ExamplePackageDef } from './example-packages.js';

const str = { type: 'string' };
const row = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', required, properties, additionalProperties: false });

/** A row space of the workspace: rows a person and their AI add to, read and change. */
const rowSpace = (name: string, namespace: string, indexOn: string[] = []) => ({
  name, schemaRef: `schema:business-starter/${name}@1`, namespace, backing: 'rows', cardinality: 'many', writeRole: 'member', versioned: false,
  ...(indexOn.length ? { indexOn } : {}),
});

const WORKSPACE = {
  key: 'basics',
  name: 'Business basics',
  readme: [
    '# Business basics',
    '',
    'The basics of one business in one place: who you are, what you sell and at what price, and who your customers are. Your AI reads these lists before it answers a question about your business.',
    '',
    '## What is current',
    '',
    'The rows here are examples from the package. Ask your AI to replace them with your own details.',
    '',
  ].join('\n'),
  manifest: {
    manifestVersion: '1.0', id: '', name: 'Business basics', kind: 'business-starter', language: 'en', status: 'active',
    summary: 'Who you are, what you sell and at what price, and who your customers are.',
    i18n: {
      en: {
        summary: 'Who you are, what you sell and at what price, and who your customers are.',
        'type.business': 'Business details', 'type.service': 'Services and prices', 'type.customer': 'Customers', 'type.page': 'Notes',
        'shared.business.name': 'Name', 'shared.business.what': 'What the business does', 'shared.business.address': 'Address', 'shared.business.phone': 'Phone', 'shared.business.email': 'Email', 'shared.business.opening_hours': 'Opening hours', 'shared.business.website': 'Website',
        'shared.services.name': 'Service', 'shared.services.price_eur': 'Price (EUR)', 'shared.services.minutes': 'Minutes', 'shared.services.notes': 'Notes',
        'shared.customers.name': 'Name', 'shared.customers.contact': 'Contact', 'shared.customers.notes': 'Notes',
      },
      fi: {
        summary: 'Kuka olet, mitä myyt ja mihin hintaan, ja keitä asiakkaasi ovat.',
        'type.business': 'Yrityksen tiedot', 'type.service': 'Palvelut ja hinnat', 'type.customer': 'Asiakkaat', 'type.page': 'Muistiinpanot',
        'shared.business.name': 'Nimi', 'shared.business.what': 'Mitä yritys tekee', 'shared.business.address': 'Osoite', 'shared.business.phone': 'Puhelin', 'shared.business.email': 'Sähköposti', 'shared.business.opening_hours': 'Aukioloajat', 'shared.business.website': 'Verkkosivu',
        'shared.services.name': 'Palvelu', 'shared.services.price_eur': 'Hinta (EUR)', 'shared.services.minutes': 'Minuutit', 'shared.services.notes': 'Lisätiedot',
        'shared.customers.name': 'Nimi', 'shared.customers.contact': 'Yhteystieto', 'shared.customers.notes': 'Lisätiedot',
      },
      es: {
        summary: 'Quién eres, qué vendes y a qué precio, y quiénes son tus clientes.',
        'type.business': 'Datos del negocio', 'type.service': 'Servicios y precios', 'type.customer': 'Clientes', 'type.page': 'Notas',
        'shared.business.name': 'Nombre', 'shared.business.what': 'A qué se dedica el negocio', 'shared.business.address': 'Dirección', 'shared.business.phone': 'Teléfono', 'shared.business.email': 'Correo', 'shared.business.opening_hours': 'Horario', 'shared.business.website': 'Sitio web',
        'shared.services.name': 'Servicio', 'shared.services.price_eur': 'Precio (EUR)', 'shared.services.minutes': 'Minutos', 'shared.services.notes': 'Notas',
        'shared.customers.name': 'Nombre', 'shared.customers.contact': 'Contacto', 'shared.customers.notes': 'Notas',
      },
    },
    objectTypes: [
      rowSpace('business', 'shared.business'),
      rowSpace('service', 'shared.services', ['name']),
      rowSpace('customer', 'shared.customers', ['name']),
      { name: 'page', schemaRef: 'schema:business-starter/page@1', namespace: 'shared.pages', mode: 'document', cardinality: 'many', backing: 'memory', writeRole: 'member', versioned: true },
    ],
  },
  schemas: {
    'shared.business': row(['name'], { name: str, what: str, address: str, phone: str, email: str, opening_hours: str, website: str }),
    'shared.services': row(['name'], { name: str, price_eur: { type: 'number', minimum: 0 }, minutes: { type: 'integer', minimum: 0 }, notes: str }),
    'shared.customers': row(['name'], { name: str, contact: str, notes: str }),
  },
  // Invented content: no real business, person, address or number.
  rows: {
    business: [
      { id: 'business', body: { name: 'Example Workshop', what: 'Bicycle repair and servicing', address: 'Example Street 1, 00100 Example Town', phone: '000 000 0000', email: 'hello@example.com', opening_hours: 'Monday to Friday 9 to 17' } },
    ],
    service: [
      { id: 'basic-service', body: { name: 'Basic service', price_eur: 49, minutes: 45, notes: 'Brakes, gears and tyre pressure checked and adjusted.' } },
      { id: 'puncture-repair', body: { name: 'Puncture repair', price_eur: 19, minutes: 20, notes: 'Includes a new inner tube.' } },
      { id: 'full-service', body: { name: 'Full service', price_eur: 119, minutes: 120, notes: 'Everything in the basic service, and the bearings and the chain.' } },
      { id: 'wheel-truing', body: { name: 'Wheel truing', price_eur: 25, minutes: 30 } },
    ],
    customer: [
      { id: 'alice', body: { name: 'Alice Example', contact: 'alice@example.com', notes: 'City bike. Comes in every spring.' } },
      { id: 'bob', body: { name: 'Bob Example', contact: 'bob@example.com', notes: 'Asked for an offer on a full service.' } },
      { id: 'carol', body: { name: 'Carol Example', contact: 'carol@example.com' } },
    ],
  },
};

const BUNDLE = {
  spec: 'aimeat.install-bundle/1',
  name: 'Business starter',
  packages: [],
  organisms: [{
    key: 'business',
    name: 'My business',
    description: 'A place of your own for the basics of your business. Only you read it until you invite somebody.',
    workspaces: [WORKSPACE],
  }],
  agents: [],
};

export function businessStarterPackage(): ExamplePackageDef {
  return {
    name: 'business-starter',
    description: 'A place of your own for the basics of a small business: who you are, what you sell and at what price, and who your customers are. It arrives with example rows, and your AI replaces them with your own details.',
    category: 'business',
    tags: ['business', 'starter', 'workspace', 'example'],
    visibility: 'public',
    // The "what you get" sheet: the outcome and what to ask one's AI once it is installed.
    manifest: JSON.stringify({
      sheet: {
        outcome: 'One place where your AI finds the basics of your business: your details, your services and prices, and your customers.',
        prompts: [
          'Fill in my own details in the place the Business starter package made.',
          'What do I charge for a basic service?',
        ],
      },
    }),
    components: [
      { id: 'install-bundle', type: 'memory', label: 'What the install makes', content: JSON.stringify(BUNDLE), dependencies: [] },
    ],
    templateListing: {
      title: 'Business starter (example)',
      description: 'An example of a package that brings a shared place and a workspace. Installing it makes a place you own, "My business", with one workspace: your business details, your services and prices, your customers, and a space for notes. Each list arrives with a few example rows. Say to your AI "Fill in my own details in the place the Business starter package made", and it asks you for them and puts them where the examples are.',
      category: 'business',
      tags: ['business', 'starter', 'workspace', 'example'],
    },
  };
}
