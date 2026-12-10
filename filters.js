import {dateInput, normalize, parseXY} from './model.js';

export const choices = [
  ['Type', 'Type de végétal'],
  ['Genre_espece', 'Genre espèce'],
  ['Cultivar', 'Cultivar'],
  ['Port', 'Port'],
  ['Etat', 'État sanitaire'],
  ['Risque', 'Risque'],
  ['Intervention', 'Intervention nécessaire'],
  ['Unite', 'Unité'],
];
export const dates = [
  ['Plantation', 'Date de plantation'],
  ['Visite', 'Date de visite du végétal'],
  ['Date_intervention', 'Date d’intervention renseignée'],
];
export const measurements = [
  ['Densite', 'Densité'], ['Hauteur', 'Hauteur (m)'], ['Circonference', 'Circonférence du tronc (cm)'],
  ['Nombre', 'Nombre'], ['Deperissement', 'Dépérissement (%)'],
];
const splitFields = new Set(['Etat', 'Intervention']);

function optionsFor(field, value) {
  const values = Array.isArray(value) ? value.filter(item => item !== 'L') :
    splitFields.has(field) ? String(value ?? '').split(/[,;\n]+/) : [value];
  return values.map(item => String(item ?? '').trim()).filter(Boolean);
}

export function listChoices(plants, field) {
  return [...new Set(plants.flatMap(plant => optionsFor(field, plant[field])))]
    .sort((a, b) => a.localeCompare(b, 'fr'));
}

function matchesPlant(plant, filters) {
  for (const [field] of choices) {
    if (filters[field] && !optionsFor(field, plant[field]).some(value => normalize(value) === normalize(filters[field]))) return false;
  }
  for (const [field] of dates) {
    if (filters[field] && filters[field] !== dateInput(plant[field])) return false;
  }
  for (const [field] of measurements) {
    const min = filters[field + 'Min'];
    const max = filters[field + 'Max'];
    if (min || max) {
      const value = Number(plant[field]);
      if (plant[field] === '' || plant[field] == null || !Number.isFinite(value) ||
          (min && value < Number(min)) || (max && value > Number(max))) return false;
    }
  }
  if (filters.Position && (filters.Position === 'oui') !== Boolean(parseXY(plant.Localisation_XY_))) return false;
  if (filters.Photo && (filters.Photo === 'oui') !== Boolean(Array.isArray(plant.Photo) && plant.Photo[0] === 'L' && plant.Photo.length > 1)) return false;
  if (filters.Repere && ![plant.Repere, plant.Numero, plant.id].some(value => normalize(value).includes(normalize(filters.Repere)))) return false;
  return !filters.Commentaires || normalize(plant.Commentaires).includes(normalize(filters.Commentaires));
}

export function filterSites(data, filters) {
  const plantCriteria = Object.keys(filters).some(key => key !== 'Passage' && filters[key]);
  const visitFilter = filters.Passage;
  const visited = new Set(data.visits.filter(visit =>
    visitFilter && visitFilter === dateInput(visit.Date),
  ).map(visit => visit.Site));
  const matches = new Map(data.sites.filter(site => !visitFilter || visited.has(site.id)).map(site => [site.id, []]));
  for (const plant of data.plants) {
    if (matches.has(plant.Site) && (!plantCriteria || matchesPlant(plant, filters))) matches.get(plant.Site).push(plant.id);
  }
  if (plantCriteria) {
    for (const [site, plants] of matches) {
      if (!plants.length) matches.delete(site);
    }
  }
  return matches;
}
