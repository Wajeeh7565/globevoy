'use strict';

const SUPPLIER_CATEGORIES = new Map([
  [2001, 'inventory-unavailable'],
  [401, 'authentication-failed'], [40302, 'authentication-failed'],
  [4000, 'invalid-request'], [4002, 'invalid-request'], [40020, 'invalid-request'],
  [4011, 'supplier-unavailable'], [4290, 'rate-limited'], [4291, 'supplier-unavailable']
]);
const RATE_CATEGORIES = new Set([...SUPPLIER_CATEGORIES.values(),
  'rate-response-error', 'malformed-response', 'empty-offers']);

function safeSupplierCode(value) {
  return (typeof value === 'number' || typeof value === 'string') && /^[1-9]\d{2,4}$/.test(String(value))
    ? Number(value) : undefined;
}

function classifyRateResponse({ status, payload } = {}) {
  const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
  const error = payload?.error;
  const supplierCode = safeSupplierCode(error?.code);
  let category;
  if (httpStatus === 401 || httpStatus === 403) category = 'authentication-failed';
  else if (SUPPLIER_CATEGORIES.has(supplierCode)) category = SUPPLIER_CATEGORIES.get(supplierCode);
  else if (httpStatus === 400 || httpStatus === 422) category = 'invalid-request';
  else if (httpStatus === 429) category = 'rate-limited';
  else if (httpStatus === 408 || httpStatus >= 500) category = 'supplier-unavailable';
  else if (httpStatus !== 200 || error) category = 'rate-response-error';
  else if (!Array.isArray(payload?.data)) category = 'malformed-response';
  else {
    const hotels = payload.data.filter(hotel => Array.isArray(hotel?.roomTypes));
    const rooms = hotels.flatMap(hotel => hotel.roomTypes);
    const rateLists = rooms.map(room => room?.rates).filter(Array.isArray);
    if (rateLists.some(rates => rates.length)) return null;
    category = hotels.length !== payload.data.length || rateLists.length !== rooms.length
      ? 'malformed-response' : 'empty-offers';
  }
  return category ? { category, httpStatus, supplierCode } : null;
}

function safeRateOutcome(outcome) {
  if (!RATE_CATEGORIES.has(outcome?.category)) return undefined;
  const { category, httpStatus } = outcome;
  return { category, httpStatus: Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : undefined,
    supplierCode: safeSupplierCode(outcome.supplierCode) };
}

module.exports = { classifyRateResponse, safeRateOutcome };
