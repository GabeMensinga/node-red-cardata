'use strict'

/** Afstand in meters (haversine) tussen twee { lat, lon }-punten. */
function distanceM (a, b) {
  const r = 6371000
  const rad = (x) => (x * Math.PI) / 180
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2
  return 2 * r * Math.asin(Math.sqrt(h))
}

module.exports = { distanceM }
