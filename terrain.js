import {createRepository, dateInput, formatXY, normalize, parseXY, timestamp, RISK, TYPES, PLANT_FIELDS} from './model.js';
import {contains} from './cartography.js';
import {createMetropoleMap, downloadMap, importMap, findAddresses, findParcels, parcelsIn, savedMap} from './metropole.js?v=10';
import {IMPORT_TABLES, prepareSnapshot, snapshotPlant} from './snapshot.js?v=8';
import {choices, dates, measurements, filterSites, listChoices} from './filters.js';
import {applyPosition, createPositionRepository, isInventoryCopy, POSITIONS} from './positions.js?v=2';
import {createInventoryCopyRepository} from './inventory-copy.js?v=3';
import {attachmentIds, createPhotoRepository, nativePhotoLink, photoDownload, STAGING} from './photos.js?v=3';

const $ = id => document.getElementById(id);
const state = {
  data: {sites: [], plants: [], parcels: [], links: [], visits: []},
  repo: null, connected: false, snapshot: false, bundle: null, detail: false, site: null,
  parcel: null, currentFeature: null, features: [], shownFeatures: [], publicAddress: null,
  plant: null, mode: 'site', draft: null, armed: false, cadastre: false,
  filters: null, matches: null, showAllPlants: false,
  hasPositions: false, canCorrect: false, canManageInventory: false, positionDraft: null,
  photosReady: false, photoBusy: false, photoAlbum: null,
};
const grist = window.grist;
const queryParams = new URLSearchParams(location.search);
const enableCorrections = queryParams.get('positions') === '1' && queryParams.get('readonly') !== 'true';
const enableInventory = queryParams.get('saisie') === '1' && queryParams.get('readonly') !== 'true';
const positionRepo = grist && createPositionRepository(grist);
const inventoryRepo = grist && createInventoryCopyRepository(grist);
const photoRepo = grist && createPhotoRepository(grist);
const migratingPhotos = queryParams.get('reprisePhotos') === '1' && enableInventory;
let lastViewport;
let parcelTimer;
let parcelRequest;
let searchRequest;
let downloadRequest;
const map = createMetropoleMap($('map'), {
  onPoint(point) {
    if (state.positionDraft && state.armed) {
      state.armed = false;
      state.positionDraft.candidate = formatXY(point);
      render();
      reveal('panel');
      return;
    }
    if (!state.draft) return;
    state.armed = false;
    state.draft.fields.Localisation_XY_ = formatXY(point);
    state.draft.confirmed = false;
    state.mode = 'plant-form';
    render();
    reveal('panel');
  },
  onPlant: showPlant,
  onParcel(feature) { if (!state.draft && !state.positionDraft) showParcel(feature); },
  onBounds(bounds, zoom) {
    lastViewport = {bounds, zoom};
    $('zoom-reading').value = 'Zoom ' + zoom;
    $('zoom-in').disabled = zoom >= 20;
    $('zoom-out').disabled = zoom <= 10;
    if (!downloadRequest) mapStatus();
    scheduleParcels();
  },
  onStatus: zoneStatus,
});

function element(tag, value = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = className;
  return node;
}

function button(label, handler, className = '') {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function say(message = '', error = false) {
  $('notice').textContent = message;
  $('notice').className = error ? 'error' : '';
}

function reveal(id) {
  if (matchMedia('(max-width: 710px)').matches) $(id).scrollIntoView({block: 'nearest'});
}

function zoneStatus(message) {
  $('zone-status').textContent = message;
}

function scheduleParcels() {
  clearTimeout(parcelTimer);
  parcelRequest?.abort();
  if (!state.cadastre || !lastViewport || lastViewport.zoom < 16) {
    state.features = [];
    return;
  }
  parcelTimer = setTimeout(async () => {
    const controller = new AbortController();
    parcelRequest = controller;
    try {
      state.features = await parcelsIn(lastViewport.bounds, AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
      renderMap();
    } catch (error) {
      if (!controller.signal.aborted) say('Le cadastre détaillé est momentanément indisponible.', true);
    }
  }, 250);
}

function mapStatus() {
  $('download').textContent = state.bundle?.detail ? 'Vérifier la mise à jour' : state.bundle ?
    'Télécharger le détail HD · 82 Mo' : 'Télécharger la carte HD · 113 Mo';
  $('detail').hidden = !state.bundle;
  if (!state.bundle) {
    zoneStatus('Orthophoto métropolitaine en ligne · carte HD téléchargeable');
    return;
  }
  const activeZoom = state.bundle.detail?.manifest.zoom ?? state.bundle.manifest.maxZoom;
  const label = state.bundle.detail ? 'Carte HD de la Métropole' : 'Carte standard';
  zoneStatus(state.detail ? 'Orthophoto détaillée en ligne · fond local en secours' :
    label + ' disponible sur cet appareil' + (lastViewport?.zoom > activeZoom ? ' · image locale agrandie' : ''));
}

function backToSite() {
  if (state.draft?.pending || state.photoBusy || !mayMoveAwayFromPosition()) return;
  const verify = state.draft?.attempted;
  state.draft = null;
  state.armed = false;
  state.mode = 'site';
  state.plant = null;
  say();
  render();
  if (verify) void refresh();
}

function mayMoveAwayFromPosition() {
  if (!state.positionDraft) return true;
  say('Terminez le déplacement ou choisissez Annuler dans la fiche.', true);
  return false;
}

function mayNavigate() {
  if (state.photoBusy) return false;
  if (!mayMoveAwayFromPosition()) return false;
  if (!state.draft) return true;
  say('Terminez la saisie ou choisissez Annuler dans la fiche.', true);
  return false;
}

function showInventoryList() {
  if (!mayNavigate()) return;
  state.site = null;
  state.parcel = null;
  state.currentFeature = null;
  state.publicAddress = null;
  state.shownFeatures = [];
  state.plant = null;
  state.mode = 'site';
  searchRequest?.abort();
  $('results').hidden = true;
  say();
  render();
}

function siteParcels(siteId) {
  const keys = state.data.links.filter(link => link.Site === siteId).map(link => link.Parcelle);
  return state.data.parcels.filter(parcel => keys.includes(parcel.id));
}

function findParcel(reference) {
  return state.currentFeature?.properties.identifiant === reference ? state.currentFeature :
    state.features.find(item => item.properties.identifiant === reference);
}

function sitePlants(site = state.site) {
  return state.data.plants.filter(plant => plant.Site === site);
}

function siteArchived(site = state.site) {
  return (state.data.archived ?? []).filter(plant => plant.Site === site);
}

function visiblePlants(site, plants) {
  const selectedIds = state.matches?.get(site);
  return selectedIds && !state.showAllPlants ? plants.filter(plant => selectedIds.includes(plant.id)) : plants;
}

function focusSite() {
  closeComparison();
  const site = state.data.sites.find(row => row.id === state.site);
  const points = [state.publicAddress?.point, parseXY(site?.Localisation_XY_),
    ...sitePlants().map(plant => parseXY(plant.Localisation_XY_))].filter(Boolean);
  map.center(points, state.currentFeature);
}

async function showSite(site, feature = null) {
  if (!mayNavigate()) return;
  closeComparison();
  state.site = site?.id ?? null;
  state.publicAddress = null;
  state.currentFeature = feature;
  state.shownFeatures = [];
  state.parcel = feature?.properties.identifiant ?? (site ? siteParcels(site.id)[0]?.Reference : null);
  if (feature) enableCadastre();
  state.plant = null;
  state.showAllPlants = false;
  state.mode = 'site';
  $('results').hidden = true;
  say();
  render();
  reveal('map');
  const knownPoints = site && (parseXY(site.Localisation_XY_) || sitePlants(site.id).some(plant => parseXY(plant.Localisation_XY_)));
  if (feature || knownPoints || !site?.Adresse) focusSite();
  else say('Adresse connue dans Grist. Utilisez « Localiser l’adresse » pour la situer sur la carte.');
}

function enableCadastre() {
  state.cadastre = true;
  $('cadastre').setAttribute('aria-pressed', 'true');
}

function showParcel(feature) {
  if (!mayNavigate()) return;
  void showSite(null, feature);
}

function showAddress(hit) {
  if (!mayNavigate()) return;
  state.publicAddress = hit;
  state.site = null;
  state.parcel = null;
  state.currentFeature = null;
  state.shownFeatures = [];
  state.plant = null;
  state.mode = 'site';
  $('results').hidden = true;
  say();
  render();
  focusSite();
  reveal('map');
}

function showPlant(id) {
  if (!mayNavigate()) return;
  const active = sitePlants().find(plant => plant.id === id);
  if (!active && !siteArchived().some(plant => plant.id === id)) return;
  closeComparison();
  say();
  state.plant = id;
  state.mode = 'plant';
  render();
  const point = parseXY(active?.Localisation_XY_);
  if (point) map.center([point]);
  reveal('panel');
}

function resultButton(title, subtitle, handler) {
  const row = button('', handler, 'row');
  row.append(element('strong', title), element('small', subtitle));
  return row;
}

function countLabel(count, singular, plural) {
  return count + ' ' + (count === 1 ? singular : plural);
}

function filterInput(name, label, type, options) {
  const wrap = element('label', label);
  const input = document.createElement(options ? 'select' : 'input');
  input.name = name;
  if (options) {
    for (const [value, text] of [['', 'Tous'], ...options]) {
      const option = element('option', text);
      option.value = value;
      input.append(option);
    }
  } else {
    input.type = type;
    if (type === 'number') input.step = 'any';
  }
  wrap.append(input);
  return wrap;
}

function filterGroup(title, inputs, open = false) {
  const fieldset = element('details');
  fieldset.open = open;
  const fields = element('div', '', 'fields');
  fields.append(...inputs);
  fieldset.append(element('summary', title), fields);
  return fieldset;
}

function buildFilters() {
  const fields = $('filter-fields');
  const previous = new FormData($('filters'));
  const primary = choices.map(([field, label]) => filterInput(field, label, null,
    listChoices(state.data.plants, field).map(value => [value, value]),
  ));
  const dateFields = dates.map(([field, label]) => filterInput(field, label, 'date'));
  if (!state.snapshot) dateFields.push(filterInput('Passage', 'Passage du site', 'date'));
  const metricFields = measurements.flatMap(([field, label]) => [
    filterInput(field + 'Min', label + ' min.', 'number'),
    filterInput(field + 'Max', label + ' max.', 'number'),
  ]);
  const extra = [
    filterInput('Position', 'Coordonnées', null, [['oui', 'Renseignées'], ['non', 'Absentes ou invalides']]),
    filterInput('Repere', 'N° de végétal ou SIPI', 'search'),
    filterInput('Commentaires', 'Commentaire contient', 'search'),
  ];
  if (!state.snapshot || state.photosReady) extra.push(filterInput('Photo', 'Photos', null, [['oui', 'Avec photos'], ['non', 'Sans photo']]));
  fields.replaceChildren(
    filterGroup('Végétal et intervention', primary, true),
    filterGroup('Dates de plantation, de visite et d’intervention', dateFields, true),
    filterGroup('Mesures et autres champs', [...metricFields, ...extra]),
  );
  for (const [name, value] of previous) {
    const input = $('filters').elements.namedItem(name);
    if (input) input.value = value;
  }
}

function applyFilters() {
  const values = Object.fromEntries([...new FormData($('filters'))].map(([key, value]) => [key, value.trim()]));
  for (const [key, min] of Object.entries(values)) {
    if (!key.endsWith('Min')) continue;
    const max = values[key.replace(/Min$/, 'Max')];
    if (min && max && Number(min) > Number(max)) {
      say('Vérifiez les bornes de la mesure.', true);
      return;
    }
  }
  state.filters = Object.values(values).some(Boolean) ? values : null;
  state.matches = state.filters && filterSites(state.data, state.filters);
  showInventoryList();
  $('advanced').open = false;
  reveal('panel');
}

function searchSites(query) {
  const searchText = value => normalize(value).replace(/[^a-z0-9 ]/g, ' ');
  const normalized = searchText(query);
  const words = normalized.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return state.data.sites.filter(site => {
    const text = searchText([site.Nom, site.Adresse, site.Commune, site.Code_GIMA,
      ...siteParcels(site.id).map(parcel => parcel.Reference)].join(' '));
    return words.every(word => text.includes(word));
  });
}

function showSearchResults(sites, hits = [], parcels = []) {
  const result = $('results');
  result.replaceChildren();
  result.hidden = false;
  const groups = new Map();
  for (const site of sites) {
    const address = [site.Adresse, site.Commune].filter(Boolean).join(' · ');
    const key = site.Adresse ? normalize(address) : 'site-' + site.id;
    if (!groups.has(key)) {
      const section = element('section', '', 'result-group');
      section.append(element('h3', address || 'Adresse à compléter'));
      groups.set(key, section);
      result.append(section);
    }
    groups.get(key).append(resultButton(site.Nom, site.Code_GIMA || 'Code GIMA absent', () => showSite(site)));
  }
  for (const feature of parcels) {
    const {properties} = feature;
    const reference = properties.identifiant;
    const linked = state.data.sites.filter(site => siteParcels(site.id).some(parcel => parcel.Reference === reference));
    const group = element('section', '', 'result-group');
    group.append(element('h3', 'Parcelle ' + reference));
    group.append(resultButton('Voir le contour', 'Commune ' + properties.insee, () => showParcel(feature)));
    for (const site of linked) group.append(resultButton(site.Nom, site.Adresse || site.Commune, () => showSite(site, feature)));
    result.append(group);
  }
  for (const hit of hits) result.append(resultButton(hit.label, 'Localiser sur la carte', () => showAddress(hit)));
  if (!result.children.length) result.append(element('p', 'Aucun résultat trouvé. Essayez la rue et la commune.'));
  reveal('results');
}

function parcelCommune(value) {
  const key = normalize(value).replace(/\b(arrondissement|arr|eme|e)\b/g, '').replace(/(?<=\d)e\b/g, '').trim();
  const lyon = key.match(/^lyon\s+([1-9])$/);
  if (lyon) return '6938' + lyon[1];
  if (/^\d{5}$/.test(key)) return key;
  const match = cityCodes.get(key);
  return match?.length === 1 ? match[0] : '';
}

const cityCodes = new Map();
async function loadCities() {
  const response = await fetch('./metropole/communes.json', {credentials: 'omit'});
  const rows = await response.json();
  for (const [label, code] of rows) {
    const key = normalize(label).replace(/-/g, ' ');
    if (!cityCodes.has(key)) cityCodes.set(key, []);
    cityCodes.get(key).push(code);
  }
}

async function search(event) {
  event.preventDefault();
  if (!mayNavigate()) return;
  searchRequest?.abort();
  const controller = new AbortController();
  searchRequest = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(14000)]);
  const detailed = event.submitter?.value === 'cadastre';
  const query = $('query').value.trim();
  const compact = query.replace(/\s+/g, '').toUpperCase();
  const exact = /^\d{8}[A-Z0-9]{2}\d{4}$/.test(compact);
  if (!detailed && !query) {
    $('results').hidden = true;
    say('Saisissez un nom, une adresse ou une référence cadastrale.');
    return;
  }
  const sites = detailed ? [] : searchSites(query);
  say();
  if (sites.length && !exact) { showSearchResults(sites); return; }
  say('Recherche en cours…');
  try {
    let hits = [];
    let parcels = [];
    if (exact) parcels = await findParcels(compact, null, signal);
    else if (detailed) {
      const inputs = new FormData($('search'));
      const commune = parcelCommune(inputs.get('commune').replace(/-/g, ' '));
      const section = inputs.get('section').trim().toUpperCase();
      const number = inputs.get('numero').trim();
      if (!commune || !section || !number) {
        say('Indiquez le code INSEE ou la commune, la section et le numéro.', true);
        return;
      }
      parcels = await findParcels(null, {commune, section, number, prefix: inputs.get('prefixe').trim()}, signal);
    } else hits = await findAddresses(query, state.bundle, signal);
    if (controller.signal.aborted) return;
    say();
    showSearchResults(sites, hits, parcels);
    state.shownFeatures = parcels;
    if (parcels.length) enableCadastre();
    renderMap();
    if (parcels.length === 1) map.center([], parcels[0]);
  } catch {
    if (!controller.signal.aborted) say('La recherche en ligne est indisponible. Réessayez ou recherchez un site de l’inventaire.', true);
  }
}

function kv(list, label, value, fallback = '—') {
  const node = element('div', '', 'datum');
  node.append(element('dt', label), element('dd', value === null || value === undefined || value === '' ? fallback : String(value)));
  list.append(node);
}

function renderSite(panel, site, plants) {
  if (!site) {
    if (state.publicAddress) {
      panel.append(element('h2', state.publicAddress.label));
      panel.append(element('p', 'Repère d’adresse', 'muted'));
      panel.append(button('Voir les parcelles autour', () => {
        enableCadastre();
        scheduleParcels();
        renderMap();
      }));
      return;
    }
    panel.append(element('h2', state.parcel ? 'Parcelle ' + state.parcel : 'Sites de l’inventaire'));
    if (!state.parcel) {
      if (!state.data.sites.length) panel.append(element('p', 'Recherchez une adresse pour la localiser.'));
      else {
        const sorted = [...state.data.sites].sort((a, b) => a.Nom.localeCompare(b.Nom, 'fr'));
        const shown = sorted.filter(candidate => !state.matches || state.matches.has(candidate.id));
        const registered = shown.filter(candidate => !candidate.unresolved);
        const unresolved = shown.filter(candidate => candidate.unresolved);
        const totalPlants = state.matches ? [...state.matches.values()].reduce((sum, ids) => sum + ids.length, 0) : state.data.plants.length;
        panel.append(element('p', countLabel(registered.length, 'site', 'sites') + ' · ' + countLabel(totalPlants, 'végétal', 'végétaux') +
          (state.matches ? ' correspondant aux filtres' : ''), 'muted'));
        if (state.matches) panel.append(button('Voir tous les sites', clearFilters));
        if (!shown.length) panel.append(element('p', 'Aucun site ne correspond aux filtres.'));
        const list = element('div', '', 'site-list');
        list.tabIndex = 0;
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', 'Liste des sites');
        for (const candidate of registered) {
          const count = state.matches?.get(candidate.id)?.length;
          const subtitle = [candidate.Adresse || candidate.Commune,
            count == null ? '' : countLabel(count, 'végétal', 'végétaux')].filter(Boolean).join(' · ');
          list.append(resultButton(candidate.Nom, subtitle, () => showSite(candidate)));
        }
        if (registered.length) panel.append(list);
        if (unresolved.length) {
          panel.append(element('h3', 'Végétaux hors référentiel', 'unlinked'));
          for (const candidate of unresolved) {
            panel.append(resultButton(candidate.Nom, candidate.Adresse, () => showSite(candidate)));
          }
        }
      }
      return;
    }
    const linked = state.data.sites.filter(candidate => siteParcels(candidate.id).some(parcel => parcel.Reference === state.parcel));
    if (!linked.length) panel.append(element('p', 'Aucun site rattaché à cette référence.'));
    for (const candidate of linked) {
      panel.append(resultButton(candidate.Nom, candidate.Adresse, () => showSite(candidate, state.currentFeature)));
    }
    return;
  }
  panel.append(button('Retour aux sites', showInventoryList, 'view-back'), element('h2', site.Nom));
  panel.append(element('p', [site.Adresse, site.Commune, site.Code_GIMA].filter(Boolean).join(' · '), 'muted'));
  const linked = siteParcels(site.id);
  const parcelButtons = element('div', '', 'actions');
  if (linked.length) {
    for (const parcel of linked) parcelButtons.append(button(parcel.Reference, async () => {
      try {
        const [feature] = await findParcels(parcel.Reference, null, AbortSignal.timeout(12000));
        if (feature) await showSite(site, feature);
        else say('Ce contour cadastral est introuvable.', true);
      } catch {
        say('Le contour cadastral est momentanément indisponible.', true);
      }
    }, state.parcel === parcel.Reference ? 'selection' : ''));
    panel.append(parcelButtons);
  } else panel.append(element('p', 'Aucun contour cadastral associé à ce site.', 'muted'));
  if (state.parcel && !linked.some(parcel => parcel.Reference === state.parcel)) {
    panel.append(element('p', 'Parcelle consultée · ' + state.parcel, 'muted'));
  }
  const actionBar = element('div', '', 'actions');
  if (site.Adresse && !plants.some(plant => parseXY(plant.Localisation_XY_)) && !parseXY(site.Localisation_XY_)) {
    actionBar.append(button('Localiser l’adresse', async () => {
      say('Recherche de l’adresse…');
      try {
        const hits = await findAddresses(site.Adresse, state.bundle, AbortSignal.timeout(12000));
        if (state.site !== site.id) return;
        if (!hits.length) { say('Aucun repère trouvé pour cette adresse. Ajoutez la commune au champ de recherche.'); return; }
        say('Choisissez le repère d’adresse à afficher.');
        $('results').replaceChildren(...hits.map(hit => resultButton(hit.label, 'Afficher ce repère', () => {
          state.publicAddress = hit;
          $('results').hidden = true;
          say();
          render();
          focusSite();
        })));
        $('results').hidden = false;
      } catch { say('La recherche d’adresses est momentanément indisponible.', true); }
    }));
  }
  if (state.connected && (!state.snapshot || (state.canManageInventory && !site.unresolved))) {
    const add = button('Ajouter un végétal', () => startPlant(), 'primary');
    add.disabled = !state.snapshot && !parseXY(site.Localisation_XY_) && !state.publicAddress && !linked.length &&
      !plants.some(plant => parseXY(plant.Localisation_XY_));
    actionBar.append(add);
    if (!state.snapshot) actionBar.append(button('Ajouter un passage', startVisit));
  }
  if (state.connected) actionBar.append(button('Actualiser', refresh));
  panel.append(actionBar);
  const visible = visiblePlants(site.id, plants);
  panel.append(element('h3', 'Végétaux (' + visible.length + ')'));
  if (visible.length !== plants.length) panel.append(button('Voir tous les végétaux du site', () => {
    state.showAllPlants = true;
    render();
  }));
  for (const plant of visible) {
    panel.append(resultButton(plantLabel(plant), parseXY(plant.Localisation_XY_) ? 'Voir la fiche' : 'Position à compléter', () => showPlant(plant.id)));
  }
  const archived = siteArchived(site.id);
  if (archived.length) {
    const history = element('details');
    history.append(element('summary', 'Végétaux abattus (' + archived.length + ')'));
    for (const plant of [...archived].sort((a, b) => b.Date_abattage - a.Date_abattage)) {
      history.append(resultButton(plantLabel(plant), 'Abattu le ' + frenchDate(plant.Date_abattage), () => showPlant(plant.id)));
    }
    panel.append(history);
  }
  if (state.snapshot) return;
  panel.append(element('h3', 'Passages'));
  const visits = state.data.visits.filter(visit => visit.Site === site.id).sort((a, b) => b.Date - a.Date || b.id - a.id);
  if (!visits.length) panel.append(element('p', 'Aucun passage enregistré.', 'muted'));
  for (const visit of visits) {
    const entry = element('div', '', 'history');
    const time = element('time', dateInput(visit.Date));
    time.dateTime = dateInput(visit.Date);
    entry.append(time, element('div', visit.Observation));
    panel.append(entry);
  }
}

function plantLabel(plant) {
  return [plant.Type || 'Type à renseigner', plant.Genre_espece, plant.Repere || 'n° ' + (plant.Numero || plant.id)]
    .filter(Boolean).join(' · ');
}

function renderPlant(panel, plant) {
  panel.append(button('Retour au site', backToSite), element('h2', plantLabel(plant)));
  if (state.snapshot) renderPosition(panel, plant);
  const list = element('dl');
  if (plant.Date_abattage != null) kv(list, 'Abattu le', frenchDate(plant.Date_abattage));
  for (const field of PLANT_FIELDS) {
    if (state.snapshot && field === 'Localisation_XY_') continue;
    const [label, kind] = fieldInfo[field];
    kv(list, label, kind === 'date' ? dateInput(plant[field]) : plant[field]);
  }
  if (plant.Unite) kv(list, 'Unité', plant.Unite);
  if (state.snapshot && state.photosReady) renderPhotos(panel, plant);
  else if (Array.isArray(plant.Photo) && plant.Photo[0] === 'L') kv(list, 'Photos', plant.Photo.length - 1);
  panel.append(list);
  if (state.connected && !state.snapshot) panel.append(button('Modifier le végétal', () => startPlant(plant), 'primary'));
  if (state.canManageInventory && (normalize(plant.Type) === 'arbre' || plant.Date_abattage != null)) {
    const actions = element('div', '', 'actions');
    actions.append(button(plant.Date_abattage == null ? 'Déclarer l’abattage' : 'Annuler la déclaration d’abattage', () => {
      state.draft = startingDraft({Date_abattage: timestamp(today())}, plant);
      state.mode = 'felling-form';
      say();
      render();
    }));
    panel.append(actions);
  }
}

function renderPhotos(panel, plant) {
  const ids = attachmentIds(plant.Photo);
  const album = element('details', '', 'position-card photo-album');
  const content = element('div');
  album.append(element('summary', 'Photos (' + ids.length + ')'), content);
  panel.append(album);
  album.open = state.photoAlbum === plant.id;
  let loaded = false;
  async function load() {
    if (loaded) return;
    loaded = true;
    let info;
    try { info = await photoRepo.token(); } catch { /* The edit controls can still report their own status. */ }
    if (!album.isConnected) return;
    const href = info && nativePhotoLink(info, queryParams.get('photoAncre') || '4', plant.id);
    if (info) {
      const list = element('div', '', 'photo-list');
      for (const [index, id] of ids.entries()) {
        const card = element('div', '', 'photo-item');
        const image = document.createElement('img');
        image.loading = 'lazy';
        image.alt = 'Photo ' + (index + 1);
        image.referrerPolicy = 'no-referrer';
        const link = element('a');
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.href = image.src = photoDownload(info, id, plant.id);
        link.append(image);
        image.addEventListener('error', () => {
          if (href) link.href = href;
          link.replaceChildren(element('span', 'Ouvrir la photo ' + (index + 1) + ' dans Grist'));
        });
        card.append(link);
        if (state.canManageInventory) {
          const confirm = element('div', '', 'actions');
          const remove = button('Retirer la photo ' + (index + 1), () => {
            remove.hidden = true;
            confirm.hidden = false;
          });
          remove.disabled = state.photoBusy;
          confirm.hidden = true;
          confirm.append(button('Confirmer le retrait', () => void changePhotos(plant, () => photoRepo.remove(plant.id, id))),
            button('Annuler', () => { confirm.hidden = true; remove.hidden = false; }));
          card.append(remove, confirm);
        }
        list.append(card);
      }
      content.append(list);
    } else if (ids.length) content.append(element('p', 'Les photos n’ont pas pu être ouvertes dans le widget.'));

    if (state.canManageInventory) {
      const actions = element('div', '', 'actions');
      const nativeOnly = queryParams.get('photoNatif') === '1';
      if (!nativeOnly) {
        const file = document.createElement('input');
        file.type = 'file';
        file.accept = 'image/*';
        file.hidden = true;
        const upload = button('Ajouter une photo', () => file.click(), 'primary');
        upload.disabled = state.photoBusy;
        file.addEventListener('change', () => {
          const selected = file.files[0];
          if (selected) void changePhotos(plant, async () => photoRepo.add(plant.id, [await photoRepo.upload(selected)]));
        });
        actions.append(upload, file);
      }
      if (href) {
        const native = element('a', nativeOnly ? 'Ajouter une photo dans Grist ↗' : 'Gérer les photos dans Grist ↗');
        native.href = href;
        native.target = '_blank';
        native.rel = 'noopener noreferrer';
        actions.append(native);
      }
      actions.append(button('Actualiser les photos', () => void changePhotos(plant, () => photoRepo.album(plant.id))));
      content.append(actions);
    }
  }
  album.addEventListener('toggle', () => {
    state.photoAlbum = album.open ? plant.id : state.photoAlbum === plant.id ? null : state.photoAlbum;
    if (album.open) void load();
  });
  if (album.open) void load();
}

async function changePhotos(plant, operation) {
  if (!state.canManageInventory || state.photoBusy || state.draft || state.positionDraft) return;
  state.photoBusy = true;
  say('Mise à jour des photos dans Grist…');
  render();
  try {
    plant.Photo = await operation();
    updateInventoryFilters();
    say('Photos mises à jour dans Grist.');
  } catch {
    say('Modification non confirmée. Ouvrez la cellule de photos dans Grist ou actualisez l’album avant de réessayer.', true);
  } finally {
    state.photoBusy = false;
    render();
  }
}

function renderPosition(panel, plant) {
  const card = element('section', '', 'position-card');
  const coords = element('dl');
  const draft = state.positionDraft;
  card.append(element('h3', 'Position sur la carte'), coords);
  kv(coords, 'Coordonnées d’origine', plant.Position?.XY_origine ?? plant.SourceXY, 'Non renseignées');
  if (plant.Position) kv(coords, 'Position corrigée', plant.Position.XY_corrigee);
  panel.append(card);
  if (!draft) {
    if (state.canCorrect && plant.Date_abattage == null) card.append(button(parseXY(plant.Localisation_XY_) ? 'Déplacer ce point' : 'Placer ce point', () => {
      state.positionDraft = {base: plant.Position ?? null, candidate: '', revision: crypto.randomUUID()};
      armPosition();
    }, 'primary'));
    return;
  }

  if (draft.candidate) kv(coords, 'Nouvelle position proposée', draft.candidate);
  const originalPoint = parseXY(plant.Position?.XY_origine ?? plant.SourceXY);
  const instruction = state.armed ? 'Touchez le nouvel emplacement sur la carte Grand Lyon.' :
    'Vérifiez le nouveau repère jaune.' + (originalPoint ? ' Le contour bleu indique la position d’origine.' : '');
  card.append(element('p', instruction, 'muted'));
  const actions = element('div', '', 'actions');
  if (draft.candidate) {
    const save = button(draft.pending ? 'Vérification dans Grist…' : draft.attempted ? 'Vérifier et réessayer' :
      'Enregistrer la position', () => void savePosition(plant), 'primary');
    save.disabled = Boolean(draft.pending) || !state.canCorrect;
    actions.append(save);
    if (!draft.attempted) actions.append(button('Repositionner', armPosition));
  }
  const cancel = button('Annuler', () => {
    state.positionDraft = null;
    state.armed = false;
    say();
    if (draft.attempted) void refresh();
    else render();
  });
  cancel.disabled = Boolean(draft.pending);
  actions.append(cancel);
  card.append(actions);
}

function armPosition() {
  closeComparison();
  state.positionDraft.candidate = '';
  state.armed = true;
  say();
  render();
  reveal('map');
}

async function savePosition(plant) {
  const draft = state.positionDraft;
  if (!state.canCorrect || !draft?.candidate || draft.pending) return;
  draft.pending = true;
  draft.attempted = true;
  render();
  try {
    const result = await positionRepo.save(plant, draft.base, draft.candidate, draft.revision);
    const correction = result.saved ?? result.conflict;
    const original = {...plant, Position: undefined, Localisation_XY_: plant.ImportedPosition};
    state.data.plants = state.data.plants.map(row => row.id === plant.id ? applyPosition(original, correction) : row);
    state.positionDraft = null;
    const point = parseXY(correction?.XY_corrigee);
    if (point) map.center([point]);
    say(result.saved ? 'Position enregistrée dans la copie. Coordonnées d’origine conservées.' :
      'La position a changé dans une autre session. Vérifiez la position affichée avant de recommencer.', !result.saved);
  } catch {
    say('Enregistrement non confirmé. Vérifiez la même tentative pour éviter un doublon.', true);
  } finally {
    draft.pending = false;
    render();
  }
}

const fieldInfo = {
  Type: ['Type', 'select', TYPES], Genre_espece: ['Genre espèce'], Cultivar: ['Cultivar'], Port: ['Port'],
  Plantation: ['Date de plantation', 'date'], Localisation_XY_: ['Localisation XY (latitude,longitude)'],
  Hauteur: ['Hauteur (m)', 'number'], Circonference: ['Circonférence du tronc (cm)', 'number'],
  Densite: ['Densité', 'number'], Nombre: ['Nombre', 'number'], Deperissement: ['Dépérissement (%)', 'number'],
  Risque: ['Risque', 'select', RISK], Etat: ['États sanitaires'], Intervention: ['Interventions nécessaires'],
  Visite: ['Date de visite du végétal', 'date'], Date_intervention: ['Date d’intervention', 'date'],
  Commentaires: ['Commentaires', 'textarea'], Date: ['Date du passage', 'date'], Observation: ['Observation du site', 'textarea'],
  Date_abattage: ['Date de l’abattage', 'date'],
};

function startingDraft(fields, base = null) {
  return {fields, base, key: crypto.randomUUID(), pending: false, confirmed: false};
}

function startPlant(plant = null) {
  closeComparison();
  const fields = plant ? Object.fromEntries(PLANT_FIELDS.map(field => [field, plant[field]])) : {Type: 'Arbre'};
  state.draft = startingDraft(fields, plant);
  state.armed = !plant;
  state.mode = plant ? 'plant-form' : 'placement';
  if (state.armed) say('Touchez la carte pour placer le végétal.');
  render();
  if (state.armed) reveal('map');
}

function today() {
  const local = new Date();
  local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
  return local.toISOString().slice(0, 10);
}

function frenchDate(value) {
  return new Date(value * 1000).toLocaleDateString('fr-FR', {timeZone: 'UTC'});
}

function startVisit() {
  state.draft = startingDraft({Date: timestamp(today()), Observation: ''});
  state.mode = 'visit-form';
  render();
}

function inputFor(field, draft) {
  const [label, kind, defaults] = fieldInfo[field];
  const catalog = state.data.catalog;
  const entries = field === 'Type' && catalog?.types.length ? catalog.types : defaults;
  const wrap = element('label', label);
  const node = document.createElement(kind === 'select' || kind === 'textarea' ? kind : 'input');
  node.name = field;
  node.disabled = Boolean(draft.pending || draft.attempted);
  if (kind === 'select') {
    const value = draft.fields[field];
    for (const choice of ['', ...entries, ...(value && !entries.includes(value) ? [value] : [])]) {
      const option = element('option', choice || 'Choisir');
      option.value = choice;
      node.append(option);
    }
  } else if (node.tagName === 'INPUT') {
    node.type = kind || 'text';
    if (kind === 'number') {
      node.min = '0';
      node.step = field === 'Nombre' ? '1' : 'any';
      if (field === 'Deperissement') node.max = '100';
    }
  }
  node.value = kind === 'date' ? dateInput(draft.fields[field]) : draft.fields[field] ?? '';
  node.required = ['Type', 'Date', 'Date_abattage', 'Observation'].includes(field);
  if (field === 'Date_abattage') node.max = today();
  node.addEventListener('input', () => {
    draft.fields[field] = kind === 'date' ? timestamp(node.value) :
      kind === 'number' ? (node.value === '' ? null : node.valueAsNumber) : node.value;
    if (field === 'Localisation_XY_') draft.confirmed = false;
  });
  if (field === 'Type') node.addEventListener('change', render);
  wrap.append(node);
  return wrap;
}

function outsideParcel(draft) {
  const point = parseXY(draft.fields.Localisation_XY_);
  const parcel = findParcel(state.parcel);
  return Boolean(point && parcel && !contains(parcel, point));
}

function plantForm(panel, draft) {
  panel.append(element('h2', draft.base ? 'Modifier le végétal' : 'Nouveau végétal'));
  if (state.snapshot) panel.append(element('p', state.data.sites.find(site => site.id === state.site)?.Nom, 'muted'));
  const form = element('form');
  const fieldset = (title, names) => {
    const group = element('section');
    group.append(element('h3', title));
    const fields = element('div', '', 'fields');
    for (const field of names) fields.append(inputFor(field, draft));
    group.append(fields);
    form.append(group);
  };
  fieldset('Identification et position', ['Type', 'Localisation_XY_']);
  const reposition = button('Repositionner sur la carte', () => {
    closeComparison();
    state.armed = true;
    state.mode = 'placement';
    say('Touchez la carte pour corriger la position.');
    render();
    reveal('map');
  });
  reposition.disabled = Boolean(draft.pending || draft.attempted);
  form.append(reposition);
  fieldset('Description', ['Genre_espece', 'Cultivar', 'Port', 'Plantation', 'Densite']);
  const catalog = state.data.catalog;
  if (catalog) {
    const genus = form.elements.namedItem('Genre_espece');
    const cultivar = form.elements.namedItem('Cultivar');
    const suggestions = (input, entries) => {
      const list = element('datalist');
      list.id = 'suggestions-' + input.name;
      input.setAttribute('list', list.id);
      list.replaceChildren(...entries.map(value => Object.assign(element('option'), {value})));
      return list;
    };
    const cultivarChoices = () => [...new Set(catalog.cultivars.filter(row => normalize(row.Genre) === normalize(genus.value))
      .map(row => row.Cultivar).filter(Boolean))];
    const list = suggestions(cultivar, cultivarChoices());
    form.append(suggestions(genus, catalog.genera), list);
    genus.addEventListener('input', () => list.replaceChildren(...cultivarChoices().map(value =>
      Object.assign(element('option'), {value}))));
  }
  const measured = {Arbre: ['Hauteur', 'Circonference', 'Risque'], Massif: ['Nombre', 'Deperissement']}[draft.fields.Type];
  if (measured) fieldset('Mesures et risque', measured);
  fieldset('Suivi du végétal', ['Visite', 'Etat', 'Intervention', 'Date_intervention', 'Commentaires']);
  if (outsideParcel(draft)) {
    const warning = element('label', '', 'checkbox warning');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.required = true;
    box.checked = draft.confirmed;
    box.disabled = Boolean(draft.pending || draft.attempted);
    box.addEventListener('change', () => { draft.confirmed = box.checked; });
    warning.append(box, 'Je confirme cette position hors de la parcelle affichée.');
    form.append(warning);
  }
  formActions(form, draft, saveDraft);
  panel.append(form);
}

function formActions(form, draft, save, label = 'Enregistrer', onCancel = backToSite) {
  const actions = element('div', '', 'actions');
  const submit = element('button', draft.pending ? 'Vérification dans Grist…' : draft.attempted ? 'Vérifier et réessayer' : label, 'primary');
  submit.type = 'submit';
  submit.disabled = draft.pending;
  const cancel = button('Annuler', onCancel);
  cancel.disabled = draft.pending;
  actions.append(submit, cancel);
  form.append(actions);
  form.addEventListener('submit', event => { event.preventDefault(); void save(); });
}

async function saveDraft() {
  const {draft, site, mode} = state;
  if (!state.connected || !draft || draft.pending || !site) return;
  const visit = mode === 'visit-form';
  if (visit && (!draft.fields.Date || !draft.fields.Observation.trim())) {
    say('Indiquez la date et l’observation du passage.', true);
    return;
  }
  if (!visit) {
    const coordinates = draft.fields.Localisation_XY_;
    const point = parseXY(coordinates);
    const changedPosition = draft.base && coordinates !== draft.base.Localisation_XY_;
    if ((!draft.base || (changedPosition && coordinates)) && !point) {
      say('Choisissez une position ou saisissez deux coordonnées valides.', true);
      return;
    }
    if (outsideParcel(draft) && !draft.confirmed) {
      say('Confirmez la position hors parcelle ou repositionnez le végétal.', true);
      render();
      return;
    }
    if (!draft.fields.Type) return;
  }
  if (draft.base) {
    const changed = Object.fromEntries(Object.entries(draft.fields).filter(([field, value]) => value !== draft.base[field]));
    if (!Object.keys(changed).length) {
      state.draft = null;
      state.mode = 'plant';
      render();
      return;
    }
    await commit(draft, 'plants', () => state.repo.updatePlant(draft.base, changed, draft.key));
  } else {
    const key = visit ? 'visits' : 'plants';
    if (state.snapshot) {
      if (!state.canManageInventory || visit) return;
      draft.attempted = true;
      await commit(draft, 'plants', async () => ({saved: snapshotPlant(await inventoryRepo.add(site, draft.fields, draft.key), site)}));
      return;
    }
    await commit(draft, key, async () => ({saved: await state.repo.add(key, {Site: site, ...draft.fields}, draft.key)}));
  }
}

async function commit(draft, key, write) {
  draft.pending = true;
  say('Enregistrement en cours…');
  render();
  try {
    const result = await write();
    if (!result.saved) {
      const changes = result.conflict && draft.base && PLANT_FIELDS.filter(field => result.conflict[field] !== draft.base[field]);
      const details = changes?.map(field => fieldInfo[field][0] + ' = ' + (result.conflict[field] ?? '—')).join(' · ');
      say(result.conflict ? 'La fiche a changé depuis son ouverture. Valeurs actuelles : ' + (details || 'fiche mise à jour') : 'Cette fiche n’est plus disponible.', true);
      return;
    }
    const archived = key === 'plants' && result.saved.Date_abattage != null;
    const records = archived ? state.data.archived : state.data[key];
    const index = records.findIndex(row => row.id === result.saved.id);
    if (index >= 0) records[index] = result.saved;
    else records.push(result.saved);
    if (state.snapshot && key === 'plants') {
      state.showAllPlants = true;
      updateInventoryFilters();
    }
    state.draft = null;
    state.plant = key === 'plants' ? result.saved.id : null;
    state.mode = key === 'plants' ? 'plant' : 'site';
    say(key === 'plants' ? 'Végétal enregistré dans Grist.' : 'Passage ajouté à l’historique.');
  } catch {
    say('Enregistrement non confirmé. Gardez cette fiche ouverte et réessayez pour vérifier la même tentative.', true);
  } finally {
    draft.pending = false;
    render();
  }
}

function fellingForm(panel, draft) {
  const plant = draft.base;
  const restore = plant.Date_abattage != null;
  panel.append(element('h2', restore ? 'Annuler la déclaration d’abattage' : 'Déclarer l’abattage'),
    element('p', plantLabel(plant)));
  const form = element('form');
  form.append(element('p', restore ? 'Le végétal réapparaîtra sur la carte et dans la liste active du site.' :
    'Le point sera retiré de la carte. La fiche restera accessible dans « Végétaux abattus ».'));
  if (!restore) form.append(inputFor('Date_abattage', draft));
  formActions(form, draft, saveFelling, restore ? 'Réintégrer le végétal' : 'Confirmer l’abattage', () => {
    state.draft = null;
    state.mode = 'plant';
    say();
    render();
    if (draft.attempted) void refresh();
  });
  panel.append(form);
}

async function saveFelling() {
  const draft = state.draft;
  if (!state.canManageInventory || !draft?.base || draft.pending) return;
  const plant = draft.base;
  const before = plant.Date_abattage ?? null;
  const after = before == null ? draft.fields.Date_abattage : null;
  if (before == null && (!Number.isFinite(after) || after > timestamp(today()))) return;
  draft.attempted = true;
  draft.pending = true;
  render();
  try {
    const result = await inventoryRepo.setFellingDate(plant.id, before, after);
    state.data.plants = state.data.plants.filter(row => row.id !== plant.id);
    state.data.archived = state.data.archived.filter(row => row.id !== plant.id);
    if (!result.missing) {
      const records = result.date == null ? state.data.plants : state.data.archived;
      records.push({...plant, Date_abattage: result.date});
      if (result.date == null) state.showAllPlants = true;
    }
    updateInventoryFilters();
    state.draft = null;
    if (result.missing) { state.plant = null; state.mode = 'site'; }
    else state.mode = 'plant';
    say(result.missing ? 'Cette fiche n’est plus disponible dans Grist.' : result.conflict ?
      'Le statut a changé dans une autre session. La fiche a été actualisée.' :
      after == null ? 'Végétal réintégré sur la carte et dans la liste active.' :
        'Abattage enregistré. La fiche est conservée dans « Végétaux abattus ».', result.missing || result.conflict);
  } catch {
    say('Modification non confirmée. Réessayez pour vérifier son état dans Grist.', true);
  } finally {
    draft.pending = false;
    render();
  }
}

function render() {
  const panel = $('panel');
  const site = state.data.sites.find(row => row.id === state.site);
  const plants = sitePlants();
  const plant = [...plants, ...siteArchived()].find(row => row.id === state.plant);
  const draft = state.draft;
  panel.replaceChildren();
  if (state.mode === 'placement') {
    panel.append(element('h2', 'Placer le végétal'));
    panel.append(element('p', 'Touchez l’orthophoto à l’emplacement du végétal.'));
    panel.append(button('Annuler', backToSite));
  } else if (state.mode === 'plant-form') plantForm(panel, draft);
  else if (state.mode === 'felling-form') fellingForm(panel, draft);
  else if (state.mode === 'visit-form') {
    panel.append(element('h2', 'Ajouter un passage'));
    const form = element('form');
    form.append(inputFor('Date', draft), inputFor('Observation', draft));
    formActions(form, draft, saveDraft);
    panel.append(form);
  } else if (state.mode === 'plant' && plant) renderPlant(panel, plant);
  else renderSite(panel, site, plants);
  renderMap();
}

function renderMap() {
  const site = state.data.sites.find(row => row.id === state.site);
  const selected = state.data.plants.find(plant => plant.id === state.plant);
  const parcels = new Map([...state.features, ...state.shownFeatures, state.currentFeature].filter(Boolean)
    .map(feature => [feature.properties.identifiant, feature]));
  map.render({
    bundle: state.bundle, detail: state.detail, parcels: [...parcels.values()],
    selectedParcel: state.parcel, plants: visiblePlants(state.site, sitePlants()), selectedPlant: state.plant,
    sitePoint: state.publicAddress?.point ?? parseXY(site?.Localisation_XY_),
    originalPosition: (selected?.Position || state.positionDraft) && parseXY(selected?.Position?.XY_origine ?? selected?.SourceXY),
    provisional: state.positionDraft ? parseXY(state.positionDraft.candidate) :
      state.draft && parseXY(state.draft.fields.Localisation_XY_),
    armed: state.armed, cadastre: state.cadastre,
  });
}

async function loadInventory(snapshot = state.snapshot, hasPositions = state.hasPositions) {
  if (!snapshot) return state.repo.load();
  const [{inventory, terrainReady, photosReady}, sites, positions] = await Promise.all([
    inventoryRepo.read(), state.repo.read(IMPORT_TABLES.sites),
    hasPositions ? state.repo.read(POSITIONS) : [],
  ]);
  const data = prepareSnapshot(sites, inventory);
  const byPlant = new Map(positions.map(position => [position.Vegetal, position]));
  data.plants = data.plants.map(plant => applyPosition(plant, byPlant.get(plant.id)));
  data.archived = data.archived.map(plant => applyPosition(plant, byPlant.get(plant.id)));
  data.terrainReady = terrainReady;
  data.photosReady = photosReady;
  return data;
}

function updateInventoryFilters() {
  if (state.filters) state.matches = filterSites(state.data, state.filters);
  buildFilters();
}

async function refresh() {
  try {
    state.data = {...await loadInventory(), catalog: state.data.catalog};
    updateInventoryFilters();
    say('Données relues dans Grist.');
    render();
  } catch {
    say('Impossible d’actualiser les données de Grist.', true);
  }
}

$('home').addEventListener('click', () => {
  if (!mayNavigate()) return;
  clearFilters();
  $('query').value = '';
  focusSite();
});
function clearFilters() {
  if (!mayNavigate()) return;
  $('filters').reset();
}
$('filters').addEventListener('submit', event => {
  event.preventDefault();
  if (mayNavigate()) applyFilters();
});
$('filters').addEventListener('reset', event => {
  if (!mayNavigate()) { event.preventDefault(); return; }
  state.filters = null;
  state.matches = null;
  showInventoryList();
});
$('search').addEventListener('submit', search);
$('cadastre').addEventListener('click', () => {
  closeComparison();
  state.cadastre = !state.cadastre;
  $('cadastre').setAttribute('aria-pressed', String(state.cadastre));
  scheduleParcels();
  renderMap();
});
$('detail').addEventListener('click', () => {
  closeComparison();
  state.detail = !state.detail;
  $('detail').setAttribute('aria-pressed', String(state.detail));
  renderMap();
  mapStatus();
});

const imageryItem = 'c03a526d94704bfb839445e80de95495';
function closeComparison() {
  if ($('comparison').hidden) return;
  $('comparison').hidden = true;
  $('comparison').removeAttribute('src');
  $('map').inert = false;
  $('arcgis-link').hidden = true;
  $('zoom-controls').hidden = false;
  $('compare').textContent = 'Comparer les fonds';
  $('compare').setAttribute('aria-pressed', 'false');
}

$('compare').addEventListener('click', () => {
  if (!$('comparison').hidden) { closeComparison(); return; }
  if (!lastViewport) return;
  const extent = lastViewport.bounds.toBBoxString().split(',').map(value => Number(value).toFixed(5)).join(',');
  const locationParams = new URLSearchParams({webmap: imageryItem, extent});
  const embedParams = new URLSearchParams(locationParams);
  embedParams.set('zoom', 'true');
  embedParams.set('disable_scroll', 'true');
  $('comparison').src = 'https://www.arcgis.com/apps/Embed/index.html?' + embedParams;
  $('arcgis-link').href = 'https://www.arcgis.com/apps/mapviewer/index.html?' + locationParams;
  $('comparison').hidden = false;
  $('map').inert = true;
  $('arcgis-link').hidden = false;
  $('zoom-controls').hidden = true;
  $('compare').textContent = 'Revenir à Grand Lyon';
  $('compare').setAttribute('aria-pressed', 'true');
});
$('center').addEventListener('click', focusSite);
$('zoom-in').addEventListener('click', () => map.zoom(1.35));
$('zoom-out').addEventListener('click', () => map.zoom(1 / 1.35));
$('choose-map').addEventListener('click', () => $('map-file').click());
$('map-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file || downloadRequest) return;
  const choose = $('choose-map');
  choose.disabled = true;
  $('download').disabled = true;
  zoneStatus('Lecture et enregistrement du fichier cartographique…');
  try {
    state.bundle = await importMap(file);
    state.detail = false;
    $('detail').setAttribute('aria-pressed', 'false');
    renderMap();
    mapStatus();
  } catch {
    zoneStatus('Impossible d’importer cette carte. Vérifiez le fichier et le stockage disponible.');
  } finally {
    event.target.value = '';
    choose.disabled = false;
    $('download').disabled = false;
  }
});
$('download').addEventListener('click', async () => {
  if (downloadRequest) { downloadRequest.abort(); return; }
  downloadRequest = new AbortController();
  $('choose-map').disabled = true;
  $('download').textContent = 'Annuler le téléchargement';
  zoneStatus('Préparation du téléchargement…');
  try {
    state.bundle = await downloadMap(downloadRequest.signal, (completed, total) => {
      zoneStatus('Téléchargement · ' + Math.floor(100 * completed / total) + ' % sur ' + Math.round(total / 1e6) + ' Mo');
    });
    state.detail = false;
    $('detail').setAttribute('aria-pressed', 'false');
    renderMap();
    mapStatus();
  } catch (error) {
    mapStatus();
    zoneStatus(downloadRequest.signal.aborted ? 'Téléchargement annulé.' :
      'Carte locale indisponible. Le fond en ligne reste accessible.');
  } finally {
    downloadRequest = null;
    $('choose-map').disabled = false;
  }
});

async function connect(access) {
  const token = ++connection;
  state.connected = false;
  state.canCorrect = false;
  state.canManageInventory = false;
  $('setup').hidden = true;
  $('setup-positions').hidden = true;
  $('setup-inventory').hidden = true;
  $('setup-photos').hidden = true;
  $('photo-migration').hidden = true;
  if (access !== 'full') {
    $('access').textContent = 'Carte et adresses';
    render();
    return;
  }
  try {
    const status = await state.repo.inspect();
    const snapshot = Object.values(IMPORT_TABLES).every(table => status.tables.includes(table));
    const copy = snapshot && isInventoryCopy(status.tables);
    const hasPositions = copy && status.tables.includes(POSITIONS);
    const data = snapshot || status.ready ? await loadInventory(snapshot, hasPositions) : null;
    if (copy && enableInventory && data?.terrainReady) {
      const reference = table => status.tables.includes(table) ? state.repo.read(table).catch(() => []) : [];
      const [types, genera, cultivars] = await Promise.all(['Type', 'Genre_espece', 'Cultivar'].map(reference));
      data.catalog = {types: listChoices(types, 'Type_vegetaux'), genera: listChoices(genera, 'Genre_espece'), cultivars};
    }
    if (token !== connection) return;
    $('setup').hidden = !status.setup;
    if (data) {
      state.data = data;
      state.connected = true;
      state.snapshot = snapshot;
      state.hasPositions = hasPositions;
      state.canCorrect = enableCorrections && hasPositions;
      state.canManageInventory = enableInventory && copy && data.terrainReady;
      state.photosReady = copy && data.photosReady;
      const stage = migratingPhotos && status.tables.includes(STAGING);
      $('setup-photos').hidden = !state.canManageInventory || (state.photosReady && (!migratingPhotos || stage));
      $('photo-migration').hidden = !state.canManageInventory || !state.photosReady || !stage;
      $('setup-positions').hidden = !enableCorrections || !copy || hasPositions;
      $('setup-inventory').hidden = !enableInventory || !copy || data.terrainReady;
      updateInventoryFilters();
      $('access').textContent = state.canManageInventory ? 'Inventaire · saisie terrain' : state.canCorrect ? 'Inventaire · correction des positions' :
        snapshot ? 'Inventaire · consultation' : 'Inventaire · Grist';
      say();
    } else {
      $('access').textContent = 'Carte et adresses';
      if (!status.setup) say('Les tables de l’inventaire sont introuvables dans ce document.');
    }
  } catch {
    if (token !== connection) return;
    $('access').textContent = 'Grist indisponible';
    say('Vérifiez l’accès du widget aux tables Grist.', true);
  }
  render();
}

let connection = 0;
if (window.parent !== window && grist) {
  state.repo = createRepository(grist, queryParams.get('initialiser') === '1');
  grist.onOptions((_options, interaction) => { void connect(interaction?.accessLevel); });
  grist.ready({requiredAccess: 'full'});
  $('setup').addEventListener('click', async () => {
    $('setup').disabled = true;
    try {
      await state.repo.setup();
      await connect('full');
    } catch (error) {
      say('Initialisation refusée. Vérifiez que le document est vide et que le compte peut le modifier.', true);
      console.error(error);
    } finally {
      $('setup').disabled = false;
    }
  });
  $('setup-positions').addEventListener('click', async () => {
    $('setup-positions').disabled = true;
    try {
      await positionRepo.setup();
      await connect('full');
    } catch (error) {
      say('La table de corrections n’a pas pu être préparée. Vérifiez les droits sur la copie.', true);
      console.error(error);
    } finally {
      $('setup-positions').disabled = false;
    }
  });
  $('setup-inventory').addEventListener('click', async () => {
    $('setup-inventory').disabled = true;
    try {
      await inventoryRepo.setup();
      await connect('full');
    } catch (error) {
      say('La saisie terrain n’a pas pu être activée. Vérifiez les droits sur la copie.', true);
      console.error(error);
    } finally {
      $('setup-inventory').disabled = false;
    }
  });
  $('setup-photos').addEventListener('click', async () => {
    $('setup-photos').disabled = true;
    try {
      await photoRepo.setup(migratingPhotos);
      await connect('full');
    } catch {
      say('La colonne de photos n’a pas pu être préparée dans la copie.', true);
    } finally { $('setup-photos').disabled = false; }
  });
  $('photo-migration').addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.canManageInventory || !migratingPhotos || event.submitter.disabled) return;
    const input = $('migration-plan');
    event.submitter.disabled = true;
    try {
      const result = await photoRepo.migrate(JSON.parse(input.value));
      await refresh();
      input.value = '';
      say(result.links + ' fichiers rattachés à ' + result.plants + ' fiches dans Grist.');
    } catch (error) { say(error.message, true); }
    finally { event.submitter.disabled = false; }
  });
} else $('access').textContent = 'Carte et adresses';
void savedMap().then(bundle => {
  if (bundle && !downloadRequest) { state.bundle = bundle; renderMap(); }
  mapStatus();
}).catch(mapStatus);
void loadCities().catch(() => {});
render();
