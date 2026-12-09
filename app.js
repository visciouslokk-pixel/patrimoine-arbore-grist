import {createRepository, dateInput, demoData, formatXY, normalize, parseXY, timestamp, RISK, TYPES, PLANT_FIELDS, PARCEL} from './model.js?v=2';
import {contains, createMap, fetchZone, readZone, saveZone} from './cartography.js';

const $ = id => document.getElementById(id);
const state = {
  data: demoData(), repo: null, connected: false, zone: null, local: false, site: null,
  parcel: null, plant: null, mode: 'site', draft: null, armed: false, cadastre: true,
};
const grist = window.grist;
const map = createMap($('map'), {
  onPoint(point) {
    if (!state.draft) return;
    state.armed = false;
    state.draft.fields.Localisation_XY_ = formatXY(point);
    state.draft.confirmed = false;
    state.mode = 'plant-form';
    render();
  },
  onPlant: showPlant,
  onParcel(parcel) {
    if (state.draft) return;
    state.parcel = parcel;
    render();
  },
});
let zoneLoad;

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

function zoneStatus(message) {
  $('zone-status').textContent = message;
}

async function openZone() {
  if (state.zone) return state.zone;
  if (!zoneLoad) {
    zoneLoad = (async () => {
      state.zone = await readZone().catch(() => null);
      state.local = Boolean(state.zone);
      if (!state.zone) state.zone = await fetchZone(AbortSignal.timeout(20000));
      zoneStatus(state.local ? 'Zone lue sur cet appareil · orthophoto 2023' : 'Zone en ligne · environ 155 × 155 m · 515 ko');
      render();
      return state.zone;
    })().catch(error => {
      zoneStatus('Zone indisponible. Réessayez depuis la carte lorsque la connexion revient.');
      throw error;
    }).finally(() => { zoneLoad = null; });
  }
  return zoneLoad;
}

function backToSite() {
  if (state.draft?.pending) return;
  state.draft = null;
  state.armed = false;
  state.mode = 'site';
  state.plant = null;
  say();
  render();
}

function mayNavigate() {
  if (!state.draft) return true;
  say('Terminez la saisie ou choisissez Annuler dans la fiche.', true);
  return false;
}

function showSearch() {
  if (!mayNavigate()) return;
  $('welcome').hidden = true;
  $('search').hidden = false;
  $('query').focus();
}

function siteParcels(siteId) {
  const keys = state.data.links.filter(link => link.Site === siteId).map(link => link.Parcelle);
  return state.data.parcels.filter(parcel => keys.includes(parcel.id));
}

function findParcel(reference) {
  return state.zone?.parcels.features.find(item => item.properties.identifiant === reference);
}

function showSite(site, reference) {
  if (!mayNavigate()) return;
  state.site = site?.id ?? null;
  state.parcel = reference ?? (site ? siteParcels(site.id)[0]?.Reference : null);
  state.plant = null;
  state.mode = 'site';
  $('welcome').hidden = true;
  $('search').hidden = false;
  $('workspace').hidden = false;
  $('results').hidden = true;
  say();
  render();
  map.center();
  void openZone().catch(() => {});
}

function showPlant(id) {
  if (!mayNavigate() || !state.data.plants.some(plant => plant.id === id && plant.Site === state.site)) return;
  state.plant = id;
  state.mode = 'plant';
  render();
}

function resultButton(title, subtitle, handler) {
  const row = button('', handler, 'row');
  row.append(element('strong', title), element('small', subtitle));
  return row;
}

function searchSites(query) {
  const normalized = normalize(query);
  const words = normalized.split(/\s+/).filter(Boolean);
  return state.data.sites.filter(site => {
    const text = normalize([site.Nom, site.Adresse, site.Commune, site.Code_GIMA,
      ...siteParcels(site.id).map(parcel => parcel.Reference)].join(' '));
    return words.every(word => text.includes(word));
  });
}

function parcelMatches(properties, query, details) {
  if (details) {
    const commune = normalize(details.get('commune'));
    const prefix = normalize(details.get('prefixe'));
    const section = normalize(details.get('section'));
    const number = normalize(details.get('numero'));
    return (!commune || commune === properties.insee || ['lyon 3e', 'lyon 3', 'lyon'].includes(commune)) &&
      (!prefix || prefix.padStart(3, '0') === properties.prefixe) &&
      (!section || section === properties.section.toLowerCase()) &&
      (!number || number.padStart(4, '0') === properties.numero.padStart(4, '0'));
  }
  const compact = normalize(query).replace(/\s+/g, '');
  if (compact.length === 14) return compact === properties.identifiant.toLowerCase();
  const partial = compact.match(/^([a-z0-9]{2})(\d{1,4})$/);
  return Boolean(partial && partial[1] === properties.section.toLowerCase() &&
    partial[2].padStart(4, '0') === properties.numero.padStart(4, '0'));
}

function showSearchResults(query, details = null) {
  const result = $('results');
  result.replaceChildren();
  result.hidden = false;
  const groups = new Map();
  const sites = details ? [] : searchSites(query);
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
  const parcels = state.zone?.parcels.features.filter(feature => parcelMatches(feature.properties, query, details)) ?? [];
  for (const {properties} of parcels) {
    const reference = properties.identifiant;
    const linked = state.data.sites.filter(site => siteParcels(site.id).some(parcel => parcel.Reference === reference));
    const group = element('section', '', 'result-group');
    group.append(element('h3', 'Parcelle ' + reference));
    group.append(resultButton('Voir le contour', 'Commune ' + properties.insee, () => showSite(null, reference)));
    if (!linked.length) group.append(element('p', 'Aucun site lié dans le pilote.', 'muted'));
    for (const site of linked) group.append(resultButton(site.Nom, site.Adresse || site.Commune, () => showSite(site, reference)));
    result.append(group);
  }
  if (!result.children.length) result.append(element('p', 'Aucun résultat dans les données du pilote.'));
}

function kv(list, label, value, fallback = '—') {
  const node = element('div', '', 'datum');
  node.append(element('dt', label), element('dd', value === null || value === undefined || value === '' ? fallback : String(value)));
  list.append(node);
}

function renderSite(panel, site, plants) {
  if (!site) {
    panel.append(element('h2', state.parcel ? 'Parcelle ' + state.parcel : 'Carte du pilote'));
    if (!state.parcel) {
      panel.append(element('p', 'Sélectionnez un site ou une parcelle.'));
      return;
    }
    const linked = state.data.sites.filter(candidate => siteParcels(candidate.id).some(parcel => parcel.Reference === state.parcel));
    if (!linked.length) panel.append(element('p', 'Aucun site lié dans ce document pilote.'));
    for (const candidate of linked) panel.append(resultButton(candidate.Nom, candidate.Adresse, () => showSite(candidate, state.parcel)));
    return;
  }
  panel.append(element('h2', site.Nom));
  panel.append(element('p', [site.Adresse, site.Commune, site.Code_GIMA].filter(Boolean).join(' · '), 'muted'));
  const linked = siteParcels(site.id);
  const parcelButtons = element('div', '', 'actions');
  if (linked.length) {
    for (const parcel of linked) parcelButtons.append(button(parcel.Reference, () => {
      state.parcel = parcel.Reference;
      render();
    }, state.parcel === parcel.Reference ? 'selection' : ''));
    panel.append(parcelButtons);
  } else panel.append(element('p', 'Aucun contour cadastral associé à ce site.', 'muted'));
  if (state.parcel && !linked.some(parcel => parcel.Reference === state.parcel)) {
    panel.append(element('p', 'Parcelle consultée · ' + state.parcel, 'muted'));
  }
  if (!parseXY(site.Localisation_XY_) && !linked.length) panel.append(element('p', 'Ce site n’a pas de repère cartographique.', 'muted'));
  const actionBar = element('div', '', 'actions');
  if (state.connected) {
    const add = button('Ajouter un végétal', () => startPlant(), 'primary');
    add.disabled = !state.zone || (!parseXY(site.Localisation_XY_) && !linked.length);
    actionBar.append(add, button('Ajouter un passage', startVisit));
  }
  if (state.connected) actionBar.append(button('Actualiser', refresh));
  panel.append(actionBar);
  panel.append(element('h3', 'Végétaux (' + plants.length + ')'));
  for (const plant of plants) {
    panel.append(resultButton(plantLabel(plant), parseXY(plant.Localisation_XY_) ? 'Voir la fiche' : 'Position à compléter', () => showPlant(plant.id)));
  }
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
  return [plant.Type || 'Type à renseigner', plant.Genre_espece, 'n° ' + plant.id].filter(Boolean).join(' · ');
}

function renderPlant(panel, plant) {
  panel.append(button('Retour au site', backToSite), element('h2', plantLabel(plant)));
  const list = element('dl');
  for (const field of PLANT_FIELDS) {
    const [label, kind] = fieldInfo[field];
    kv(list, label, kind === 'date' ? dateInput(plant[field]) : plant[field]);
  }
  const photos = Array.isArray(plant.Photo) && plant.Photo[0] === 'L' ? plant.Photo.length - 1 : 0;
  kv(list, 'Photos dans Grist', photos);
  panel.append(list);
  if (state.connected) panel.append(button('Modifier le végétal', () => startPlant(plant), 'primary'));
  panel.append(element('p', 'Les pièces jointes se gèrent dans la table Grist PA_Vegetaux.', 'muted'));
}

const fieldInfo = {
  Type: ['Type', 'select', TYPES], Genre_espece: ['Genre espèce'], Cultivar: ['Cultivar'], Port: ['Port'],
  Plantation: ['Date de plantation', 'date'], Localisation_XY_: ['Localisation XY (latitude,longitude)'],
  Hauteur: ['Hauteur (m)', 'number'], Circonference: ['Circonférence du tronc (cm)', 'number'],
  Densite: ['Densité', 'number'], Nombre: ['Nombre', 'number'], Deperissement: ['Dépérissement (%)', 'number'],
  Risque: ['Risque', 'select', RISK], Etat: ['États sanitaires'], Intervention: ['Interventions nécessaires'],
  Visite: ['Date de visite du végétal', 'date'], Date_intervention: ['Date d’intervention', 'date'],
  Commentaires: ['Commentaires', 'textarea'], Date: ['Date du passage', 'date'], Observation: ['Observation du site', 'textarea'],
};

function startingDraft(fields, base = null) {
  return {fields, base, key: crypto.randomUUID(), pending: false, confirmed: false};
}

function startPlant(plant = null) {
  const fields = plant ? Object.fromEntries(PLANT_FIELDS.map(field => [field, plant[field]])) : {Type: 'Arbre'};
  state.draft = startingDraft(fields, plant);
  state.armed = !plant;
  state.mode = plant ? 'plant-form' : 'placement';
  if (state.armed) say('Touchez la carte pour placer le végétal.');
  render();
}

function startVisit() {
  const local = new Date();
  local.setMinutes(local.getMinutes() - local.getTimezoneOffset());
  state.draft = startingDraft({Date: timestamp(local.toISOString().slice(0, 10)), Observation: ''});
  state.mode = 'visit-form';
  render();
}

function inputFor(field, draft) {
  const [label, kind, choices] = fieldInfo[field];
  const wrap = element('label', label);
  const node = document.createElement(kind === 'select' || kind === 'textarea' ? kind : 'input');
  node.name = field;
  node.disabled = draft.pending;
  if (kind === 'select') {
    const value = draft.fields[field];
    for (const choice of ['', ...choices, ...(value && !choices.includes(value) ? [value] : [])]) {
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
  node.required = ['Type', 'Date', 'Observation'].includes(field);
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
    state.armed = true;
    state.mode = 'placement';
    say('Touchez la carte pour corriger la position.');
    render();
  });
  reposition.disabled = draft.pending || !state.zone;
  form.append(reposition);
  fieldset('Description', ['Genre_espece', 'Cultivar', 'Port', 'Plantation', 'Densite']);
  const measured = {Arbre: ['Hauteur', 'Circonference', 'Risque'], Massif: ['Nombre', 'Deperissement']}[draft.fields.Type];
  if (measured) fieldset('Mesures et risque', measured);
  fieldset('Suivi du végétal', ['Visite', 'Etat', 'Intervention', 'Date_intervention', 'Commentaires']);
  if (outsideParcel(draft)) {
    const warning = element('label', '', 'checkbox warning');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.required = true;
    box.checked = draft.confirmed;
    box.disabled = draft.pending;
    box.addEventListener('change', () => { draft.confirmed = box.checked; });
    warning.append(box, 'Je confirme cette position hors de la parcelle affichée.');
    form.append(warning);
  }
  formActions(form, draft, saveDraft);
  panel.append(form);
}

function formActions(form, draft, save) {
  const actions = element('div', '', 'actions');
  const submit = element('button', draft.pending ? 'Vérification dans Grist…' : 'Enregistrer', 'primary');
  submit.type = 'submit';
  submit.disabled = draft.pending;
  const cancel = button('Annuler', backToSite);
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
      const changes = result.conflict && PLANT_FIELDS.filter(field => result.conflict[field] !== draft.base[field]);
      const details = changes?.map(field => fieldInfo[field][0] + ' = ' + (result.conflict[field] ?? '—')).join(' · ');
      say(result.conflict ? 'La fiche a changé depuis son ouverture. Valeurs actuelles : ' + (details || 'fiche mise à jour') : 'Cette fiche n’est plus disponible.', true);
      return;
    }
    const records = state.data[key];
    const index = records.findIndex(row => row.id === result.saved.id);
    if (index >= 0) records[index] = result.saved;
    else records.push(result.saved);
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

function render() {
  const panel = $('panel');
  const site = state.data.sites.find(row => row.id === state.site);
  const plants = state.data.plants.filter(plant => plant.Site === state.site);
  const plant = plants.find(row => row.id === state.plant);
  const draft = state.draft;
  panel.replaceChildren();
  if (state.mode === 'placement') {
    panel.append(element('h2', 'Placer le végétal'));
    panel.append(element('p', 'Touchez l’orthophoto à l’emplacement du végétal.'));
    panel.append(button('Annuler', backToSite));
  } else if (state.mode === 'plant-form') plantForm(panel, draft);
  else if (state.mode === 'visit-form') {
    panel.append(element('h2', 'Ajouter un passage'));
    const form = element('form');
    form.append(inputFor('Date', draft), inputFor('Observation', draft));
    formActions(form, draft, saveDraft);
    panel.append(form);
  } else if (state.mode === 'plant' && plant) renderPlant(panel, plant);
  else renderSite(panel, site, plants);
  map.render({
    zone: state.zone, selectedParcel: state.parcel, plants, selectedPlant: state.plant,
    sitePoint: parseXY(site?.Localisation_XY_), provisional: draft && parseXY(draft.fields.Localisation_XY_),
    armed: state.armed, cadastre: state.cadastre,
  });
}

async function refresh() {
  try {
    state.data = await state.repo.load();
    say('Données relues dans Grist.');
    render();
  } catch {
    say('Impossible d’actualiser les données de Grist.', true);
  }
}

$('home').addEventListener('click', () => {
  if (!mayNavigate()) return;
  $('welcome').hidden = false;
  $('search').hidden = true;
  $('workspace').hidden = true;
  $('results').hidden = true;
  say();
});
$('start-search').addEventListener('click', showSearch);
$('start-map').addEventListener('click', () => showSite(state.data.sites[0], PARCEL));
$('search').addEventListener('submit', async event => {
  event.preventDefault();
  if (!mayNavigate()) return;
  const query = $('query').value;
  const details = event.submitter?.value === 'cadastre' ? new FormData($('search')) : null;
  if (details || /\d/.test(query)) await openZone().catch(() => {});
  showSearchResults(query, details);
});
$('cadastre').addEventListener('click', () => {
  state.cadastre = !state.cadastre;
  $('cadastre').setAttribute('aria-pressed', String(state.cadastre));
  render();
});
$('center').addEventListener('click', map.center);
$('zoom-in').addEventListener('click', () => map.zoom(1.35));
$('zoom-out').addEventListener('click', () => map.zoom(1 / 1.35));
$('download').addEventListener('click', async () => {
  const download = $('download');
  download.disabled = true;
  zoneStatus('Préparation et vérification de la zone…');
  try {
    const zone = await openZone();
    await saveZone(zone);
    state.local = true;
    zoneStatus('Zone enregistrée sur cet appareil · orthophoto 2023');
  } catch {
    zoneStatus(state.zone ? 'Stockage indisponible · consultation en ligne disponible.' : 'Téléchargement impossible · réessayez avec une connexion.');
  } finally {
    download.disabled = false;
  }
});

async function connect(access) {
  const token = ++connection;
  state.connected = false;
  $('setup').hidden = true;
  if (access !== 'full') {
    $('access').textContent = 'Démonstration · accès Grist requis';
    render();
    return;
  }
  try {
    const status = await state.repo.inspect();
    const data = status.ready ? await state.repo.load() : null;
    if (token !== connection) return;
    $('setup').hidden = !status.setup;
    if (status.ready) {
      state.data = data;
      state.connected = true;
      $('access').textContent = 'Pilote · connecté à Grist';
      say();
    } else {
      $('access').textContent = 'Pilote à configurer';
      say(status.setup ? 'Ce document est prêt à recevoir les données fictives.' : 'Ouvrez le widget dans le document Grist pilote.');
    }
  } catch {
    if (token !== connection) return;
    $('access').textContent = 'Grist indisponible';
    say('Vérifiez l’accès du widget au document pilote.', true);
  }
  render();
}

let connection = 0;
if (window.parent !== window && grist) {
  state.repo = createRepository(grist, new URL(location.href).searchParams.get('initialiser') === '1');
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
} else $('access').textContent = 'Démonstration · données fictives';
render();
