import {parseXY} from './model.js';

const zoneKey = 'gilbert-dru-1';
const directory = new URL('./zone-v1/', import.meta.url);
const earth = 6378137;
const radians = Math.PI / 180;
const namespace = 'http://www.w3.org/2000/svg';

export function project([lon, lat]) {
  return [earth * lon * radians, earth * Math.asinh(Math.tan(Math.max(-85, Math.min(85, lat)) * radians))];
}

function unproject([x, y]) {
  return [x / earth / radians, Math.atan(Math.sinh(y / earth)) / radians];
}

function ringsContain([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xa, ya] = ring[i];
    const [xb, yb] = ring[j];
    if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) inside = !inside;
  }
  return inside;
}

function polygons(geometry) {
  return geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
}

export function contains(feature, point) {
  return polygons(feature.geometry).some(([outer, ...holes]) =>
    ringsContain(point, outer) && !holes.some(ring => ringsContain(point, ring)),
  );
}

async function openStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('patrimoine-arbore-carte', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('zones');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Stockage bloqué par une autre session.'));
  });
}

async function useStorage(mode, action) {
  const db = await openStorage();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('zones', mode);
      const request = action(tx.objectStore('zones'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Stockage interrompu.'));
    });
  } finally {
    db.close();
  }
}

function valid(zone) {
  return zone?.manifest?.version === 1 && zone.parcels?.features?.length && zone.image instanceof Blob && zone.image.size;
}

export async function readZone() {
  const zone = await useStorage('readonly', store => store.get(zoneKey));
  return valid(zone) ? zone : null;
}

export async function saveZone(zone) {
  if (!valid(zone)) throw new Error('Zone incomplète.');
  await useStorage('readwrite', store => store.put(zone, zoneKey));
  if (!await readZone()) throw new Error('La relecture de la zone a échoué.');
}

export async function fetchZone(signal) {
  const load = async name => {
    const response = await fetch(new URL(name, directory), {signal, credentials: 'omit'});
    if (!response.ok) throw new Error('Fichier cartographique indisponible : ' + name);
    return response;
  };
  const [manifest, parcels, image] = await Promise.all([
    load('zone.json').then(response => response.json()),
    load('parcelles.geojson').then(response => response.json()),
    load('orthophoto.jpg').then(response => response.blob()),
  ]);
  const zone = {manifest, parcels, image};
  if (!valid(zone) || image.type !== 'image/jpeg') throw new Error('Les fichiers de cette zone sont incomplets.');
  return zone;
}

function svgElement(tag, attributes = {}) {
  const element = document.createElementNS(namespace, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

export function createMap(container, {onPoint, onPlant, onParcel}) {
  const svg = svgElement('svg', {'aria-label': 'Orthophoto et parcelles', role: 'group'});
  const raster = svgElement('image', {x: 0, y: 0});
  const overlay = svgElement('g');
  svg.append(raster, overlay);
  container.append(svg);
  let area = [0, 0, 1, 1];
  let view = [0, 0, 1, 1];
  let bbox;
  let imageUrl;
  let drag;
  let current;
  let currentZone;
  let zoomFactor = 1;

  function applyView() {
    svg.setAttribute('viewBox', view.join(' '));
  }

  function mapPoint([lon, lat]) {
    const [x, y] = project([lon, lat]);
    return [x - bbox[0], bbox[3] - y];
  }

  function clientPoint(event) {
    const matrix = svg.getScreenCTM();
    return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  }

  function setZone(zone) {
    if (zone === currentZone) return;
    currentZone = zone;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = URL.createObjectURL(zone.image);
    bbox = zone.manifest.orthophoto.emprise;
    area = [0, 0, bbox[2] - bbox[0], bbox[3] - bbox[1]];
    raster.setAttribute('href', imageUrl);
    raster.setAttribute('width', area[2]);
    raster.setAttribute('height', area[3]);
    center();
  }

  function marker(point, color, label, action, selected) {
    const [cx, cy] = mapPoint(point);
    const element = svgElement('circle', {
      cx, cy, r: selected ? 3.8 : 3.2, fill: color, stroke: '#fff',
      'stroke-width': selected ? 3 : 2, 'vector-effect': 'non-scaling-stroke',
    });
    const title = svgElement('title');
    title.textContent = label;
    element.append(title);
    if (action) {
      element.dataset.plant = action;
      element.setAttribute('role', 'button');
      element.setAttribute('tabindex', '0');
      element.setAttribute('aria-label', label);
      element.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onPlant(action);
        }
      });
    }
    return element;
  }

  function render(state) {
    current = state;
    container.dataset.armed = String(state.armed);
    if (!state.zone) return;
    setZone(state.zone);
    overlay.replaceChildren();
    if (state.cadastre) {
      for (const feature of state.zone.parcels.features) {
        const key = feature.properties.identifiant;
        const selected = key === state.selectedParcel;
        const path = polygons(feature.geometry).flatMap(polygon => polygon.map(ring =>
          'M' + ring.map(point => mapPoint(point).join(',')).join(' L') + 'Z',
        )).join(' ');
        const shape = svgElement('path', {
          d: path, fill: selected ? '#44ebff30' : 'transparent', stroke: selected ? '#43e7ff' : '#f7d96c',
          'stroke-width': selected ? 3 : 1.3, 'fill-rule': 'evenodd', 'vector-effect': 'non-scaling-stroke',
        });
        shape.dataset.parcel = key;
        overlay.append(shape);
      }
    }
    if (state.sitePoint) overlay.append(marker(state.sitePoint, '#3596ff', 'Repère d’adresse', null, false));
    for (const plant of state.plants) {
      const point = parseXY(plant.Localisation_XY_);
      if (point) {
        const selected = plant.id === state.selectedPlant;
        overlay.append(marker(point, selected ? '#ff8b38' : '#216a42', 'Végétal ' + plant.id, plant.id, selected));
      }
    }
    if (state.provisional) overlay.append(marker(state.provisional, '#ffb525', 'Position provisoire', null, true));
  }

  function center() {
    view = [...area];
    zoomFactor = 1;
    applyView();
  }

  function zoom(factor) {
    const next = zoomFactor * factor;
    if (next < .99 || next > 5) return;
    const [x, y, width, height] = view;
    const newWidth = width / factor;
    const newHeight = height / factor;
    view = [x + (width - newWidth) / 2, y + (height - newHeight) / 2, newWidth, newHeight];
    zoomFactor = next;
    applyView();
  }

  svg.addEventListener('pointerdown', event => {
    if (!bbox || drag || event.button > 0) return;
    const point = clientPoint(event);
    if (!point) return;
    drag = {
      pointer: event.pointerId, x: event.clientX, y: event.clientY, point,
      matrix: svg.getScreenCTM().inverse(), view: [...view], target: event.target, moved: false,
    };
  });

  svg.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId || current?.armed) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
    if (!drag.moved) svg.setPointerCapture(event.pointerId);
    drag.moved = true;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(drag.matrix);
    const [x, y, width, height] = drag.view;
    view = [x + drag.point.x - point.x, y + drag.point.y - point.y, width, height];
    applyView();
  });

  svg.addEventListener('pointercancel', () => { drag = null; });
  svg.addEventListener('pointerleave', () => { if (!drag?.moved) drag = null; });
  svg.addEventListener('pointerup', event => {
    if (drag?.pointer !== event.pointerId) return;
    const {target, moved, x, y} = drag;
    drag = null;
    if (moved || Math.hypot(event.clientX - x, event.clientY - y) >= 6) return;
    if (current?.armed) {
      const point = clientPoint(event);
      if (point && point.x >= 0 && point.x <= area[2] && point.y >= 0 && point.y <= area[3]) {
        onPoint(unproject([point.x + bbox[0], bbox[3] - point.y]));
      }
    } else if (target.dataset.plant) onPlant(Number(target.dataset.plant));
    else if (target.dataset.parcel) onParcel(target.dataset.parcel);
  });

  return {render, center, zoom};
}
