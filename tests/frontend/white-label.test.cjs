const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const wl = require('../../frontend/scripts/white-label');
const cities = require('../../frontend/scripts/white-label-cities');

const TODAY = '2027-01-01';
const node = (code, city, country) => ({ code, city, country });
const YYZ = node('YYZ', 'Toronto', 'Canada');
const stops = [node('LIS', 'Lisbon', 'Portugal'), node('SVQ', 'Seville', 'Spain'), node('RAK', 'Marrakech', 'Morocco')];
const dates = ['2027-05-14', '2027-05-19', '2027-05-23', '2027-05-28'];
const idea = { origin: YYZ, dates, stops: stops.map((s, i) => ({ ...s, nights: [5, 4, 5][i], from: dates[i], to: dates[i + 1] })) };
const legs = wl.ideaLegs(idea);
const flights = (l, p = { adults: 2 }, c = 'CAD') => wl.flightLinks(l, p, c, TODAY);
const code = link => link && new URL(link.href).searchParams.get('flightSearch');
const hotels = (stays, p = { adults: 2, rooms: 1 }, c = 'CAD') => wl.hotelLinks(stays, p, c, cities, TODAY);
const rooms = link => JSON.parse(atob(new URL(link.href).searchParams.get('occupancies')));

test('one way, return and open jaw', () => {
  assert.equal(flights([legs[0]]).trip, null);
  assert.equal(code(flights([legs[0]]).flights[0]), 'YYZ1405LIS2');
  const back = { from: stops[0], to: YYZ, departureDate: dates[1] };
  assert.equal(code(flights([legs[0], back]).trip), 'YYZ1405LIS19052');
  assert.equal(code(flights([legs[0], { ...legs[1], to: YYZ, from: stops[0] }]).trip), 'YYZ1405LIS19052');
  assert.equal(code(flights([legs[0], legs[1]]).trip), 'YYZ1405LIS1905SVQ2');
});
test('multi-city keeps the flight home, children, infants and currency', () => {
  const all = flights(legs, { adults: 2, children: 1 }, 'eur');
  assert.equal(code(all.trip), 'YYZ1405LIS1905SVQ2305RAK2805YYZ21');
  assert.equal(new URL(all.trip.href).searchParams.get('currency'), 'EUR');
  assert.deepEqual(all.flights.map(code), ['YYZ1405LIS21', 'LIS1905SVQ21', 'SVQ2305RAK21', 'RAK2805YYZ21']);
  assert.equal(code(flights([legs[0]], { adults: 2, infants: 1 }).flights[0]), 'YYZ1405LIS201');
});
test('trains, airport gaps and long routes fall back to one search per flight', () => {
  for (const gap of [[], [{ mode: 'train' }]]) {
    const r = flights([legs[0], ...gap, legs[2]]);
    assert.equal(r.trip, null);
    assert.deepEqual(r.flights.map(code), ['YYZ1405LIS2', 'SVQ2305RAK2']);
  }
  const six = ['LIS', 'SVQ', 'RAK', 'MAD', 'PAR', 'YYZ'].map((to, i, a) => ({ from: a[i - 1] || 'YYZ', to, departureDate: `2027-05-1${i}` }));
  assert.equal(flights(six).trip, null);
  assert.equal(flights(six).flights.length, 6);
});
test('no flight link for an unsupported party, bad date or bad airport', () => {
  for (const p of [{}, { adults: 10 }, { adults: 1, children: 9 }, { adults: 1, infants: 2 }, { adults: 2, travellers: 3 }]) assert.equal(flights(legs, p).flights.length, 0);
  for (const departureDate of ['2027-02-29', '2026-12-31', '2027-12-30', '']) assert.equal(flights([{ ...legs[0], departureDate }]).flights.length, 0);
  assert.equal(flights([legs[1], legs[0]]).flights.length, 0);
  assert.equal(flights([{ ...legs[0], to: 'LIS?x=1' }]).flights.length, 0);
});
test('each stop gets its own hotel search with its own dates', () => {
  const links = hotels(wl.ideaStays(idea));
  assert.deepEqual(links.map(l => [l.city, l.checkin, l.checkout]), [['Lisbon', dates[0], dates[1]], ['Seville', dates[1], dates[2]], ['Marrakech', dates[2], dates[3]]]);
  const u = new URL(links[0].href);
  assert.equal(u.origin + u.pathname, 'https://globevoy.nuitee.link/hotels');
  assert.equal(u.searchParams.get('placeId'), 'ChIJO_PkYRozGQ0R0DaQ5L3rAAQ');
  assert.equal(u.searchParams.get('currency'), 'CAD');
  assert.equal(new URL(links[0].compare).searchParams.get('city'), '16364');
  assert.equal(new Set(links.map(l => l.href)).size, 3);
});
test('the signed booking copy, which has no country on its stops, still finds the city', () => {
  const stop = { city: 'Lisbon', arrivalDate: dates[0], departureDate: dates[1], hotel: {} };
  const find = (tour, full) => hotels(wl.tourStays(tour, full))[0]?.href;
  assert.ok(find({ cities: [stop] }, { cities: [{ country: 'Portugal' }] }));
  assert.ok(find({ cities: [stop], backendLegs: [{ to: stops[0] }] }));
  assert.equal(find({ cities: [stop] }), undefined);
});
test('an overnight arrival moves check-in, and a missing arrival is worked out from the nights', () => {
  const stay = wl.ideaStays({ dates, stops: [{ ...stops[0], nights: 4, from: '2027-05-15', to: '2027-05-19' }, { ...stops[1], nights: 3, from: null, to: '2027-05-23' }] });
  assert.deepEqual(stay.map(s => s.checkin), ['2027-05-15', '2027-05-20']);
});
test('guests and rooms are split as GlobeVoy prices them', () => {
  const stay = wl.ideaStays(idea).slice(0, 1), split = p => { const l = hotels(stay, p)[0]; return l && rooms(l); };
  assert.deepEqual(split({ adults: 3 }), [{ adults: 2, children: [] }, { adults: 1, children: [] }]);
  assert.deepEqual(split({ adults: 4, rooms: 3 }).map(r => r.adults), [2, 1, 1]);
  assert.deepEqual(split({ adults: 2, children: 1, infants: 1, rooms: 1, childAges: [8], infantAges: [1] }), [{ adults: 2, children: [8, 1] }]);
  const occupancies = [{ adults: 2, children: [8] }, { adults: 1, children: [] }];
  assert.deepEqual(split({ adults: 3, children: 1, rooms: 2, occupancies }), occupancies);
});
test('no hotel link when ages, rooms, dates or guests are unclear', () => {
  const stay = wl.ideaStays(idea).slice(0, 1);
  for (const p of [{}, { adults: 2, children: 1 }, { adults: 1, rooms: 2 }, { adults: 3, children: 1, childAges: [8], rooms: 2 }, { adults: 2, occupancies: [{ adults: 1 }] }]) assert.equal(hotels(stay, p).length, 0);
  assert.equal(hotels([{ ...stay[0], checkout: stay[0].checkin }]).length, 0);
  assert.equal(hotels([{ ...stay[0], checkin: '2026-12-01' }]).length, 0);
  assert.equal(hotels([{ ...stay[0], city: 'Nowhere' }]).length, 0);
});
test('a city without a safe place match uses Agoda only', () => {
  const [l] = hotels([{ city: 'Hoi An', country: 'Vietnam', checkin: dates[0], checkout: dates[1] }]);
  assert.equal(l.href, '');
  assert.match(l.compare, /city=16552/);
});
test('city list is well formed and tells same-named places apart', () => {
  const rows = Object.entries(cities);
  assert.ok(rows.length > 1000);
  // Cities a trip can visit that the first list left out.
  for (const key of ['baku|azerbaijan', 'chisinau|moldova', 'samarkand|uzbekistan']) assert.ok(cities[key]?.[0], key);
  assert.equal(cities['khost|afghanistan']?.[0] || '', '', 'a match 266 km away is not used');
  for (const [key, [place, agoda]] of rows) {
    assert.match(key, /^[a-z0-9 ]+\|[a-z ]+$/);
    assert.match(place, /^$|^[A-Za-z0-9_-]{20,}$/);
    assert.ok(Number.isSafeInteger(agoda) && agoda >= 0);
  }
});

test('children go to Agoda with their ages, and a checked trip uses its real arrival day', () => {
  const [l] = hotels(wl.ideaStays(idea).slice(0, 1), { adults: 2, children: 1, infants: 1, rooms: 1, childAges: [8], infantAges: [1] });
  const q = new URL(l.compare).searchParams;
  assert.deepEqual([q.get('adults'), q.get('children'), q.get('childages')], ['2', '2', '8,1']);
  assert.doesNotMatch(hotels(wl.ideaStays(idea).slice(0, 1), { adults: 2 })[0].compare, /childages/);
  // Leaves on day 0, lands the next morning: the hotel starts the next day.
  const tour = { legs: [{ departureDate: '2027-05-14' }], cities: [{ city: 'Lisbon', country: 'Portugal', arrivalDate: '2027-05-15', departureDate: '2027-05-19' }] };
  assert.match(hotels(wl.tourStays(tour), { adults: 2 })[0].href, /checkin=2027-05-15&checkout=2027-05-19/);
});

function page(flightsOn, hotelsOn, loaded = true) {
  const el = tag => ({ tag, children: [], className: '', textContent: '', attrs: {}, append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
    get firstChild() { return this.children[0] || null; }, setAttribute(k, v) { this.attrs[k] = v; } });
  const head = el('head');
  const doc = { currentScript: { dataset: { flights: String(flightsOn), hotels: String(hotelsOn) }, src: 'https://globevoy.com/scripts/white-label.js' }, createElement: el, head };
  const ctx = { document: doc, btoa, atob, URL, URLSearchParams, Date, ...(loaded ? { GlobeVoyHotelCities: cities } : {}) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../frontend/scripts/white-label'), 'utf8'), ctx);
  const host = Object.assign(el('div'), { ownerDocument: doc });
  const all = (n = host) => [n, ...n.children.flatMap(all)];
  return { api: ctx.GlobeVoyWhiteLabel, host, all, links: () => all().filter(n => n.tag === 'a'), text: () => all().map(n => n.textContent).join('|'), head, ctx };
}
const soon = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const leg = (from, to, n) => ({ from, to, departureDate: soon(n) });
const trip = { legs: [leg('YYZ', 'LIS', 30), leg('LIS', 'YYZ', 35)],
  stays: [{ city: 'Lisbon', country: 'Portugal', checkin: soon(30), checkout: soon(35) }], party: { adults: 2, rooms: 1 }, currency: 'CAD' };
const hosts = p => p.links().map(a => new URL(a.href).hostname);
const show = async (over, ...on) => { const p = page(...(on.length ? on : [true, true])); p.shown = await p.api.alternatives(p.host, { ...trip, ...over }); return p; };

test('flights and hotels are enabled on both pages and switch independently', async () => {
  for (const file of ['results', 'booking']) assert.match(fs.readFileSync(`frontend/pages/${file}.html`, 'utf8'), /white-label\.js[^>]*data-flights="true" data-hotels="true"/);
  assert.equal(page(false, false).api, undefined);
  assert.deepEqual(hosts(await show({}, true, true)), ['flights.globevoy.com', 'globevoy.nuitee.link', 'www.agoda.com']);
  assert.deepEqual(hosts(await show({}, true, false)), ['flights.globevoy.com']);
  assert.deepEqual(hosts(await show({}, false, true)), ['globevoy.nuitee.link', 'www.agoda.com']);
});
test('every partner link opens in a new tab as a sponsored link with its own name', async () => {
  const p = await show({ lead: 'Still here.' });
  for (const a of p.links()) { assert.equal(a.target, '_blank'); assert.equal(a.rel, 'noopener sponsored nofollow'); assert.match(a.attrs['aria-label'], /opens in a new tab/); }
  assert.equal(new Set(p.links().map(a => a.attrs['aria-label'])).size, 3);
  assert.match(p.text(), /Still here\./); assert.match(p.text(), /Checked bags may cost extra/);
});
test('single flights stand in when the whole route cannot be one search', async () => {
  const train = await show({ legs: [leg('YYZ', 'LIS', 30), { ...leg('LIS', 'OPO', 33), mode: 'train' }, leg('OPO', 'YYZ', 36)] });
  assert.equal(hosts(train).filter(h => h === 'flights.globevoy.com').length, 2);
  const stops = ['YYZ', 'LIS', 'SVQ', 'BCN', 'FCO', 'ATH', 'YYZ'];
  const long = await show({ legs: stops.slice(1).map((to, i) => leg(stops[i], to, 30 + i)) });
  assert.equal(hosts(long).filter(h => h === 'flights.globevoy.com').length, 6);
});
test('nothing is offered for past, incomplete or unclear trips, and unknown stops say so', async () => {
  for (const over of [{ party: {} }, { legs: [leg('YYZ', 'LIS', -3)], stays: [{ ...trip.stays[0], checkin: soon(-3) }] }, { legs: [{ from: 'YYZ', to: 'LIS' }], stays: [{ city: 'Lisbon', country: 'Portugal' }] }]) {
    const p = await show(over);
    assert.equal(p.shown, false); assert.equal(p.host.children.length, 0);
  }
  const p = await show({ stays: [trip.stays[0], { ...trip.stays[0], city: 'Nowhere' }] });
  assert.equal(p.links().length, 3); assert.match(p.text(), /Nowhere\|We can’t fill in a hotel search/);
});
test('the city list loads only when hotels are needed', async () => {
  const p = page(true, true, false);
  assert.equal(p.head.children.length, 0);
  const waiting = p.api.alternatives(p.host, trip);
  assert.equal(p.head.children.length, 1);
  p.ctx.GlobeVoyHotelCities = cities; p.head.children[0].onload();
  await waiting;
  assert.equal(p.links().length, 3);
  const flights = page(true, false, false);
  await flights.api.alternatives(flights.host, trip);
  assert.equal(flights.head.children.length, 0);
});
