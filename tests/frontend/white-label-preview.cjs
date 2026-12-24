'use strict';
// Local preview of the White Label searches: the real GlobeVoy pages with sample trips and
// both switches on. No supplier or GlobeVoy API is contacted; only links a person follows
// leave this computer. Run: node tests/frontend/white-label-preview.cjs [port]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { attachTourPresentation, currencyToUsdRate } = require('../../backend/services/domain/pricing/budget-presentation');
const { issue, verify } = require('../../backend/services/domain/pricing/booking-evidence');

const ROOT = path.resolve(__dirname, '../../frontend');
const SECRET = { BOOKING_EVIDENCE_SIGNING_KEY: 'offline-white-label-preview' };
const START = 150; // days ahead, inside the search window
const day = n => new Date(Date.now() + (START + n) * 86400000).toISOString().slice(0, 10);
const place = (city, country, countryCode, airportCode, latitude, longitude) => ({ cityId: airportCode.toLowerCase(), city, country, countryCode, airportCode, latitude, longitude });
const P = {
  YYZ: place('Toronto', 'Canada', 'CA', 'YYZ', 43.65, -79.38), LIS: place('Lisbon', 'Portugal', 'PT', 'LIS', 38.72, -9.14),
  SVQ: place('Seville', 'Spain', 'ES', 'SVQ', 37.39, -5.98), RAK: place('Marrakech', 'Morocco', 'MA', 'RAK', 31.63, -7.99),
  MEX: place('Mexico City', 'Mexico', 'MX', 'MEX', 19.43, -99.13), BCN: place('Barcelona', 'Spain', 'ES', 'BCN', 41.39, 2.17),
  FCO: place('Rome', 'Italy', 'IT', 'FCO', 41.9, 12.5), HOI: place('Hoi An', 'Vietnam', 'VN', 'DAD', 15.88, 108.33),
  BKK: place('Bangkok', 'Thailand', 'TH', 'BKK', 13.76, 100.5)
};
const nights = [5, 4, 5];
const stopDays = size => nights.slice(0, size).reduce((days, n) => [...days, days.at(-1) + n], [0]);

function makeTour(codes, role, party, currency) {
  const at = stopDays(codes.length), observedAt = new Date().toISOString(), fx = currencyToUsdRate(currency);
  const cities = codes.map((code, i) => ({ ...P[code], nights: nights[i], arrivalDate: day(at[i]), departureDate: day(at[i + 1]),
    hotel: { name: P[code].city + ' Sample Hotel', nuiteeHotelId: 'sample' + i, livePriceVerified: true, rating: 8.6,
      estimatedStayUsd: Math.round((640 + i * 20) * fx), checkIn: day(at[i]), checkOut: day(at[i + 1]),
      // The last stop of a longer trip has no hotel page, so it shows the plain search.
      ...(i < 2 ? { nuiteeWhitelabel: { url: `https://globevoy.nuitee.link/hotels/sample${i}?checkin=${day(at[i])}&checkout=${day(at[i + 1])}` } } : {}),
      nuiteeLiveRate: { sourceType: 'LIVE', amount: 640 + i * 20, currency, totalUsd: Math.round((640 + i * 20) * fx), roomName: 'Double room',
        checkin: day(at[i]), checkout: day(at[i + 1]), observedAt } } }));
  const nodes = [P.YYZ, ...cities, P.YYZ];
  const legs = nodes.slice(0, -1).map((from, i) => ({ from, to: nodes[i + 1], mode: 'flight', departureDate: day(at[i]), liveFareVerified: true,
    estimatedTransportUsd: Math.round(420 * fx),
    // The first flight has an exact partner link; the others are ordinary partner searches.
    // The second can be booked directly, and the third one's direct link has gone.
    booking: { url: `https://www.aviasales.com/search/sample${i}`, status: i ? 'prefilled-comparison-link' : 'provider-itinerary-hint', exactItineraryHint: !i,
      ...(i === 1 || i === 2 ? { liveBookingLinks: { ignavId: 'sampleflight' + i, bookingProof: 'sample-proof' } } : {}) },
    providerDateEvidence: { sourceType: 'LIVE', productionEligible: true, exactDateMatch: true, departureDate: day(at[i]), providerPartyTotalAmount: 420, providerCurrency: currency, observedAt } }));
  const flights = legs.reduce((n, l) => n + l.estimatedTransportUsd, 0), hotels = cities.reduce((n, c) => n + c.hotel.estimatedStayUsd, 0);
  const tour = attachTourPresentation({ tourId: 'preview-' + codes.join('-'), title: cities.map(c => c.city).join(' + '), tourRole: role,
    fareMap: { arrivalDatesVerified: true }, origin: P.YYZ, legs, backendLegs: legs, cities, stops: cities, passengerPricing: party,
    totalFlightEstimateUsd: flights, totalHotelEstimateUsd: hotels, estimatedTotalUsd: flights + hotels, totalBudgetUsd: 6000 * fx,
    budget: { total: { amount: 6000, currency } },
    itineraryDatePlan: { canonicalDepartureDate: day(0), canonicalReturnDate: day(at.at(-1)) } }, { budget: 6000, currency });
  tour.bookingEvidence = issue(tour, SECRET, Date.now());
  return tour;
}

const FAILURES = { 1: 'hotel', 2: 'flight', 3: 'service', 4: 'expired' };
function makeSearch(party, currency) {
  const tours = [makeTour(['LIS', 'SVQ', 'RAK'], 'best-balance', party, currency), makeTour(['MEX'], 'lowest-cost', party, currency),
    makeTour(['BCN', 'FCO'], 'most-memorable', party, currency)];
  const ideas = [['LIS', 'SVQ', 'RAK'], ['BCN', 'FCO'], ['MEX'], ['HOI', 'BKK'], ['RAK']].map((codes, k) => {
    const at = stopDays(codes.length), node = c => ({ city: P[c].city, country: P[c].country, countryCode: P[c].countryCode, code: P[c].airportCode, lat: P[c].latitude, lng: P[c].longitude });
    return { key: String(k), origin: node('YYZ'), interests: [], currency, estimate: 2400 + k * 180, dates: at.map(day),
      stops: codes.map((c, i) => ({ ...node(c), nights: nights[i], from: day(at[i]), to: day(at[i + 1]), stay: 640 })) };
  });
  return { ok: true, poolMode: true, tour: tours[0], tours, poolSize: 3, poolRemaining: 0,
    supplement: { hotels: [], explore: { token: 'preview', until: Date.now() + 600000, ideas } } };
}

// party replaces the travellers of the sample trips; failures sets each idea's outcome.
function createPreview({ flights = true, hotels = true, party = null, failures = FAILURES } = {}) {
  const calls = [];
  let search;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/runtime/config.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('window.GLOBEVOY_CONFIG={apiBaseUrl:location.origin,enableLiveApi:true};'); }
    if (url.pathname.startsWith('/api/')) {
      calls.push(url.pathname);
      const chunks = []; for await (const c of req) chunks.push(c);
      let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch (_) {}
      if (url.pathname === '/api/generated-tour') {
        const adults = Math.min(9, Number(url.searchParams.get('adults')) || 1), rooms = Math.ceil(adults / 2);
        const occupancies = Array.from({ length: rooms }, (_, i) => ({ adults: Math.floor(adults / rooms) + (i < adults % rooms ? 1 : 0), children: [] }));
        search = makeSearch(party || { adults, children: 0, infants: 0, travellers: adults, rooms, occupancies }, url.searchParams.get('currency') || 'CAD');
        return json(search);
      }
      if (url.pathname === '/api/booking-evidence') { const quote = verify(body.token, SECRET); return json({ ...quote, ok: Boolean(quote) }); }
      if (url.pathname === '/api/flight-booking-links') return json({ ok: true, links: body.ignavId !== 'sampleflight1' ? [] : [
        { url: 'https://airline.example.test/fare', providerName: 'Sample Air', providerType: 'airline', specificity: 'exact_flight', amount: 420, currency: 'CAD' },
        { url: 'https://agency.example.test/fare', providerName: 'Sample Agency', providerType: 'ota', specificity: 'exact_flight', amount: 431, currency: 'CAD' }] });
      if (url.pathname === '/api/explore-selection') return failures[body.key] || !search ? json({ reason: failures[body.key] || 'service' }, 503) : json({ ok: true, tour: search.tours[0] });
      return json({ ok: false }, 404);
    }
    const name = url.pathname === '/' ? 'pages/index.html' : /^\/[^/]+\.html$/.test(url.pathname) ? 'pages' + url.pathname : url.pathname.slice(1);
    const file = path.join(ROOT, name);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' }[path.extname(file)];
    res.writeHead(200, { ...(type ? { 'content-type': type } : {}), 'cache-control': 'no-store' });
    if (!file.endsWith('.html')) return fs.createReadStream(file).pipe(res);
    res.end(fs.readFileSync(file, 'utf8').replace(/data-flights="\w+" data-hotels="\w+"/, `data-flights="${flights}" data-hotels="${hotels}"`));
  });
  return { server, calls, day, listen: port => new Promise(done => server.listen(port, '127.0.0.1', () => done(`http://localhost:${server.address().port}`))) };
}

module.exports = { createPreview };
if (require.main === module) createPreview().listen(Number(process.argv[2]) || 4180).then(url =>
  console.log(`${url}/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=3&currency=CAD`));
