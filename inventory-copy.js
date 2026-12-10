import {formatXY, normalize, parseXY, PLANT_FIELDS, rows} from './model.js';
import {IMPORT_FIELDS, IMPORT_TABLES, PHOTO_COLUMN, PHOTO_SIGNATURE} from './snapshot.js?v=8';
import {isInventoryCopy} from './positions.js?v=2';

const inventory = IMPORT_TABLES.inventory;
const columns = {Site_terrain: 'Ref:' + IMPORT_TABLES.sites, Demande_terrain: 'Text', Date_abattage: 'Date'};
const ready = table => Object.keys(columns).every(id => Object.hasOwn(table, id));

export function createInventoryCopyRepository(grist) {
  const doc = grist.docApi;
  async function checkCopy() {
    if (!isInventoryCopy(await doc.listTables())) throw new Error('La saisie est réservée à la copie de terrain.');
    return doc.fetchTable(inventory);
  }
  return {
    async read() {
      const table = await doc.fetchTable(inventory);
      return {inventory: rows(table), terrainReady: ready(table),
        photosReady: Object.hasOwn(table, PHOTO_COLUMN) && Object.hasOwn(table, PHOTO_SIGNATURE)};
    },
    async setup() {
      const table = await checkCopy();
      const missing = Object.entries(columns).filter(([id]) => !Object.hasOwn(table, id));
      if (missing.length) await doc.applyUserActions(missing.map(([id, type]) => ['AddColumn', inventory, id, {type}]));
    },
    async add(siteId, draft, requestId) {
      const table = await checkCopy();
      const point = parseXY(draft.Localisation_XY_);
      if (!ready(table) || !point || !draft.Type) throw new Error('La saisie du végétal est incomplète.');
      const require = {Demande_terrain: requestId};
      const verify = table => {
        const found = rows(table).filter(record => record.Demande_terrain === requestId);
        if (found.length > 1 || (found.length && found[0].Site_terrain !== siteId)) throw new Error('Tentative de saisie ambiguë.');
        return found[0];
      };
      const existing = verify(table);
      if (existing) return existing;
      const site = rows(await doc.fetchTable(IMPORT_TABLES.sites)).find(row => row.id === siteId);
      if (!site || ![site.Code_GIMA, site.Nom_College, site.Adresse].some(normalize)) throw new Error('Le site a été retiré du référentiel.');
      const fields = Object.fromEntries(PLANT_FIELDS.filter(key => Object.hasOwn(draft, key)).map(key => [IMPORT_FIELDS[key], draft[key]]));
      Object.assign(fields, {
        Site_terrain: siteId, Nom_college: site.Nom_College, N_de_reference: site.Code_GIMA, Adresse: site.Adresse,
        Site: site.Site, Localisation_XY_: formatXY(point), Latitude: point[1], Longitude: point[0],
      });
      let failure;
      try {
        await grist.getTable(inventory).upsert({require, fields}, {update: false, onMany: 'none', parseStrings: false});
      } catch (error) { failure = error; }
      const saved = verify(await doc.fetchTable(inventory));
      if (!saved) throw failure ?? new Error('Création non confirmée.');
      return saved;
    },
    async setFellingDate(plantId, before, after) {
      const table = await checkCopy();
      if (!ready(table)) throw new Error('La date d’abattage est indisponible.');
      const current = rows(table).find(row => row.id === plantId);
      if (!current) return {missing: true};
      if (current.Date_abattage === after || current.Date_abattage !== before) {
        return {date: current.Date_abattage, conflict: current.Date_abattage !== after};
      }
      const require = {id: plantId, Date_abattage: before};
      let failure;
      try {
        await grist.getTable(inventory).upsert({require, fields: {Date_abattage: after}}, {add: false, parseStrings: false});
      } catch (error) { failure = error; }
      const saved = rows(await doc.fetchTable(inventory)).find(row => row.id === plantId);
      if (!saved) return {missing: true};
      if (saved.Date_abattage === after) return {date: after};
      if (failure) throw failure;
      return {date: saved.Date_abattage, conflict: true};
    },
  };
}
