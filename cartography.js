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
