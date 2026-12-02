'use strict';
// Historical room-rate observations are not read or written during containment.
const attr = cityId => String(cityId || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 120);
const clamp = ratio => Math.min(3, Math.max(0.6, ratio));
const load = async () => new Map();
const record = async () => 0;
const ratioFor = (map, cityId) => map?.get(attr(cityId))?.ratio ?? null;
module.exports = { load, record, ratioFor, _internal: { attr, clamp, reset() {} } };
