/**
 * @file test/unit/reuse-eurostat.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Eurostat's tables in content reuse: the file with the names of its codes in place of the one
 *   without, a table too large to be handed out whole narrowed by its publisher, and a search that finds
 *   the tables of cities for a question that names one city. Eurostat and the catalogue are stand-ins;
 *   the shapes are those they answered on 2026-12-24.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked: URL[] = [];
let answer: (url: URL) => Response = () => new Response('gone', { status: 404 });
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => { const u = new URL(String(url)); asked.push(u); return answer(u); },
}));
const { eurostatPart, namedTableAddress, surveyEurostat } = await import('../../src/services/dataproduct/eurostat.js');
const { fetchTableFile } = await import('../../src/services/dataproduct/source-url.js');
const { lookAtMaterial } = await import('../../src/services/reuse/internal/look.js');
const { forgetCatalogueAnswers, searchCatalogue } = await import('../../src/services/reuse/internal/catalogues.js');
const { bestFirst } = await import('../../src/services/reuse/internal/find.js');
const { loadConfig } = await import('../../src/config.js');

const LISTED = 'https://ec.europa.eu/eurostat/api/dissemination/sdmx/2.1/data/urb_cpop1?format=SDMX-CSV&compressed=true';
const NAMED = namedTableAddress(LISTED)!;
const MB = 1024 * 1024;

const code = (id: string, name: string) => `<s:Code id="${id}" urn="x"><c:Annotations><c:Annotation><c:AnnotationTitle>Y</c:AnnotationTitle></c:Annotation></c:Annotations><c:Name xml:lang="de">de ${name}</c:Name><c:Name xml:lang="en">${name}</c:Name></s:Code>`;
const dimension = (id: string, list: string) => `<s:Dimension id="${id}" position="1"><s:ConceptIdentity><Ref class="Concept" id="${id}" /></s:ConceptIdentity><s:LocalRepresentation><s:Enumeration><Ref agencyID="ESTAT" class="Codelist" id="${list}" /></s:Enumeration></s:LocalRepresentation></s:Dimension>`;
const annotation = (type: string, title: string) => `<c:Annotation><c:AnnotationTitle>${title}</c:AnnotationTitle><c:AnnotationType>${type}</c:AnnotationType></c:Annotation>`;
const cities = Array.from({ length: 20 }, (_, i) => code(`AT${String(i).padStart(3, '0')}C`, `City ${i}`)).join('');
const STRUCTURE = `<m:Structure><s:Dataflow id="URB_CPOP1"><c:Annotations>${annotation('OBS_COUNT', '612759')}${annotation('OBS_PERIOD_OVERALL_LATEST', '2025')}${annotation('OBS_PERIOD_OVERALL_OLDEST', '1989')}</c:Annotations></s:Dataflow>`
    + `<s:Codelist agencyID="ESTAT" id="INDIC_UR">${code('DE1001V', 'Population on the 1st of January, total')}${code('DE1002V', 'Population on the 1st of January, male')}</s:Codelist>`
    + `<s:Codelist agencyID="ESTAT" id="CITIES">${cities}${code('FI002C', 'Tampere/Tammerfors')}${code('FI002F', 'Tampere &amp; region')}</s:Codelist>`
    + '<s:ConceptScheme id="X"><s:Concept id="indic_ur"><c:Name xml:lang="en">Urban audit indicator</c:Name></s:Concept><s:Concept id="cities"><c:Name xml:lang="en">Geopolitical entity (declaring)</c:Name></s:Concept></s:ConceptScheme>'
    + `<s:DimensionList>${dimension('indic_ur', 'INDIC_UR')}${dimension('cities', 'CITIES')}<s:TimeDimension id="TIME_PERIOD"></s:TimeDimension></s:DimensionList></m:Structure>`;
const QUEUED = '<env:Envelope><env:Body><ns0:syncResponse><queued><id>1</id><status>SUBMITTED</status></queued></ns0:syncResponse></env:Body></env:Envelope>';
const HEAD = 'STRUCTURE,STRUCTURE_ID,STRUCTURE_NAME,indic_ur,Urban audit indicator,cities,Geopolitical entity (declaring),TIME_PERIOD,Time,OBS_VALUE,Observation value,CONF_STATUS,Confidentiality status (flag)';
const ROW = 'dataflow,ESTAT:URB_CPOP1(1.0),"Population, cities",DE1001V,"Population on the 1st of January, total",FI002C,Tampere/Tammerfors,2025,,260180,,,';
/** Eurostat: a queue notice for the whole table, rows for a part of it. */
const eurostat = (u: URL): Response => (u.pathname.includes('/dataflow/ESTAT/urb_cpop1') && u.pathname.includes('/2.1/') ? new Response(STRUCTURE)
    : u.searchParams.has('c[cities]') ? new Response(`${HEAD}\n${ROW}\n`) : new Response(QUEUED));

beforeEach(() => { asked.length = 0; forgetCatalogueAnswers(); answer = eurostat; });

describe('a table of Eurostat', () => {
    it('is read at the address that names its codes, and other addresses stay as they are', () => {
        expect(NAMED).toContain('/sdmx/3.0/data/dataflow/ESTAT/urb_cpop1/1.0?');
        expect(new URL(NAMED).searchParams.get('labels')).toBe('name');
        expect(namedTableAddress(LISTED.replace('SDMX-CSV', 'tsv'))).toBe(NAMED);
        expect(namedTableAddress(LISTED.replace('SDMX-CSV', 'sdmx_2.1_structured'))).toBeNull();
        expect(namedTableAddress(LISTED.replace('ec.europa.eu', 'ec.europa.eu.example.org'))).toBeNull();
    });

    it('a queue notice in place of a large table is a file past the limit, and a code nobody has is an empty answer', async () => {
        await expect(fetchTableFile(NAMED, MB)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
        answer = () => new Response('<S:Fault><faultstring>INVALID_QUERY_DIMENSION_VALUE: not allowed: GEO=XX99.</faultstring></S:Fault>', { status: 400 });
        await expect(fetchTableFile(NAMED, MB)).rejects.toMatchObject({ code: 'NOTHING_LEFT' });
    });

    it('a server error is asked again, and one that stays is told', async () => {
        let left = 2;
        answer = () => (left-- > 0 ? new Response('EJB Exception', { status: 500 }) : new Response(`${HEAD}\n${ROW}\n`));
        expect(await fetchTableFile(NAMED, MB)).toMatchObject({ kind: 'csv' });
        answer = () => new Response('EJB Exception', { status: 500 });
        await expect(fetchTableFile(NAMED, MB)).rejects.toMatchObject({ code: 'SOURCE_UNREACHABLE', message: expect.stringContaining('500') });
    });

    it('its structure says what it holds: names beside codes, the totals and the years', async () => {
        const table = await surveyEurostat(NAMED);
        expect(table.rows).toBe(612759);
        expect(table.columns.map(c => c.name)).toEqual(['indic_ur', 'Urban audit indicator', 'cities', 'Geopolitical entity (declaring)', 'TIME_PERIOD', 'OBS_VALUE']);
        expect(table.columns[1]).toMatchObject({ values: ['Population on the 1st of January, total', 'Population on the 1st of January, male'], totals: ['Population on the 1st of January, total'] });
        expect(table.columns[4]).toMatchObject({ type: 'integer', from: '1989', to: '2025' });
    });

    it('a filter by name or by code becomes the codes and the years its server is asked for', async () => {
        const at = async (filter: string) => new URL(await eurostatPart(NAMED, filter)).searchParams;
        const byName = await at("contains(Geopolitical entity (declaring),'Tampere') and TIME_PERIOD ge 2020 and TIME_PERIOD lt 2024 and OBS_VALUE gt 5");
        expect(byName.get('c[cities]')).toBe('FI002C,FI002F');
        expect(byName.get('c[TIME_PERIOD]')).toBe('ge:2020+lt:2024');
        expect(byName.has('c[indic_ur]')).toBe(false);
        expect((await at("cities eq 'FI002C' and TIME_PERIOD eq 2025")).get('c[TIME_PERIOD]')).toBe('2025');
        await expect(at("cities eq 'Atlantis'")).rejects.toMatchObject({ code: 'NOTHING_LEFT' });
        await expect(at("city eq 'FI002C'")).rejects.toMatchObject({ code: 'BAD_FILTER' });
        await expect(at('OBS_VALUE gt 5')).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    });

    it('is one file of its dataset, and a look answers its columns when it is too large to read', async () => {
        const file = (format: string, url: string) => ({ format: { label: format }, access_url: [url], license: { id: 'CC_BY_4_0' }, title: { en: format } });
        answer = u => (u.hostname === 'data.europa.eu' ? new Response(JSON.stringify({ result: { id: 'd', title: { en: 'Population - cities' }, distributions: [file('CSV', LISTED), file('TSV', LISTED.replace('SDMX-CSV', 'tsv'))] } })) : eurostat(u));
        const config = { ...loadConfig().config, nodeId: 'n', reuseCatalogues: ['europa'] };
        expect(await lookAtMaterial({ storage: {} as never, config }, {} as never, { id: 'europa:d' })).toMatchObject({ ok: true, data: {
            files: [{ format: 'CSV', url: NAMED, table: true }], table: { rows: 612759, note: expect.stringContaining('filter') },
        } });
    });
});

describe('a search that names a city', () => {
    const entry = (id: string, title: string, country: string) => ({ id, title: { en: title }, country: { id: country }, distributions: [{ format: { label: 'CSV' } }] });

    it('finds the tables of cities, and puts the asked country before others', async () => {
        answer = u => {
            const facets = JSON.parse(u.searchParams.get('facets') ?? '{}') as { catalog?: string[]; country?: string[] };
            return new Response(JSON.stringify({ result: { results: facets.catalog ? [entry('pop-cities', 'Population structure - cities and greater cities', 'EUROPE')]
                : facets.country ? [entry('tre-map', 'Tampere guide map', 'fi')] : [entry('es-pop', 'Population of Aragon', 'es'), entry('es-pop2', 'Population of Murcia', 'es')] } }));
        };
        const items = await searchCatalogue('europa', ['tampere', 'population'], 'fi');
        expect(items.map(i => [i.id, i.country])).toEqual([['europa:es-pop', 'es'], ['europa:es-pop2', 'es'], ['europa:pop-cities', 'eu'], ['europa:tre-map', 'fi']]);
        expect(bestFirst(items, 'Tampere population', 'fi').map(i => i.id).slice(0, 2).sort()).toEqual(['europa:pop-cities', 'europa:tre-map']);
        // The place is a word for the catalogue's search; nothing else about the reader leaves.
        expect(asked.map(u => [...u.searchParams.keys()].sort().join())).toEqual(['filter,includes,limit,q', 'facets,filter,includes,limit,q', 'facets,filter,includes,limit,q']);
    });

    it('an answer that fails beside the first one costs nothing but its own items', async () => {
        answer = u => (u.searchParams.has('facets') ? new Response('', { status: 503 }) : new Response(JSON.stringify({ result: { results: [entry('a', 'Rents', 'es')] } })));
        expect(await searchCatalogue('europa', ['rents'], 'fi')).toHaveLength(1);
    });
});
