/**
 * @file src/services/app/organism-binding/internal/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notifications of binding an app to an organism, in English, Finnish and Spanish:
 *   the request from either side and its answer, the unbinding, a responsible person who left or
 *   deleted their account and the new one, as the organism's owners and admins read them. Each is written in its recipient's stored language
 *   (notifications/localized-notice.ts). The texts call an organism a shared place, as the pages do.
 * @structure ReleaseReason · accessEndedNotice · ownAgainNotice · BindingNoticeKind · BINDING_NOTICES
 * @usage await sendLocalizedNotice(storage, ghii, { type: 'app_organism_bound' }, BINDING_NOTICES.bound, vars);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from service.ts and hooks.ts, with the Finnish and the Spanish texts added.
 */
import type { NoticeText } from '../../../notifications/localized-notice.js';

/** Why an app left the place: its managers released it, or the place was archived or deleted. */
export type ReleaseReason = 'released' | 'archived' | 'deleted';

const RELEASED: Record<ReleaseReason, { en: string; fi: string; es: string }> = {
  released: { en: '{place} released the app.', fi: 'Yhteinen paikka {place} luopui sovelluksesta.', es: '{place} liberó la aplicación.' },
  archived: { en: 'The shared place {place} was archived.', fi: 'Yhteinen paikka {place} arkistoitiin.', es: 'El lugar compartido {place} se archivó.' },
  deleted: { en: 'The shared place {place} was deleted.', fi: 'Yhteinen paikka {place} poistettiin.', es: 'El lugar compartido {place} se eliminó.' },
};

/** What a person who gave the app access is told: the grant has ended (rule 5). */
export const accessEndedNotice = (why: ReleaseReason): NoticeText => ({
  en: { title: 'Your access grant to {app} has ended', body: `${RELEASED[why].en} The app asks for your permission again the next time you open it.` },
  fi: { title: 'Sovellukselle {app} antamasi lupa on päättynyt', body: `${RELEASED[why].fi} Sovellus pyytää lupaa uudelleen, kun avaat sen seuraavan kerran.` },
  es: { title: 'Terminó el permiso que diste a {app}', body: `${RELEASED[why].es} La aplicación te pide permiso de nuevo la próxima vez que la abras.` },
});

/** What the app's responsible person is told: the app is theirs again. */
export const ownAgainNotice = (why: ReleaseReason): NoticeText => ({
  en: { title: '{app} is your own app again', body: `${RELEASED[why].en} You own the app as before it was an app of the shared place.` },
  fi: { title: 'Sovellus {app} on taas vain sinun', body: `${RELEASED[why].fi} Omistat sovelluksen kuten ennen sen liittämistä yhteiseen paikkaan.` },
  es: { title: '{app} vuelve a ser solo tuya', body: `${RELEASED[why].es} La aplicación es tuya como antes de pertenecer al lugar compartido.` },
});

export type BindingNoticeKind = 'asked_by_owner' | 'asked_by_place' | 'bound' | 'declined' | 'unbound' | 'responsible'
  | 'left_one' | 'left_many' | 'account_deleted';

export const BINDING_NOTICES: Record<BindingNoticeKind, NoticeText> = {
  asked_by_owner: {
    en: { title: '{owner} asks to make {app} an app of {place}', body: 'Accept it and the app belongs to the shared place: its owners and admins decide who builds it and whether it moves. {owner} stays its responsible person. Answer before {date}.' },
    fi: { title: '{owner} haluaa liittää sovelluksen {app} yhteiseen paikkaan {place}', body: 'Jos hyväksyt pyynnön, sovellus kuuluu yhteiselle paikalle. Paikan omistajat ja ylläpitäjät päättävät, kuka sovellusta kehittää ja siirretäänkö se. {owner} on edelleen sovelluksen vastuuhenkilö. Pyyntö päättyy {date}.' },
    es: { title: '{owner} pide que {app} sea una aplicación de {place}', body: 'Si aceptas, la aplicación pertenece al lugar compartido: sus propietarios y administradores deciden quién la desarrolla y si se transfiere. {owner} sigue siendo la persona responsable. Responde antes del {date}.' },
  },
  asked_by_place: {
    en: { title: '{place} asks to make {app} its app', body: 'Accept it and the app belongs to the shared place: you stay its responsible person, and the owners and admins of the place decide who builds it and whether it moves. Answer before {date}.' },
    fi: { title: 'Yhteinen paikka {place} haluaa sovelluksen {app} omakseen', body: 'Jos hyväksyt pyynnön, sovellus kuuluu yhteiselle paikalle. Olet edelleen sovelluksen vastuuhenkilö, ja paikan omistajat ja ylläpitäjät päättävät, kuka sovellusta kehittää ja siirretäänkö se. Pyyntö päättyy {date}.' },
    es: { title: '{place} pide que {app} sea su aplicación', body: 'Si aceptas, la aplicación pertenece al lugar compartido: sigues siendo la persona responsable, y los propietarios y administradores del lugar deciden quién la desarrolla y si se transfiere. Responde antes del {date}.' },
  },
  bound: {
    en: { title: '{app} is now an app of {place}', body: '{owner} is its responsible person. The owners and admins of the shared place decide who builds it and whether it moves.' },
    fi: { title: 'Sovellus {app} kuuluu nyt yhteiselle paikalle {place}', body: 'Sovelluksen vastuuhenkilö on {owner}. Yhteisen paikan omistajat ja ylläpitäjät päättävät, kuka sovellusta kehittää ja siirretäänkö se.' },
    es: { title: '{app} ahora es una aplicación de {place}', body: '{owner} es la persona responsable. Los propietarios y administradores del lugar compartido deciden quién la desarrolla y si se transfiere.' },
  },
  declined: {
    en: { title: 'The request to make {app} an app of {place} was declined', body: 'Nothing changed: the app stays as it was.' },
    fi: { title: 'Pyyntö liittää sovellus {app} yhteiseen paikkaan {place} hylättiin', body: 'Mikään ei muuttunut: sovellus on ennallaan.' },
    es: { title: 'Se rechazó la solicitud de que {app} sea una aplicación de {place}', body: 'Nada cambió: la aplicación sigue como estaba.' },
  },
  unbound: {
    en: { title: '{app} is no longer an app of {place}', body: 'It stays with {owner} as their own app.' },
    fi: { title: 'Sovellus {app} ei enää kuulu yhteiselle paikalle {place}', body: 'Sovelluksen omistaa edelleen {owner}.' },
    es: { title: '{app} ya no es una aplicación de {place}', body: 'Queda con {owner} como su propia aplicación.' },
  },
  responsible: {
    en: { title: '{owner} is the responsible person of {app}', body: 'The app\'s paid calls, sales and AI work again.' },
    fi: { title: 'Sovelluksen {app} vastuuhenkilö on nyt {owner}', body: 'Sovelluksen maksulliset kutsut, myynti ja tekoäly toimivat taas.' },
    es: { title: '{owner} es la persona responsable de {app}', body: 'Las llamadas de pago, las ventas y la IA de la aplicación funcionan de nuevo.' },
  },
  left_one: {
    en: { title: '{who} left {place}: 1 app needs a responsible person', body: '{apps} still belongs to the shared place. Its paid calls, sales and AI are stopped until you give the app to a member.' },
    fi: { title: '{who} ei enää kuulu yhteiseen paikkaan {place}: 1 sovellus tarvitsee vastuuhenkilön', body: '{apps} kuuluu edelleen yhteiselle paikalle. Sovelluksen maksulliset kutsut, myynti ja tekoäly ovat pysäytettyinä, kunnes luovutat sovelluksen jäsenelle.' },
    es: { title: '{who} dejó {place}: 1 aplicación necesita una persona responsable', body: '{apps} sigue siendo del lugar compartido. Sus llamadas de pago, sus ventas y su IA están detenidas hasta que entregues la aplicación a un miembro.' },
  },
  left_many: {
    en: { title: '{who} left {place}: {n} apps need a responsible person', body: '{apps} still belong to the shared place. Their paid calls, sales and AI are stopped until you give each app to a member.' },
    fi: { title: '{who} ei enää kuulu yhteiseen paikkaan {place}: {n} sovellusta tarvitsee vastuuhenkilön', body: '{apps} kuuluvat edelleen yhteiselle paikalle. Sovellusten maksulliset kutsut, myynti ja tekoäly ovat pysäytettyinä, kunnes luovutat jokaisen sovelluksen jäsenelle.' },
    es: { title: '{who} dejó {place}: {n} aplicaciones necesitan una persona responsable', body: '{apps} siguen siendo del lugar compartido. Sus llamadas de pago, sus ventas y su IA están detenidas hasta que entregues cada aplicación a un miembro.' },
  },
  account_deleted: {
    en: { title: '{app} of {place} needs a responsible person', body: 'Its responsible person deleted their account, and {holder} holds the app for now. Give the app to a member. If {holder} is an owner or admin of the shared place, {holder} can also keep it. Its paid calls, sales and AI are stopped until then.' },
    fi: { title: 'Yhteisen paikan {place} sovellus {app} tarvitsee vastuuhenkilön', body: 'Sovelluksen vastuuhenkilö poisti tilinsä, ja sovellus on nyt käyttäjän {holder} hallussa. Luovuta sovellus jäsenelle. Jos {holder} on yhteisen paikan omistaja tai ylläpitäjä, {holder} voi myös pitää sen. Sovelluksen maksulliset kutsut, myynti ja tekoäly ovat pysäytettyinä siihen asti.' },
    es: { title: '{app}, de {place}, necesita una persona responsable', body: 'La persona responsable eliminó su cuenta y por ahora {holder} tiene la aplicación. Entrégala a un miembro. Si {holder} es propietario o administrador del lugar compartido, también puede quedársela. Sus llamadas de pago, sus ventas y su IA están detenidas hasta entonces.' },
  },
};
