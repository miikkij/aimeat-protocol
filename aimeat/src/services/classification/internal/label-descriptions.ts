/**
 * @file src/services/classification/internal/label-descriptions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Finnish and Spanish descriptions of the labels the node ships: the four default
 *   labels (defaults.ts) and the labels of the TL, EU and NATO packs (data/classification-packs.ts).
 *
 *   A stored label keeps one `description`, the English one, because a policy is an operator's
 *   editable data. So a translation is given only while the stored text is still the shipped English
 *   text: a label whose description an operator rewrote is shown in the operator's own words.
 *
 *   The harm of each security class is in the words of the Finnish government decree 1101/2019
 *   (haittaa, vahinkoa, merkittävää vahinkoa, erityisen suurta vahinkoa).
 * @structure SHIPPED_DESCRIPTIONS · shippedDescriptions()
 * @usage const words = shippedDescriptions(policy.labels); // { julkinen: { fi, es }, … }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the Security page showed the descriptions in English to every reader.
 */
import { CLASSIFICATION_PACKS } from '../../../data/classification-packs.js';
import { DEFAULT_LABELS, type ClassificationLabel } from '../defaults.js';

/** Label id → its description in the two languages the stored text is not in. */
export type LabelDescriptions = Record<string, { fi: string; es: string }>;

const NOT_ACCREDITED = {
  fi: 'Tätä palvelinta ei ole hyväksytty tämän luokan tiedon käsittelyyn.',
  es: 'Este servidor no es un sistema acreditado para esta clase.',
};
const NEED_LOCAL = {
  fi: 'Lukijalla on oltava tiedonsaantitarve, ja vain tällä koneella toimiva malli lukee sisällön.',
  es: 'Los lectores necesitan tener necesidad de conocer; solo lo lee un modelo que funciona en este equipo.',
};

export const SHIPPED_DESCRIPTIONS: Readonly<LabelDescriptions> = {
  julkinen: {
    fi: 'Saa näyttää kenelle tahansa. Ei henkilötietoja, asiakastietoja eikä salaisuuksia.',
    es: 'Se puede mostrar a cualquiera. Sin datos personales, sin datos de clientes y sin secretos.',
  },
  sisainen: {
    fi: 'Jäsenten työtieto. Ei lähde organismista ilman päätöstä.',
    es: 'La información de trabajo de los miembros. No sale del organismo sin una decisión.',
  },
  luottamuksellinen: {
    fi: 'Asiakkaan, kumppanin tai henkilön tiedot, sopimukset tai hinnat. Luokituksen laskeminen vaatii perustelun.',
    es: 'Datos de un cliente, un socio o una persona, contratos o precios. Bajar la clasificación exige un motivo.',
  },
  'erittain-luottamuksellinen': {
    fi: 'Kirjautumistiedot, avaimet, henkilötunnukset ja kaikki, minkä vuotaminen aiheuttaa haittaa. Tekoäly näkee sisällön ja siitä varoituksen, ja jokainen käyttö kirjataan lokiin.',
    es: 'Credenciales, claves, números de identidad y todo aquello cuya filtración cause daño. Una IA lo ve con una advertencia, y cada uso queda registrado.',
  },
  'tl-iv': {
    fi: `Turvallisuusluokka IV: paljastuminen aiheuttaa haittaa yleiselle edulle. ${NEED_LOCAL.fi}`,
    es: `Clase de seguridad IV: su divulgación perjudica un interés público. ${NEED_LOCAL.es}`,
  },
  'tl-iii': {
    fi: `Turvallisuusluokka III: paljastuminen aiheuttaa vahinkoa. ${NEED_LOCAL.fi}`,
    es: `Clase de seguridad III: su divulgación causa un daño importante. ${NEED_LOCAL.es}`,
  },
  'tl-ii': {
    fi: `Turvallisuusluokka II: paljastuminen aiheuttaa merkittävää vahinkoa. ${NOT_ACCREDITED.fi}`,
    es: `Clase de seguridad II: su divulgación causa un daño grave. ${NOT_ACCREDITED.es}`,
  },
  'tl-i': {
    fi: `Turvallisuusluokka I: paljastuminen aiheuttaa erityisen suurta vahinkoa. ${NOT_ACCREDITED.fi}`,
    es: `Clase de seguridad I: su divulgación causa un daño excepcionalmente grave. ${NOT_ACCREDITED.es}`,
  },
  'eu-restricted': {
    fi: `RESTREINT UE / EU RESTRICTED, vähintään TL IV. ${NEED_LOCAL.fi}`,
    es: `RESTREINT UE / EU RESTRICTED, como mínimo TL IV. ${NEED_LOCAL.es}`,
  },
  'eu-confidential': {
    fi: 'CONFIDENTIEL UE / EU CONFIDENTIAL, vähintään TL III. Lukijalla on oltava henkilöturvallisuusselvitys ja tiedonsaantitarve.',
    es: 'CONFIDENTIEL UE / EU CONFIDENTIAL, como mínimo TL III. Los lectores necesitan una habilitación personal de seguridad y tener necesidad de conocer.',
  },
  'eu-secret': {
    fi: `SECRET UE / EU SECRET, vähintään TL II. ${NOT_ACCREDITED.fi}`,
    es: `SECRET UE / EU SECRET, como mínimo TL II. ${NOT_ACCREDITED.es}`,
  },
  'eu-top-secret': {
    fi: `TRÈS SECRET UE / EU TOP SECRET, vähintään TL I. ${NOT_ACCREDITED.fi}`,
    es: `TRÈS SECRET UE / EU TOP SECRET, como mínimo TL I. ${NOT_ACCREDITED.es}`,
  },
  'nato-restricted': {
    fi: `NATO RESTRICTED, vähintään TL IV. ${NEED_LOCAL.fi}`,
    es: `NATO RESTRICTED, como mínimo TL IV. ${NEED_LOCAL.es}`,
  },
  'nato-confidential': {
    fi: 'NATO CONFIDENTIAL, vähintään TL III. Lukijalla on oltava turvallisuusselvitys ja tiedonsaantitarve.',
    es: 'NATO CONFIDENTIAL, como mínimo TL III. Los lectores necesitan una habilitación de seguridad y tener necesidad de conocer.',
  },
  'nato-secret': {
    fi: `NATO SECRET, vähintään TL II. ${NOT_ACCREDITED.fi}`,
    es: `NATO SECRET, como mínimo TL II. ${NOT_ACCREDITED.es}`,
  },
  'cosmic-top-secret': {
    fi: `COSMIC TOP SECRET, vähintään TL I. ${NOT_ACCREDITED.fi}`,
    es: `COSMIC TOP SECRET, como mínimo TL I. ${NOT_ACCREDITED.es}`,
  },
};

// process-local: a constant table built from the shipped labels; a second process builds the same one, nothing breaks
const SHIPPED_ENGLISH: ReadonlyMap<string, string> = new Map(
  [...DEFAULT_LABELS, ...CLASSIFICATION_PACKS.flatMap(p => p.labels)].map(l => [l.id, l.description]),
);

/** The translations of the labels whose stored description is still the shipped English text. */
export function shippedDescriptions(labels: ReadonlyArray<Pick<ClassificationLabel, 'id' | 'description'>>): LabelDescriptions {
  const out: LabelDescriptions = {};
  for (const l of labels) {
    if (SHIPPED_ENGLISH.has(l.id) && SHIPPED_ENGLISH.get(l.id) === l.description) out[l.id] = SHIPPED_DESCRIPTIONS[l.id]!;
  }
  return out;
}
