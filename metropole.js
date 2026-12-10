import {normalize, parseXY} from './model.js';

const assets = new URL('./metropole/', import.meta.url);
const cadastre = 'https://data.grandlyon.com/geoserver/ogc/features/v1/collections/metropole-de-lyon:cad_cadastre.cadparcelle/items';
const wfs = 'https://data.grandlyon.com/geoserver/metropole-de-lyon/ows';
const region = [[45.548, 4.675], [45.946, 5.075]];
const storageKey = 'metropole';

async function request(url, signal) {
  const response = await fetch(url, {signal, credentials: 'omit'});
  if (!response.ok) throw new Error('Données cartographiques indisponibles (' + response.status + ').');
  return response;
}

async function storage(mode, operate) {
  const db = await new Promise((resolve, reject) => {
    const opening = indexedDB.open('patrimoine-arbore-metropole', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('cartes');
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
    opening.onblocked = () => reject(new Error('Le stockage est utilisé par une autre session.'));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('cartes', mode);
      const result = operate(tx.objectStore('cartes'));
      tx.oncomplete = () => resolve(result.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Stockage interrompu.'));
    });
  } finally { db.close(); }
}

function isComplete(bundle) {
  return bundle?.manifest?.version && bundle?.tiles?.size === bundle.manifest.tileBytes &&
    bundle?.addresses?.size === bundle.manifest.addressBytes;
}

function completeDetail(detail) {
  return Boolean(detail?.manifest?.version && detail.manifest.parts.length === detail.parts.length &&
    detail.manifest.parts.every(([, size], index) => detail.parts[index]?.size === size));
}

export async function savedMap() {
  const bundle = await storage('readonly', store => store.get(storageKey));
  if (bundle?.detail && !completeDetail(bundle.detail)) delete bundle.detail;
  return isComplete(bundle) ? bundle : null;
}

async function persistMap(bundle, hasDetail) {
  if (!isComplete(bundle) || (hasDetail && !completeDetail(bundle.detail))) {
    throw new Error('Les fichiers cartographiques sont incomplets.');
  }
  await storage('readwrite', store => store.put(bundle, storageKey));
  const confirmed = await savedMap();
  if (!confirmed || (hasDetail && !confirmed.detail)) throw new Error('Impossible de relire la carte enregistrée.');
  return confirmed;
}

export async function importMap(file) {
  const header = await file.slice(0, 12).arrayBuffer();
  const magic = new TextDecoder().decode(header.slice(0, 8));
  if (magic !== 'PAORT017' || header.byteLength !== 12 || file.size > 200e6) {
    throw new Error('Ce fichier ne correspond pas au paquet Grand Lyon.');
  }
  const length = new DataView(header).getUint32(8, true);
  if (length === 0 || length > 2e6 || length + 12 >= file.size) throw new Error('Index cartographique invalide.');
  const {manifest, detail} = JSON.parse(await file.slice(12, length + 12).text());
  if (manifest?.maxZoom !== 16 || detail?.zoom !== 17 || !Array.isArray(detail.parts) ||
      typeof detail.tiles !== 'object' || typeof manifest.tiles !== 'object') {
    throw new Error('Version de paquet inconnue.');
  }
  let offset = length + 12;
  const part = size => {
    if (!Number.isSafeInteger(size) || size <= 0 || offset + size > file.size) {
      throw new Error('Fichier cartographique incomplet.');
    }
    const blob = file.slice(offset, offset + size);
    offset += size;
    return blob;
  };
  const tiles = part(manifest.tileBytes);
  const addresses = part(manifest.addressBytes);
  const parts = detail.parts.map(([, size]) => part(size));
  if (offset !== file.size) throw new Error('La taille du paquet ne correspond pas à son index.');
  return persistMap({manifest, tiles, addresses, detail: {manifest: detail, parts}}, true);
}

export async function downloadMap(signal, onProgress) {
  const [mainResponse, detailResponse] = await Promise.all([
    request(new URL('manifest.json', assets), signal),
    fetch(new URL('detail-17.json', assets), {signal, credentials: 'omit', cache: 'no-cache'}),
  ]);
  if (!detailResponse.ok && detailResponse.status !== 404) throw new Error('Détail HD indisponible.');
  const manifest = await mainResponse.json();
  const detail = detailResponse.ok ? await detailResponse.json() : null;
  const old = await savedMap().catch(() => null);
  const sameBase = old?.manifest.version === manifest.version && old.tiles.size === manifest.tileBytes &&
    old.addresses.size === manifest.addressBytes;
  const sameDetail = detail && old?.detail?.manifest.version === detail.version && completeDetail(old.detail);
  if (sameBase && (!detail || sameDetail)) return old;
  const total = (sameBase ? 0 : manifest.tileBytes + manifest.addressBytes) +
    (!detail || sameDetail ? 0 : detail.parts.reduce((sum, [, size]) => sum + size, 0));
  let received = 0;
  async function load(name) {
    const response = await request(new URL(name, assets), signal);
    const reader = response.body.getReader();
    const chunks = [];
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return new Blob(chunks);
      chunks.push(value);
      received += value.byteLength;
      onProgress(received, total);
    }
  }
  const [tiles, addresses] = sameBase ? [old.tiles, old.addresses] : await Promise.all([
    load('ortho.webp.bin'), load('adresses.json.gz'),
  ]);
  const bundle = {manifest, tiles, addresses};
  if (detail) {
    const parts = sameDetail ? old.detail.parts : [];
    if (!sameDetail) {
      for (const [name] of detail.parts) parts.push(await load(name));
    }
    bundle.detail = {manifest: detail, parts};
  }
  signal.throwIfAborted();
  return persistMap(bundle, Boolean(detail));
}

export function localTile(bundle, {z, x, y}) {
  for (let zoom = z; zoom >= bundle.manifest.minZoom; zoom--) {
    const ratio = 2 ** (z - zoom);
    const key = zoom + '/' + Math.floor(x / ratio) + '/' + Math.floor(y / ratio);
    const high = bundle.detail?.manifest.tiles[key];
    const base = bundle.manifest.tiles[key];
    const size = 256 / ratio;
    const crop = [x % ratio * size, y % ratio * size, size, size];
    if (high) {
      const [part, offset, length] = high;
      return {image: bundle.detail.parts[part].slice(offset, offset + length, 'image/webp'), crop};
    }
    if (base) return {image: bundle.tiles.slice(base[0], base[0] + base[1], 'image/webp'), crop};
  }
  return null;
}

let addressFile;
let addressIndex;

export function searchLocalAddress(entries, query) {
  const parts = normalize(query).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const number = parts[0]?.match(/^\d{1,4}$/) ? parts.shift() : null;
  if (!parts.length) return [];
  const matches = [];
  for (const [street, city, postcode, numbers] of entries) {
    const label = normalize(street + ' ' + city + ' ' + postcode).replace(/[^a-z0-9 ]/g, ' ');
    if (!parts.every(part => label.includes(part))) continue;
    for (const [n, lon, lat] of numbers) {
      if (number && n.split(' ')[0] !== number) continue;
      matches.push({label: [n, street, postcode, city].join(' '), point: [lon, lat]});
      if (!number || matches.length >= 12) break;
    }
    if (matches.length >= 12) break;
  }
  return matches;
}

export async function findAddresses(query, bundle, signal) {
  if (bundle && typeof DecompressionStream === 'function') {
    if (bundle.addresses !== addressFile) {
      addressFile = bundle.addresses;
      addressIndex = new Response(addressFile.stream().pipeThrough(new DecompressionStream('gzip'))).json();
    }
    const index = await addressIndex.catch(() => []);
    const local = searchLocalAddress(index, query);
    if (local.length) return local;
  }
  const url = new URL('https://data.geopf.fr/geocodage/search');
  url.search = new URLSearchParams({q: query, limit: 12, bbox: '4.675,45.548,5.075,45.946'});
  const data = await (await request(url, signal)).json();
  return data.features.filter(feature => feature.geometry?.type === 'Point').map(feature => ({
    label: feature.properties.label || feature.properties.name, point: feature.geometry.coordinates,
  })).filter(hit => hit.label && hit.point[0] >= 4.675 && hit.point[0] <= 5.075 &&
    hit.point[1] >= 45.548 && hit.point[1] <= 45.946);
}

export async function parcelsIn(bounds, signal) {
  const url = new URL(cadastre);
  url.search = new URLSearchParams({bbox: bounds.toBBoxString(), f: 'application/json', limit: 150});
  const data = await (await request(url, signal)).json();
  return data.features;
}

export async function findParcels(reference, details, signal) {
  const filters = [];
  if (reference) {
    if (!/^\d{8}[A-Z0-9]{2}\d{4}$/.test(reference)) return [];
    filters.push("identifiant='" + reference + "'");
  } else {
    const {commune, prefix, section, number} = details;
    if (!/^\d{5}$/.test(commune) || !/^[A-Z0-9]{1,2}$/.test(section) || !/^\d{1,4}$/.test(number) ||
        (prefix && !/^\d{1,3}$/.test(prefix))) return [];
    filters.push("insee='" + commune + "'", "section='" + section.padStart(2, '0') + "'",
      "numero IN ('" + String(Number(number)) + "','" + number.padStart(4, '0') + "')");
    if (prefix) filters.push("prefixe='" + prefix.padStart(3, '0') + "'");
  }
  const url = new URL(wfs);
  url.search = new URLSearchParams({
    service: 'WFS', version: '2.0.0', request: 'GetFeature',
    typeNames: 'metropole-de-lyon:cad_cadastre.cadparcelle', outputFormat: 'application/json',
    srsName: 'EPSG:4326', CQL_FILTER: filters.join(' AND '), count: 25,
  });
  return (await (await request(url, signal)).json()).features;
}

function latLng([lon, lat]) { return [lat, lon]; }

export function createMetropoleMap(container, {onPoint, onPlant, onParcel, onBounds, onStatus}) {
  const L = window.L;
  const map = L.map(container, {
    minZoom: 10, maxZoom: 20, zoomControl: false, maxBounds: L.latLngBounds(region).pad(.24),
    maxBoundsViscosity: .85,
  });
  const oldAttribution = 'Orthophoto Grand Lyon 2023 · Métropole de Lyon et CRAIG · Licence Ouverte 2.0';
  const online = L.tileLayer.wms('https://imagerie.data.grandlyon.com/geoserver/grandlyon/wms', {
    layers: 'grandlyon:ortho_2023', format: 'image/png', transparent: true, attribution: oldAttribution,
    noWrap: true, bounds: region, keepBuffer: 1, zIndex: 220, maxZoom: 20,
  }).addTo(map);
  map.attributionControl.setPrefix(false);
  let offline;
  let selectedBundle;
  let model;
  const parcels = L.geoJSON(null, {
    attribution: 'Cadastre · Métropole de Lyon · Licence Ouverte 2.0',
    style: feature => ({
      color: feature.properties.identifiant === model?.selectedParcel ? '#44ebff' : '#f7d96c',
      weight: feature.properties.identifiant === model?.selectedParcel ? 3 : 1.1,
      fillOpacity: feature.properties.identifiant === model?.selectedParcel ? .2 : .015,
    }),
    onEachFeature(feature, layer) {
      layer.on('click', event => {
        if (model?.armed) onPoint([event.latlng.lng, event.latlng.lat]);
        else onParcel(feature);
      });
    },
  }).addTo(map);
  const markers = L.layerGroup().addTo(map);
  let previousParcels;
  let previousSelection;
  let lastTileError = 0;

  online.on('tileerror', () => {
    if (Date.now() - lastTileError > 5000) {
      lastTileError = Date.now();
      onStatus(offline ? 'Détail en ligne indisponible · la carte locale reste affichée.' :
        'Fond en ligne indisponible. Téléchargez la carte sur une connexion stable.');
    }
  });
  map.on('click', event => { if (model?.armed) onPoint([event.latlng.lng, event.latlng.lat]); });
  map.on('moveend', () => onBounds(map.getBounds(), map.getZoom()));

  function useBundle(bundle, detail) {
    const needsOnline = !bundle || detail;
    if (map.hasLayer(online) !== needsOnline) {
      if (needsOnline) online.addTo(map);
      else online.remove();
    }
    if (bundle !== selectedBundle) {
      offline?.remove();
      offline = null;
      selectedBundle = bundle;
      if (bundle) {
        const {manifest} = bundle;
        const Tiles = L.GridLayer.extend({
          createTile(coords, done) {
            const tile = document.createElement('canvas');
            tile.width = tile.height = 256;
            const source = localTile(bundle, coords);
            if (!source) {
              queueMicrotask(() => done(null, tile));
              return tile;
            }
            const url = URL.createObjectURL(source.image);
            const image = new Image();
            image.onload = () => {
              const context = tile.getContext('2d');
              context.drawImage(image, ...source.crop, 0, 0, 256, 256);
              URL.revokeObjectURL(url);
              done(null, tile);
            };
            image.onerror = event => { URL.revokeObjectURL(url); done(event, tile); };
            image.src = url;
            return tile;
          },
        });
        offline = new Tiles({
          minZoom: manifest.minZoom, maxNativeZoom: bundle.detail?.manifest.zoom ?? manifest.maxZoom, maxZoom: 20,
          noWrap: true, bounds: region, attribution: oldAttribution, keepBuffer: 1, zIndex: 200,
        }).addTo(map);
      }
    }
  }

  function render(state) {
    model = state;
    container.dataset.armed = String(state.armed);
    useBundle(state.bundle, state.detail);
    if (previousParcels !== state.parcels || previousSelection !== state.selectedParcel) {
      parcels.clearLayers();
      parcels.addData(state.parcels);
      previousParcels = state.parcels;
      previousSelection = state.selectedParcel;
    }
    if (map.hasLayer(parcels) !== state.cadastre) {
      if (state.cadastre) parcels.addTo(map);
      else parcels.remove();
    }
    markers.clearLayers();
    const marker = (point, color, size, handler) => {
      if (!point) return;
      const layer = L.circleMarker(latLng(point), {radius: size, color: '#fff', weight: 2,
        fillColor: color, fillOpacity: 1, bubblingMouseEvents: false}).addTo(markers);
      if (handler || state.armed) layer.on('click', event => {
        if (state.armed) onPoint([event.latlng.lng, event.latlng.lat]);
        else handler?.();
      });
    };
    marker(state.sitePoint, '#3596ff', 6);
    for (const plant of state.plants) {
      const selected = plant.id === state.selectedPlant;
      marker(parseXY(plant.Localisation_XY_), selected ? '#ff8b38' : '#216a42', selected ? 9 : 6,
        () => onPlant(plant.id));
    }
    if (state.originalPosition) L.circleMarker(latLng(state.originalPosition), {
      radius: 13, color: '#bdf8ff', weight: 3, dashArray: '4 3', fill: false, interactive: false,
    }).addTo(markers);
    marker(state.provisional, '#ffb525', 8);
  }

  function center(points = [], feature = null) {
    map.invalidateSize();
    if (feature) map.fitBounds(L.geoJSON(feature).getBounds(), {maxZoom: 18, padding: [30, 30]});
    else if (points.length > 1) map.fitBounds(points.map(latLng), {maxZoom: 18, padding: [38, 38]});
    else if (points[0]) map.setView(latLng(points[0]), 18);
    else map.fitBounds(region, {padding: [12, 12]});
  }

  center();
  new ResizeObserver(() => map.invalidateSize()).observe(container);
  return {render, center, zoom: factor => map.setZoom(map.getZoom() + (factor > 1 ? 1 : -1))};
}
