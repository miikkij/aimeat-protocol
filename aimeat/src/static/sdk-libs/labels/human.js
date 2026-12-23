/**
 * @file labels/human.js
 * @description Words for the refusals of the classification routes that a person can act on, by
 *   language and by the node's error code. Pure data and one lookup: no window, no fetch.
 * @structure HUMAN (en, fi, es) · humanWords(code, lang)
 * @usage import { humanWords } from './human.js';  humanWords('CLASSIFIED', 'fi');
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the English words moved here from index.js, with Finnish and Spanish.
 */

/** @type {Record<string, Record<string, string>>} */
const HUMAN = {
  en: {
    CLASSIFIED: 'This content is classified so that an AI may not read it. Nothing was sent to the AI.',
    AUDIENCE_LOCKOUT: 'This label limits who may read the content, and you are not among them. Pick another label, or add yourself to its audience first.',
    JUSTIFICATION_REQUIRED: 'Lowering this label needs a written reason: why the content is less sensitive than its label says.',
    POLICY_DILUTES: 'A lower level may only make this server\'s policy stricter.',
    INVALID_POLICY: 'The policy is not valid.',
    PERSON_REQUIRED: 'A person decides this, signed in themselves.',
    AI_LABELLING_OFF: 'The classification policy does not let an AI set labels. A person sets the label.',
    LABEL_UNKNOWN: 'That label is not active in the policy that applies here.',
    CLASSIFICATION_OFF: 'Classification is off on this server.',
    NO_SUGGESTION: 'Nothing is waiting for a review on this content.',
    NO_PROPOSAL: 'Nothing is waiting for a review on this policy.',
    OPERATOR_REQUIRED: 'Only an operator of this server changes this server\'s policy.',
    NOT_FOUND: 'No such content, or it is not yours to label.',
    FOREIGN_VISITOR: 'A visitor from another server labels nothing here.',
    AUTH_REQUIRED: 'Sign in to see or change a classification.',
    INVALID_INPUT: 'The request does not name the content the way this server expects.',
    EXCEPTION_LIMIT: 'This month already holds as many exceptions as it may. Withdraw ones that are no longer needed.',
    UNKNOWN: 'The classification call failed',
  },
  fi: {
    CLASSIFIED: 'Sisällön luokitus estää tekoälyä lukemasta sitä. Tekoälylle ei lähetetty mitään.',
    AUDIENCE_LOCKOUT: 'Tämä luokitus rajaa, kuka saa lukea sisällön, etkä sinä ole lukijoiden joukossa. Valitse toinen luokitus tai lisää itsesi ensin lukijoihin.',
    JUSTIFICATION_REQUIRED: 'Luokituksen alentamiseen tarvitaan kirjallinen perustelu: miksi sisältö on vähemmän arkaluonteista kuin luokitus sanoo.',
    POLICY_DILUTES: 'Alempi taso voi vain tiukentaa tämän palvelimen luokittelukäytäntöä.',
    INVALID_POLICY: 'Luokittelukäytäntö ei ole kelvollinen.',
    PERSON_REQUIRED: 'Tämän päättää ihminen, joka on itse kirjautunut sisään.',
    AI_LABELLING_OFF: 'Luokittelukäytäntö ei salli tekoälyn asettaa luokituksia. Ihminen asettaa luokituksen.',
    LABEL_UNKNOWN: 'Tämä luokitus ei ole käytössä siinä luokittelukäytännössä, jota tähän sisältöön sovelletaan.',
    CLASSIFICATION_OFF: 'Luokittelu ei ole käytössä tällä palvelimella.',
    NO_SUGGESTION: 'Tässä sisällössä mikään ei odota tarkistusta.',
    NO_PROPOSAL: 'Tässä luokittelukäytännössä mikään ei odota tarkistusta.',
    OPERATOR_REQUIRED: 'Vain palvelun ylläpitäjä voi muuttaa tämän palvelimen luokittelukäytäntöä.',
    NOT_FOUND: 'Sisältöä ei löydy, tai sinä et voi luokitella sitä.',
    FOREIGN_VISITOR: 'Toisen palvelimen vierailija ei voi luokitella sisältöä täällä.',
    AUTH_REQUIRED: 'Kirjaudu sisään, niin voit nähdä luokituksen tai muuttaa sitä.',
    INVALID_INPUT: 'Pyyntö ei nimeä sisältöä niin kuin tämä palvelin odottaa.',
    EXCEPTION_LIMIT: 'Tässä kuussa on jo niin monta poikkeusta kuin saa olla. Peru ne, joita ei enää tarvita.',
    UNKNOWN: 'Luokittelupyyntö epäonnistui',
  },
  es: {
    CLASSIFIED: 'La clasificación de este contenido no permite que una IA lo lea. No se envió nada a la IA.',
    AUDIENCE_LOCKOUT: 'Esta clasificación limita quién puede leer el contenido, y tú no estás entre esas personas. Elige otra clasificación o agrégate primero a su audiencia.',
    JUSTIFICATION_REQUIRED: 'Para bajar esta clasificación hace falta un motivo escrito: por qué el contenido es menos sensible de lo que dice su clasificación.',
    POLICY_DILUTES: 'Un nivel inferior solo puede hacer más estricta la política de clasificación de este servidor.',
    INVALID_POLICY: 'La política de clasificación no es válida.',
    PERSON_REQUIRED: 'Esto lo decide una persona que haya iniciado sesión ella misma.',
    AI_LABELLING_OFF: 'La política de clasificación no permite que una IA asigne clasificaciones. La asigna una persona.',
    LABEL_UNKNOWN: 'Esa clasificación no está activa en la política que se aplica aquí.',
    CLASSIFICATION_OFF: 'La clasificación está desactivada en este servidor.',
    NO_SUGGESTION: 'No hay nada pendiente de revisión en este contenido.',
    NO_PROPOSAL: 'No hay nada pendiente de revisión en esta política.',
    OPERATOR_REQUIRED: 'Solo quien gestiona este servicio puede cambiar la política de este servidor.',
    NOT_FOUND: 'Ese contenido no existe, o no puedes clasificarlo.',
    FOREIGN_VISITOR: 'Una persona que visita desde otro servidor no puede clasificar contenido aquí.',
    AUTH_REQUIRED: 'Inicia sesión para ver o cambiar una clasificación.',
    INVALID_INPUT: 'La solicitud no identifica el contenido como este servidor espera.',
    EXCEPTION_LIMIT: 'Este mes ya tiene el máximo de excepciones. Retira las que ya no hagan falta.',
    UNKNOWN: 'No se pudo completar la solicitud de clasificación',
  },
};

/**
 * What to say for one error code. English for a language the table does not carry, and the UNKNOWN
 * sentence for a code it does not list.
 * @param {string} code
 * @param {string} [lang]
 * @returns {string}
 */
export function humanWords(code, lang) {
  const words = HUMAN[String(lang || '')] || HUMAN.en;
  return words[code] || words.UNKNOWN;
}
