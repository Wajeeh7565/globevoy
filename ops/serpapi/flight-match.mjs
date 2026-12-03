// GV-PROVIDER-RESEARCH: match the same itinerary across SerpApi Google Flights and Ignav.
//
// Trial A showed why a plain string key fails: Google writes "BA 92" + "BA 504", while Ignav's
// normalised segments gave "BA92" + "504" (the carrier code was missing on later segments, and
// on every segment of some itineraries: "5822+258"). Matching therefore compares each segment
// on its flight number (digits, leading zeros dropped), and validates the carrier, the segment
// airports and the local departure time whenever both sides provide them. The result says which
// fields were actually checked, so a match on flight numbers alone is never mistaken for a full one.

const DEPARTURE_TOLERANCE_MIN = 10;

// "BA 504", "BA504", "504", "F8 101", "u2 1234" -> { carrier: 'BA' | null, number: '504' }
export function parseFlightNumber(value, fallbackCarrier = null) {
  const text = String(value ?? '').toUpperCase().replace(/\s+/g, '');
  const fallback = fallbackCarrier ? String(fallbackCarrier).toUpperCase() : null;
  // Digits only: no carrier in the number itself.
  if (/^\d{1,5}$/.test(text)) return { carrier: fallback, number: String(Number(text)) };
  // A 2-character IATA code has at least one letter (BA, U2, 9W); a 3-letter ICAO code is letters only.
  const m = /^([A-Z][A-Z0-9]|[0-9][A-Z]|[A-Z]{3})(\d{1,5})[A-Z]?$/.exec(text);
  if (!m) return { carrier: fallback, number: text || null };
  return { carrier: m[1], number: String(Number(m[2])) };
}

const minutes = value => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(value || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 : null;
};

// SerpApi Google Flights option -> normalised segments.
export function googleSegments(option = {}) {
  return (option.flights || []).map(s => ({ ...parseFlightNumber(s.flight_number), from: s.departure_airport?.id || null,
    to: s.arrival_airport?.id || null, depart: s.departure_airport?.time || null }));
}

// Ignav normalised itinerary (backend/services/providers/flights/ignav/ignav.js) -> normalised segments.
export function ignavSegments(itinerary = {}) {
  return (itinerary.segments || []).map(s => ({ ...parseFlightNumber(s.flightNumber, s.carrierCode), from: s.from || null,
    to: s.to || null, depart: s.departLocal || null }));
}

// Compare two segment lists. Returns null when they are not the same itinerary, otherwise the
// fields that were verified on every segment.
export function matchSegments(a = [], b = []) {
  if (!a.length || a.length !== b.length) return null;
  const checked = { number: true, carrier: true, airports: true, departure: true };
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (!x.number || x.number !== y.number) return null;
    if (x.carrier && y.carrier) { if (x.carrier !== y.carrier) return null; } else checked.carrier = false;
    if (x.from && y.from && x.to && y.to) { if (x.from !== y.from || x.to !== y.to) return null; } else checked.airports = false;
    const dx = minutes(x.depart), dy = minutes(y.depart);
    if (dx != null && dy != null) { if (Math.abs(dx - dy) > DEPARTURE_TOLERANCE_MIN) return null; } else checked.departure = false;
  }
  return { ...checked, level: checked.carrier && checked.airports && checked.departure ? 'full' : 'flight-numbers-only' };
}

const label = segments => segments.map(s => `${s.carrier || '??'}${s.number}`).join('+');

// rowsA / rowsB: [{ segments, price }]. Each B row is used at most once.
export function matchItineraries(rowsA = [], rowsB = []) {
  const used = new Set(), matched = [];
  for (const a of rowsA) {
    const j = rowsB.findIndex((b, k) => !used.has(k) && matchSegments(a.segments, b.segments));
    if (j < 0) continue;
    used.add(j);
    const b = rowsB[j];
    matched.push({ flights: label(a.segments), a: a.price, b: b.price, bMinusAPct: Math.round((b.price / a.price - 1) * 1000) / 10,
      verified: matchSegments(a.segments, b.segments) });
  }
  const matchedA = new Set(matched.map(m => m.flights));
  return {
    matched,
    onlyInA: rowsA.filter(a => !matchedA.has(label(a.segments))).map(a => `${label(a.segments)} ${a.price}`),
    onlyInB: rowsB.filter((_, k) => !used.has(k)).map(b => `${label(b.segments)} ${b.price}`)
  };
}

export const _internal = { minutes, label, DEPARTURE_TOLERANCE_MIN };
