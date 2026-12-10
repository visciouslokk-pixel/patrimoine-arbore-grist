import {rows} from './model.js';
import {IMPORT_TABLES, PHOTO_COLUMN, PHOTO_SIGNATURE} from './snapshot.js?v=8';
import {isInventoryCopy} from './positions.js?v=2';

export const STAGING = 'PA_Reprise_Photos';
const TABLE = IMPORT_TABLES.inventory;
const same = (left, right) => left.length === right.length && left.every((id, i) => id === right[i]);

export function attachmentIds(value) {
  return Array.isArray(value) ? value.filter(id => Number.isSafeInteger(id) && id > 0) : [];
}

function legacyIds(value) {
  const text = String(value ?? '').trim();
  return /^\d+(?:\s*,\s*\d+)*$/.test(text) ? text.split(',').map(Number) : attachmentIds(value);
}

function sourceKey(record) {
  return [record.N_SIPI, record.N_de_reference, record.N_vegetal, record.Localisation_XY_]
    .map(value => String(value ?? '').trim());
}

export function photoDownload(info, id, row) {
  const url = new URL(info.baseUrl + '/attachments/' + id + '/download');
  url.searchParams.set('auth', info.token);
  url.searchParams.set('tableId', TABLE);
  url.searchParams.set('colId', PHOTO_COLUMN);
  url.searchParams.set('rowId', String(row));
  return url.href;
}

export function nativePhotoLink(info, anchor, row) {
  const [page, section, column] = anchor.split('.');
  const url = new URL(info.baseUrl);
  const [org, docId] = url.pathname.split('/api/docs/');
  if (!docId || !page) return null;
  url.pathname = (org || '/doc') + '/' + docId + '/p/' + page;
  if (section) url.hash = 'a1.s' + section + '.r' + row + (column ? '.c' + column : '');
  return url.href;
}

export function createPhotoRepository(grist) {
  const doc = grist.docApi;
  async function checkCopy() {
    const tables = await doc.listTables();
    if (!isInventoryCopy(tables)) throw new Error('Les photos sont modifiables dans la copie de terrain.');
    return tables;
  }
  async function read() { return rows(await doc.fetchTable(TABLE)); }
  async function change(plantId, transform) {
    await checkCopy();
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = (await read()).find(row => row.id === plantId);
      if (!current || !Object.hasOwn(current, PHOTO_COLUMN)) throw new Error('La fiche ou sa colonne photo est introuvable.');
      const raw = current[PHOTO_COLUMN];
      const ids = attachmentIds(raw);
      const desired = transform(ids);
      if (same(ids, desired)) return raw;
      const require = {id: plantId, [PHOTO_SIGNATURE]: ids.join(',')};
      try {
        await grist.getTable(TABLE).upsert({require, fields: {[PHOTO_COLUMN]: desired.length ? ['L', ...desired] : null}},
          {add: false, parseStrings: false});
      } catch (error) {
        const confirmed = (await read()).find(row => row.id === plantId)?.[PHOTO_COLUMN];
        const live = attachmentIds(confirmed);
        if (same(live, transform(live))) return confirmed;
        throw error;
      }
    }
    const confirmed = (await read()).find(row => row.id === plantId)?.[PHOTO_COLUMN];
    const live = attachmentIds(confirmed);
    if (same(live, transform(live))) return confirmed;
    throw new Error('La liste de photos a changé. Réessayez après actualisation.');
  }
  return {
    async setup(stage) {
      const tables = await checkCopy();
      const table = await doc.fetchTable(TABLE);
      const actions = [];
      if (!Object.hasOwn(table, PHOTO_COLUMN)) actions.push(['AddColumn', TABLE, PHOTO_COLUMN, {type: 'Attachments', label: 'Photos terrain'}]);
      if (!Object.hasOwn(table, PHOTO_SIGNATURE)) actions.push(['AddColumn', TABLE, PHOTO_SIGNATURE, {
        type: 'Text', isFormula: true, formula: '\",\".join(str(photo.id) for photo in $' + PHOTO_COLUMN + ')',
      }]);
      if (stage && !tables.includes(STAGING)) actions.push(['AddTable', STAGING, [{id: 'Fichiers', type: 'Attachments'}]]);
      if (actions.length) await doc.applyUserActions(actions);
    },
    token(readOnly = true) { return doc.getAccessToken({readOnly}); },
    async album(id) {
      const current = (await read()).find(row => row.id === id);
      if (!current) throw new Error('La fiche est introuvable.');
      return current[PHOTO_COLUMN];
    },
    async upload(file) {
      await checkCopy();
      const info = await doc.getAccessToken({readOnly: false});
      const url = new URL(info.baseUrl + '/attachments');
      url.searchParams.set('auth', info.token);
      const data = new FormData();
      data.append('upload', file, file.name);
      const response = await fetch(url, {method: 'POST', headers: {'X-Requested-With': 'XMLHttpRequest'}, body: data});
      if (!response.ok) throw new Error('Envoi refusé par Grist.');
      const ids = attachmentIds(await response.json());
      if (ids.length !== 1) throw new Error('Envoi non confirmé par Grist.');
      return ids[0];
    },
    add(id, files) { return change(id, current => [...new Set([...current, ...files])]); },
    remove(id, attachment) { return change(id, current => current.filter(value => value !== attachment)); },
    async migrate(manifest) {
      const tables = await checkCopy();
      if (!tables.includes(STAGING)) throw new Error('La table temporaire de reprise est indisponible.');
      const stagedRows = rows(await doc.fetchTable(STAGING));
      const staged = new Set(stagedRows.flatMap(row => attachmentIds(row.Fichiers)));
      if (manifest.version !== 1 || !Array.isArray(manifest.plants) || !manifest.plants.length) throw new Error('Le fichier de rattachement est invalide.');
      const rowsToUpdate = await read();
      const ids = new Set();
      const plans = manifest.plants.map(plant => {
        const matching = rowsToUpdate.filter(row => JSON.stringify(sourceKey(row)) === JSON.stringify(plant.key) &&
          (row.Photo == null || row.Photo === '' || same(legacyIds(row.Photo), plant.original)));
        if (matching.length !== 1 || ids.has(matching[0].id) || plant.original.length !== plant.attachments.length ||
            !plant.attachments.every(id => staged.has(id))) throw new Error('Une fiche ou un fichier de reprise ne correspond pas à la copie.');
        const record = matching[0];
        ids.add(record.id);
        return {id: record.id, before: record[PHOTO_COLUMN] ?? null, desired: [...new Set([...attachmentIds(record[PHOTO_COLUMN]), ...plant.attachments])]};
      });
      const pending = plans.filter(plan => !same(attachmentIds(plan.before), plan.desired));
      if (pending.length) await grist.getTable(TABLE).upsert(pending.map(plan => ({
        require: {id: plan.id, [PHOTO_SIGNATURE]: attachmentIds(plan.before).join(',')}, fields: {[PHOTO_COLUMN]: ['L', ...plan.desired]},
      })), {add: false, parseStrings: false});
      const after = new Map((await read()).map(row => [row.id, attachmentIds(row[PHOTO_COLUMN])]));
      if (plans.some(plan => !plan.desired.every(id => after.get(plan.id)?.includes(id)))) {
        throw new Error('Certains liens ont changé en cours de reprise. Relancez la vérification avec le même fichier.');
      }
      return {plants: plans.length, links: manifest.plants.reduce((total, plant) => total + plant.attachments.length, 0)};
    },
  };
}
