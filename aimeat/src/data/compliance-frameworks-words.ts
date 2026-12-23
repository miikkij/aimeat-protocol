/**
 * @file src/data/compliance-frameworks-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Finnish and Spanish text of what compliance-frameworks.ts says in English and no
 *   locale key carries: each framework's note, the help and the options of its questions, and the
 *   obligations of each class. The names are in compliance-frameworks.ts, and the questions and the
 *   class labels are in the locales (admin.compliance.records.q.*, .verdict.*).
 *
 *   LEGAL TEXT. Each line says what the English line says, no more and no less, with the terms of the
 *   official Finnish and Spanish versions of the act (EUR-Lex). HIPAA, ITAR and EAR have no official
 *   version in either language, so their own English term follows in parentheses. A changed English
 *   line changes here in the same commit; test/unit/compliance-frameworks-words.test.ts compares the
 *   shapes.
 * @structure FrameworkWords · FRAMEWORK_WORDS
 * @usage FRAMEWORK_WORDS.nis2.fi.options['q-sector-medium'].annex1
 * @version-history
 *   v1.0.1 — 2026-12-23 — The Finnish DORA text says finanssiyhteisö everywhere, the word of the regulation.
 *   v1.0.0 — 2026-12-23 — Initial.
 */

export interface FrameworkWords {
  /** The question set's note. */
  note: string;
  /** Question id → its help, for each question that has one. */
  help?: Record<string, string>;
  /** Question id → option value → its label, for each choice question. */
  options?: Record<string, Record<string, string>>;
  /** Class id → what the class asks for, in the order of the English lines. */
  obligations: Record<string, string[]>;
}

export const FRAMEWORK_WORDS: Readonly<Record<string, { fi: FrameworkWords; es: FrameworkWords }>> = {
  gdpr: {
    fi: {
      note: 'Sovelletaanko tietosuoja-asetusta, ja onko tietosuojavastaava nimitettävä (37 artikla).',
      obligations: {
        applies: [
          'Seloste käsittelytoimista jokaisesta rekisteristä (30 artikla).',
          'Oikeusperuste jokaiselle käsittelyn tarkoitukselle (6 artikla).',
          'Tietosuojaseloste, jonka ihmiset voivat lukea (13 ja 14 artikla).',
          'Vastaus rekisteröidyn pyyntöön kuukauden kuluessa (12 artikla).',
          'Ilmoitus tietoturvaloukkauksesta valvontaviranomaiselle 72 tunnin kuluessa, kun loukkaus aiheuttaa ihmisille riskin (33 artikla).',
        ],
        'dpo-required': [
          'Kaikki, mitä luokka ”Koskee” vaatii.',
          'Tietosuojavastaava, joka on ilmoitettu valvontaviranomaiselle (37–39 artikla).',
        ],
      },
    },
    es: {
      note: 'Si se aplica el RGPD y si hace falta designar un delegado de protección de datos (art. 37).',
      obligations: {
        applies: [
          'Un registro de las actividades de tratamiento por cada fichero (art. 30).',
          'Una base jurídica para cada fin (art. 6).',
          'Un aviso de privacidad que las personas puedan leer (arts. 13 y 14).',
          'Respuesta a las solicitudes de los interesados en el plazo de un mes (art. 12).',
          'Notificación de la violación de la seguridad de los datos a la autoridad de control en un plazo de 72 horas cuando supone un riesgo para las personas (art. 33).',
        ],
        'dpo-required': [
          'Todo lo que exige la clase “Se aplica”.',
          'Un delegado de protección de datos, comunicado a la autoridad de control (arts. 37 a 39).',
        ],
      },
    },
  },
  nis2: {
    fi: {
      note: 'Onko organisaatio keskeinen tai tärkeä toimija.',
      help: {
        'q-sector-medium': 'Liite I: energia, liikenne, pankkitoiminta, finanssimarkkinoiden infrastruktuurit, terveys, juomavesi, jätevesi, digitaalinen infrastruktuuri, tieto- ja viestintätekniikan palvelujen hallinta, julkishallinto, avaruus. Liite II: posti- ja kuriiripalvelut, jätehuolto, kemikaalit, elintarvikkeet, valmistus, digitaalisen palvelun tarjoajat (verkossa toimivat markkinapaikat, hakukoneet, verkkoyhteisöalustat), tutkimustoiminta.',
      },
      options: {
        'q-sector-medium': { none: 'Ei kummallakaan, tai organisaatio on tätä pienempi', annex1: 'Liitteen I toimialalla', annex2: 'Liitteen II toimialalla' },
      },
      obligations: {
        important: [
          'Kyberturvallisuusriskien hallintatoimenpiteet (21 artikla).',
          'Merkittävistä poikkeamista ilmoitetaan: ennakkovaroitus 24 tunnin ja poikkeamailmoitus 72 tunnin kuluessa (23 artikla).',
          'Johto hyväksyy toimenpiteet, valvoo niitä ja saa koulutuksen (20 artikla).',
          'Ilmoittautuminen Traficomille.',
        ],
        essential: [
          'Kaikki, mitä luokka ”Tärkeä toimija” vaatii.',
          'Etukäteisvalvonta, myös auditoinnit (32 artikla).',
        ],
      },
    },
    es: {
      note: 'Si la organización es una entidad esencial o importante.',
      help: {
        'q-sector-medium': 'Anexo I: energía, transporte, banca, infraestructuras de los mercados financieros, sector sanitario, agua potable, aguas residuales, infraestructura digital, gestión de servicios de TIC, Administración pública, espacio. Anexo II: servicios postales, gestión de residuos, sustancias químicas, alimentos, fabricación, proveedores de servicios digitales (mercados en línea, motores de búsqueda, redes sociales), investigación.',
      },
      options: {
        'q-sector-medium': { none: 'En ninguno de los dos, o es más pequeña', annex1: 'En un sector del anexo I', annex2: 'En un sector del anexo II' },
      },
      obligations: {
        important: [
          'Medidas para la gestión de riesgos de ciberseguridad (art. 21).',
          'Notificación de los incidentes significativos: alerta temprana en un plazo de 24 horas y notificación en un plazo de 72 horas (art. 23).',
          'La dirección aprueba las medidas, supervisa su aplicación y recibe formación (art. 20).',
          'Registro ante Traficom.',
        ],
        essential: [
          'Todo lo que exige la clase “Entidad importante”.',
          'Supervisión a priori, auditorías incluidas (art. 32).',
        ],
      },
    },
  },
  dora: {
    fi: {
      note: 'Onko organisaatio finanssiyhteisö tai kolmas osapuoli, joka tarjoaa finanssiyhteisölle tieto- ja viestintätekniikan (TVT) palveluja.',
      obligations: {
        'ict-third-party': [
          'Sopimusehdot, jotka finanssiyhteisön on vaadittava (30 artikla).',
          'Tuki asiakkaan poikkeamaraportoinnille ja testaukselle.',
        ],
        'financial-entity': [
          'TVT-riskinhallintajärjestelmä (5–16 artikla).',
          'Laajavaikutteisista TVT-poikkeamista raportoidaan (19 artikla).',
          'Häiriönsietokyvyn testaus (24–27 artikla).',
          'Tietorekisteri kaikista sopimuksista, joilla kolmas osapuoli tarjoaa TVT-palveluja (28 artikla).',
        ],
      },
    },
    es: {
      note: 'Si la organización es una entidad financiera o un proveedor tercero de servicios de tecnologías de la información y la comunicación (TIC) para una entidad financiera.',
      obligations: {
        'ict-third-party': [
          'Las cláusulas contractuales que el cliente financiero debe exigir (art. 30).',
          'Apoyo a la notificación de incidentes y a las pruebas del cliente.',
        ],
        'financial-entity': [
          'Un marco de gestión del riesgo relacionado con las TIC (arts. 5 a 16).',
          'Notificación de los incidentes graves relacionados con las TIC (art. 19).',
          'Pruebas de resiliencia (arts. 24 a 27).',
          'Un registro de todos los acuerdos con proveedores terceros de servicios de TIC (art. 28).',
        ],
      },
    },
  },
  cra: {
    fi: {
      note: 'Onko ohjelmisto tai laite, jonka organisaatio saattaa EU:n markkinoille, digitaalisia elementtejä sisältävä tuote, ja mihin luokkaan se kuuluu. Tämän palvelimen oma ohjelmisto on tällainen tuote sille, joka jakelee sitä kaupallisesti.',
      obligations: {
        default: [
          'Sisäänrakennettu tietoturva ja haavoittuvuuksien käsittelyprosessi (liite I).',
          'Ohjelmiston materiaaliluettelo (SBOM).',
          'Aktiivisesti hyödynnetyistä haavoittuvuuksista ilmoitetaan ENISAlle 24 tunnin kuluessa (syyskuusta 2026 alkaen).',
          'Tietoturvapäivitykset koko tukiajan.',
        ],
        important: [
          'Kaikki, mitä luokka ”Digitaalisia elementtejä sisältävä tuote” vaatii.',
          'Yhdenmukaistettu standardi tai kolmannen osapuolen suorittama vaatimustenmukaisuuden arviointi.',
        ],
        critical: [
          'Kaikki, mitä luokka ”Digitaalisia elementtejä sisältävä tuote” vaatii.',
          'Eurooppalainen kyberturvallisuuden sertifiointi, kun sitä vaaditaan.',
        ],
      },
    },
    es: {
      note: 'Si el software o el hardware que la organización introduce en el mercado de la UE es un producto con elementos digitales, y de qué clase. El software de este servidor es uno de esos productos para quien lo distribuye con fines comerciales.',
      obligations: {
        default: [
          'Seguridad desde el diseño y un proceso de gestión de vulnerabilidades (anexo I).',
          'Una nomenclatura de materiales de los programas informáticos (SBOM).',
          'Notificación a la ENISA de las vulnerabilidades aprovechadas activamente en un plazo de 24 horas (desde septiembre de 2026).',
          'Actualizaciones de seguridad durante el período de soporte.',
        ],
        important: [
          'Todo lo que exige la clase “Producto con elementos digitales”.',
          'Una norma armonizada o una evaluación de la conformidad por un tercero.',
        ],
        critical: [
          'Todo lo que exige la clase “Producto con elementos digitales”.',
          'Certificación europea de la ciberseguridad cuando se exija.',
        ],
      },
    },
  },
  eaa: {
    fi: {
      note: 'Pitääkö kuluttajille myytävien palvelujen olla esteettömiä, myös tällä palvelimella julkaistujen sovellusten.',
      obligations: {
        applies: [
          'Palvelu ja sen sovellukset täyttävät standardin EN 301 549 (WCAG 2.1 AA).',
          'Saavutettavuusseloste, joka kertoo, miten ne sen täyttävät.',
          'Tapa, jolla käyttäjä voi ilmoittaa esteestä.',
        ],
      },
    },
    es: {
      note: 'Si los servicios que se venden a consumidores deben ser accesibles, incluidas las aplicaciones publicadas en este servidor.',
      obligations: {
        applies: [
          'El servicio y sus aplicaciones cumplen la norma EN 301 549 (WCAG 2.1 AA).',
          'Una declaración de accesibilidad que explique cómo la cumplen.',
          'Una forma de que un usuario comunique una barrera.',
        ],
      },
    },
  },
  dsa: {
    fi: {
      note: 'Mitä välityspalvelua palvelin tai organismi tarjoaa.',
      obligations: {
        intermediary: ['Yhteyspiste ja ehdot, joissa sisältöä koskevat säännöt kerrotaan (11–14 artikla).'],
        hosting: [
          'Kaikki edellä oleva.',
          'Ilmoitus- ja toimintamenettely (16 artikla).',
          'Perustelut, kun sisältöä poistetaan tai rajoitetaan (17 artikla).',
        ],
        'online-platform': [
          'Kaikki edellä oleva.',
          'Sisäinen valitustenkäsittelyjärjestelmä (20 artikla).',
          'Ei pimeitä kaavoja eli käyttäjää harhauttavia verkkorajapintoja, läpinäkyvä mainonta ja alaikäisten suojelu (25–28 artikla).',
        ],
        vlop: [
          'Kaikki edellä oleva.',
          'Järjestelmäriskien arviointi ja riippumattomat tarkastukset (34–37 artikla).',
        ],
      },
    },
    es: {
      note: 'Qué servicio intermediario presta el servidor o el organismo.',
      obligations: {
        intermediary: ['Un punto de contacto y unas condiciones generales que indiquen las reglas sobre los contenidos (arts. 11 a 14).'],
        hosting: [
          'Todo lo anterior.',
          'Un mecanismo de notificación y acción (art. 16).',
          'Una declaración de motivos cuando se retira o se restringe un contenido (art. 17).',
        ],
        'online-platform': [
          'Todo lo anterior.',
          'Un sistema interno de gestión de reclamaciones (art. 20).',
          'Sin interfaces engañosas, con transparencia en la publicidad y protección de los menores (arts. 25 a 28).',
        ],
        vlop: [
          'Todo lo anterior.',
          'Evaluación de los riesgos sistémicos y auditorías independientes (arts. 34 a 37).',
        ],
      },
    },
  },
  hipaa: {
    fi: {
      note: 'Käsitelläänkö yhdysvaltalaisten henkilöiden suojattuja terveystietoja, ja missä roolissa.',
      obligations: {
        'business-associate': [
          'Liitännäistoimijan sopimus (business associate agreement) velvoitetun toimijan kanssa ja jokaisen alihankkijan kanssa, joka käsittelee suojattuja terveystietoja (PHI).',
          'Security Rule -säännön suojatoimet: riskianalyysi, pääsynhallinta, tapahtumien kirjaus ja tarkastus (audit controls), siirron suojaus.',
          'Tietoturvaloukkauksista ilmoitetaan velvoitetulle toimijalle ilman kohtuutonta viivytystä, enintään 60 päivän kuluessa.',
        ],
        'covered-entity': [
          'Kaikki, mitä luokka ”Liitännäistoimija” vaatii.',
          'Tietoja käytetään vain välttämätön vähimmäismäärä (minimum necessary), ja ihmisille annetaan ilmoitus tietosuojakäytännöistä (notice of privacy practices).',
          'Tietoturvaloukkauksista ilmoitetaan ihmisille 60 päivän kuluessa sekä Yhdysvaltain terveysministeriölle (HHS) ja tiedotusvälineille, kun loukkaus koskee yli 500 ihmistä.',
        ],
      },
    },
    es: {
      note: 'Si se maneja información sanitaria protegida de personas de Estados Unidos, y en qué papel.',
      obligations: {
        'business-associate': [
          'Un contrato de socio comercial (business associate agreement) con la entidad cubierta y con cada subcontratista que maneje la información sanitaria protegida (PHI).',
          'Las garantías de la Security Rule: análisis de riesgos, control de acceso, controles de auditoría y seguridad de la transmisión.',
          'Notificación de las violaciones de seguridad a la entidad cubierta sin demora injustificada, como máximo en 60 días.',
        ],
        'covered-entity': [
          'Todo lo que exige la clase “Socio comercial”.',
          'Uso del mínimo necesario (minimum necessary) y un aviso de prácticas de privacidad (notice of privacy practices).',
          'Notificación de las violaciones de seguridad a las personas en un plazo de 60 días, y al Departamento de Salud de EE. UU. (HHS) y a los medios cuando afectan a más de 500 personas.',
        ],
      },
    },
  },
  'export-control': {
    fi: {
      note: 'Säilytetäänkö täällä vientivalvonnan alaisia teknisiä tietoja, ja minkä sääntelyn alaisia ne ovat.',
      obligations: {
        'dual-use': [
          'Lupa tai lupapoikkeus jokaiselle viennille ja jälleenviennille.',
          'Lukijoina vain ne ihmiset ja maat, jotka lupa sallii.',
        ],
        itar: [
          'Rekisteröityminen DDTC:lle (Directorate of Defense Trade Controls) ja lupa tai sopimus jokaista ulkomaisen henkilön (foreign person) pääsyä varten.',
          'Lukijoina vain yhdysvaltalaiset henkilöt (US person), ellei lupa salli muita. Sama koskee tämän palvelimen operaattoria ja pääkäyttäjiä.',
          'Palvelimen sijainti ja jokainen tietojen käsittelijä tarkistetaan luvasta. Mikään ulkoinen tekoälymalli ei lue tietoja.',
        ],
      },
    },
    es: {
      note: 'Si se guardan aquí datos técnicos sujetos a control de exportaciones, y bajo qué régimen.',
      obligations: {
        'dual-use': [
          'Una licencia, o una excepción de licencia, para cada exportación y reexportación.',
          'Lectores limitados a las personas y los países que permite la licencia.',
        ],
        itar: [
          'Registro ante la DDTC (Directorate of Defense Trade Controls) y una licencia o un acuerdo para cada acceso de una persona extranjera (foreign person).',
          'Lectores limitados a personas estadounidenses (US person) salvo que haya licencia, incluidos el operador y los administradores de este servidor.',
          'La ubicación del servidor y cada encargado del tratamiento se comprueban con la licencia; ningún modelo de IA externo lee los datos.',
        ],
      },
    },
  },
  amlr: {
    fi: {
      note: 'Onko organisaatio rahanpesuasetuksessa tarkoitettu ilmoitusvelvollinen (3 artikla).',
      obligations: {
        'obliged-entity': [
          'Koko liiketoimintaa koskeva riskinarviointi, joka dokumentoidaan ja pidetään ajan tasalla (10 artikla).',
          'Johdon jäsen, joka vastaa vaatimustenmukaisuudesta, ja vaatimustenmukaisuudesta vastaava toimihenkilö, joka tekee työn (11 artikla).',
          'Asiakkaan tuntemisvelvollisuutta koskevat toimenpiteet ennen liikesuhteen alkua ja sen aikana (19–28 artikla).',
          'Tiukennetut toimenpiteet asiakkaan tuntemiseksi, kun kyse on suuririskisestä asiakkaasta, suuririskisestä kolmannesta maasta tai poliittisesti vaikutusvaltaisesta henkilöstä (29–46 artikla).',
          'Asiakkaita sekä heidän tosiasiallisia omistajiaan ja edunsaajiaan verrataan EU:n ja YK:n kohdennettuihin talouspakotteisiin.',
          'Epäilyistä ilmoitetaan rahanpesun selvittelykeskukselle goAML-järjestelmässä (69 artikla), eikä siitä kerrota asiakkaalle (73 artikla).',
          'Asiakkaan tuntemista koskevat tiedot säilytetään viisi vuotta liikesuhteen päättymisen jälkeen (77 artikla).',
          'Tavaroista tai palveluista ei makseta käteisellä yli 10 000:ta euroa (80 artikla).',
        ],
      },
    },
    es: {
      note: 'Si la organización es una entidad obligada según el Reglamento contra el blanqueo de capitales (art. 3).',
      obligations: {
        'obliged-entity': [
          'Una evaluación de riesgos de toda la actividad de negocio, documentada y actualizada (art. 10).',
          'Un miembro de la dirección que responda del cumplimiento y un responsable del cumplimiento normativo que haga el trabajo (art. 11).',
          'Medidas de diligencia debida con respecto al cliente antes de iniciar la relación de negocios y mientras dure (arts. 19 a 28).',
          'Medidas reforzadas de diligencia debida para los clientes de alto riesgo, los terceros países de alto riesgo y las personas del medio político (arts. 29 a 46).',
          'Cotejo de los clientes y de sus titulares reales con las sanciones financieras específicas de la UE y de la ONU.',
          'Comunicación de las sospechas a la Unidad de Inteligencia Financiera mediante goAML (art. 69), sin revelarlo al cliente (art. 73).',
          'Los registros de diligencia debida se conservan cinco años desde el fin de la relación de negocios (art. 77).',
          'Ningún pago en efectivo superior a 10 000 € por bienes o servicios (art. 80).',
        ],
      },
    },
  },
};
