import {normalize} from './model.js';

export const IMPORT_TABLES = {inventory: 'Inventaire_Patrimoine_Arbore', sites: 'BD_SIPI'};
export const PHOTO_COLUMN = 'Photos_terrain';
export const PHOTO_SIGNATURE = 'Signature_photos_terrain';
export const IMPORT_FIELDS = {
  Type: 'Type', Genre_espece: 'Genre_espece', Cultivar: 'Cultivar', Port: 'Port',
  Plantation: 'Date_de_plantation', Localisation_XY_: 'Localisation_XY_', Hauteur: 'Si_arbre_hauteur_m_',
  Circonference: 'Si_arbre_circonference_tronc_cm_', Densite: 'Densite', Nombre: 'Si_massif_nombre',
  Deperissement: 'Si_massif_pourcentage_de_deperissement', Risque: 'Si_arbre_Risque', Etat: 'Etat_sanitaire',
  Intervention: 'Intervention_necessaire', Visite: 'Date_suivi_de_visite', Date_intervention: 'Date_d_intervention',
  Commentaires: 'Commentaires', Unite: 'Unite', Repere: 'N_SIPI', Numero: 'N_vegetal',
  Photo: 'Photo', Site_original: 'Site', Nom_college: 'Nom_college', N_de_reference: 'N_de_reference',
};

export function snapshotPlant(row, siteId) {
  const transcription = Object.fromEntries(Object.entries(IMPORT_FIELDS).map(([field, source]) => [field, row[source]]));
  const plant = {id: row.id, Site: siteId, ...transcription, Date_abattage: row.Date_abattage,
    SourceXY: row.Localisation_XY_ ?? '', Photo: row[PHOTO_COLUMN]};
  if (!plant.Localisation_XY_ && row.Latitude && row.Longitude) {
    plant.Localisation_XY_ = row.Latitude + ',' + row.Longitude;
  }
  plant.ImportedPosition = plant.Localisation_XY_;
  return plant;
}

export function prepareSnapshot(registry, inventory) {
  const clean = value => String(value ?? '').trim();
  const sites = registry.filter(row => [row.Nom_College, row.Adresse, row.Code_GIMA].some(clean)).map(row => ({
    id: row.id, Nom: clean(row.Nom_College) || clean(row.Site) || clean(row.Code_GIMA) || 'Site',
    Adresse: clean(row.Adresse), Commune: '', Code_GIMA: clean(row.Code_GIMA),
  }));
  const byCode = new Map();
  const byName = new Map();
  const index = (map, key, site) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(site);
  };
  for (const site of sites) {
    index(byCode, normalize(site.Code_GIMA), site);
    index(byName, normalize(site.Nom), site);
  }
  const grouped = new Map();
  const registered = new Map(sites.map(site => [site.id, site]));
  const plants = [];
  const archived = [];
  for (const row of inventory) {
    const sameCode = byCode.get(normalize(row.N_de_reference)) ?? [];
    const sameName = byName.get(normalize(row.Nom_college)) ?? [];
    const sameAddress = sameName.filter(site => normalize(site.Adresse) === normalize(row.Adresse) && site.Adresse);
    const distinct = sameCode.length ? sameCode : sameAddress;
    let site = registered.get(row.Site_terrain) ?? (distinct.length === 1 ? distinct[0] : null);
    if (!site) {
      const key = JSON.stringify([row.N_de_reference, row.Nom_college, row.Adresse, row.Site].map(clean));
      site = grouped.get(key);
      if (!site) {
        site = {id: 'inventaire-' + row.id, Nom: clean(row.Nom_college) || clean(row.Site) || 'Végétaux sans site renseigné',
          Adresse: clean(row.Adresse), Commune: '', Code_GIMA: clean(row.N_de_reference), unresolved: true};
        grouped.set(key, site);
        sites.push(site);
      }
    }
    const plant = snapshotPlant(row, site.id);
    (plant.Date_abattage == null ? plants : archived).push(plant);
  }
  return {sites, plants, archived, parcels: [], links: [], visits: []};
}
