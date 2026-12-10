import {parseXY, rows} from './model.js';
import {IMPORT_TABLES} from './snapshot.js?v=5';

export const POSITIONS = 'PA_Positions';

export function isInventoryCopy(tables) {
  return !tables.includes('Inventaire') && Object.values(IMPORT_TABLES).every(table => tables.includes(table));
}

export function applyPosition(plant, correction) {
  return correction && parseXY(correction.XY_corrigee) ?
    {...plant, Position: correction, Localisation_XY_: correction.XY_corrigee} : plant;
}

export function createPositionRepository(grist) {
  const doc = grist.docApi;
  async function checkCopy() {
    const tables = await doc.listTables();
    if (!isInventoryCopy(tables)) throw new Error('Les corrections sont réservées à la copie de terrain.');
    return tables;
  }

  async function readPosition(id) {
    const found = rows(await doc.fetchTable(POSITIONS)).filter(row => row.Vegetal === id);
    if (found.length > 1) throw new Error('Plusieurs corrections correspondent à ce végétal.');
    return found[0] ?? null;
  }

  return {
    async setup() {
      if ((await checkCopy()).includes(POSITIONS)) return;
      await doc.applyUserActions([['AddTable', POSITIONS, [
        {id: 'Vegetal', type: 'Ref:' + IMPORT_TABLES.inventory},
        {id: 'XY_origine', type: 'Text'},
        {id: 'XY_corrigee', type: 'Text'},
        {id: 'Revision', type: 'Text'},
        {id: 'Date_correction', type: 'DateTime'},
      ]]]);
    },
    async save(plant, base, candidate, revision) {
      if (!parseXY(candidate) || !(await checkCopy()).includes(POSITIONS)) {
        throw new Error('La position ou la table de corrections est indisponible.');
      }
      const current = await readPosition(plant.id);
      if (current?.Revision === revision) return {saved: current};
      if ((current?.id ?? null) !== (base?.id ?? null) || current?.Revision !== base?.Revision ||
          current?.XY_corrigee !== base?.XY_corrigee) return {conflict: current};

      const table = grist.getTable(POSITIONS);
      const fields = {XY_corrigee: candidate, Revision: revision, Date_correction: Date.now() / 1000};
      let failure;
      try {
        if (base) {
          const require = {Vegetal: plant.id, id: base.id, Revision: base.Revision, XY_corrigee: base.XY_corrigee};
          await table.upsert({require, fields}, {add: false, parseStrings: false});
        } else {
          const require = {Vegetal: plant.id};
          await table.upsert({require, fields: {...fields, XY_origine: String(plant.SourceXY ?? '')}},
            {update: false, parseStrings: false});
        }
      } catch (error) {
        failure = error;
      }

      const saved = await readPosition(plant.id);
      if (saved?.Revision === revision) return {saved};
      if (failure) throw failure;
      return {conflict: saved};
    },
  };
}
