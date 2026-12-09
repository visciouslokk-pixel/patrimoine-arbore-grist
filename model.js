export const TABLES = {
  sites: 'PA_Sites',
  parcels: 'PA_Parcelles',
  links: 'PA_Sites_Parcelles',
  plants: 'PA_Vegetaux',
  visits: 'PA_Passages',
};
export const TYPES = ['Arbre', 'Haie', 'Boisement', 'Massif', 'Pelouse', 'Plante envahissante'];
export const RISK = ['Faible', 'Moyen', 'Élevé'];
export const PARCEL = '69383000AZ0239';
export const PLANT_FIELDS = [
  'Type', 'Genre_espece', 'Cultivar', 'Port', 'Plantation', 'Localisation_XY_', 'Hauteur',
  'Circonference', 'Densite', 'Nombre', 'Deperissement', 'Risque', 'Etat', 'Intervention',
  'Visite', 'Date_intervention', 'Commentaires',
];
const demo = {
  sites: [
    {id: 1, Nom: 'Collège Gilbert Dru', Adresse: '42 rue Jeanne Hachette', Commune: 'Lyon 3e', Code_GIMA: 'ESSAI-01', Localisation_XY_: '45.7532,4.863729'},
    {id: 2, Nom: 'Bâtiment annexe (fictif)', Adresse: '42 rue Jeanne Hachette', Commune: 'Lyon 3e', Code_GIMA: 'ESSAI-02'},
    {id: 3, Nom: 'Site sans coordonnées (fictif)', Adresse: '', Commune: 'Lyon 3e', Code_GIMA: 'ESSAI-03'},
  ],
  parcels: [{id: 1, Reference: PARCEL}],
  links: [{id: 1, Site: 1, Parcelle: 1}],
  plants: [
    {id: 1, Site: 1, Type: 'Arbre', Genre_espece: 'Érable', Localisation_XY_: '45.75335,4.86415', Hauteur: 7},
    {id: 2, Site: 1, Type: 'Haie', Genre_espece: 'Troène', Localisation_XY_: ''},
  ],
  visits: [],
};
const text = 'Text';
const number = 'Numeric';
const date = 'Date';
const ref = table => 'Ref:' + TABLES[table];
const schema = {
  sites: {Nom: text, Adresse: text, Commune: text, Code_GIMA: text, Localisation_XY_: text},
  parcels: {Reference: text},
  links: {Site: ref('sites'), Parcelle: ref('parcels')},
  plants: {
    Site: ref('sites'), Demande: text, Revision: text, Type: text, Genre_espece: text, Cultivar: text,
    Port: text, Plantation: date, Localisation_XY_: text, Hauteur: number, Circonference: number,
    Densite: number, Nombre: 'Int', Deperissement: number, Risque: text, Etat: text,
    Intervention: text, Visite: date, Date_intervention: date, Commentaires: text, Photo: 'Attachments',
  },
  visits: {Site: ref('sites'), Demande: text, Date: date, Observation: text},
};

export function normalize(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

export function parseXY(raw) {
  const pair = String(raw ?? '').split(',').map(part => part.trim());
  if (pair.length !== 2 || pair.some(part => !/^[+-]?\d+(?:\.\d+)?$/.test(part))) return null;
  const [lat, lon] = pair.map(Number);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}

export function formatXY([lon, lat]) {
  return lat.toFixed(7) + ',' + lon.toFixed(7);
}

export function dateInput(value) {
  return value ? new Date(value * 1000).toISOString().slice(0, 10) : '';
}

export function timestamp(value) {
  return value ? Date.parse(value + 'T00:00:00Z') / 1000 : null;
}

export function rows(table) {
  if (!Array.isArray(table.id)) throw new Error('Le document Grist a renvoyé un format de table inattendu.');
  return table.id.map((id, index) => Object.fromEntries(
    Object.entries(table).map(([field, values]) => [field, values[index]]),
  ));
}

export function demoData() {
  return structuredClone(demo);
}

export function createRepository(grist, allowSetup = false) {
  const doc = grist.docApi;
  const isBlankPilot = async tables => allowSetup && tables.length === 1 && tables[0] === 'Table1' &&
    (await doc.fetchTable('Table1')).id.length === 0;
  return {
    async inspect() {
      const tables = await doc.listTables();
      const ready = Object.values(TABLES).every(table => tables.includes(table));
      const setup = !ready && await isBlankPilot(tables);
      return {ready, setup, tables};
    },
    async setup() {
      if (!await isBlankPilot(await doc.listTables())) {
        throw new Error('L’initialisation est réservée au document pilote vide.');
      }
      const actions = Object.entries(schema).map(([key, columns]) => [
        'AddTable', TABLES[key], Object.entries(columns).map(([id, type]) => ({id, type})),
      ]);
      for (const [key, records] of Object.entries(demo)) {
        for (const {id, ...fields} of records) actions.push(['AddRecord', TABLES[key], id, fields]);
      }
      await doc.applyUserActions(actions);
    },
    async load() {
      return Object.fromEntries(await Promise.all(
        Object.entries(TABLES).map(async ([key, table]) => [key, rows(await doc.fetchTable(table))]),
      ));
    },
    async read(table) { return rows(await doc.fetchTable(table)); },
    async add(key, fields, requestId) {
      const table = TABLES[key];
      const verify = async () => {
        const found = rows(await doc.fetchTable(table)).filter(row => row.Demande === requestId);
        if (found.length > 1) throw new Error('Plusieurs lignes portent cette tentative. Contrôlez-les dans Grist.');
        return found[0];
      };
      const existing = await verify();
      if (existing) return existing;
      try {
        await grist.getTable(table).upsert({require: {Demande: requestId}, fields}, {update: false, parseStrings: false});
      } catch (error) {
        const saved = await verify().catch(() => undefined);
        if (saved) return saved;
        throw error;
      }
      const saved = await verify();
      if (!saved) throw new Error('Grist n’a pas confirmé la création.');
      return saved;
    },
    async updatePlant(base, fields, revision) {
      const table = TABLES.plants;
      const require = {id: base.id, Site: base.Site, Revision: base.Revision};
      for (const field of Object.keys(fields)) require[field] = base[field];
      let failure;
      try {
        await grist.getTable(table).upsert(
          {require, fields: {...fields, Revision: revision}},
          {add: false, parseStrings: false},
        );
      } catch (error) {
        failure = error;
      }
      const current = rows(await doc.fetchTable(table)).find(row => row.id === base.id);
      if (current?.Revision === revision) return {saved: current};
      if (failure) throw failure;
      return {conflict: current ?? null};
    },
  };
}
