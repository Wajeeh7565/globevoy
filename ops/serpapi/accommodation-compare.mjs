// GV-PROVIDER-RESEARCH: accommodation comparison trial, Nuitée (live, primary) against SerpApi Google Hotels.
// At most TWELVE SerpApi requests. Nuitée: twelve live rate searches (free within Nuitée's 5000:1
// search-to-book policy) plus one hotel-type lookup. Evaluation only: nothing runs in production.
//
//   SERPAPI_API_KEY=<key> NUITEE_API_KEY=<production key> node ops/serpapi/accommodation-compare.mjs [--dry-run]
//     (or NUITEE_SECRET_ID=<Secrets Manager id> with an AWS session instead of NUITEE_API_KEY)
//     [--checkin 2027-02-10] [--nights 4] [--currency CAD] [--nationality CA]
//
// Identical inputs on both sides, in this order (3 cities x 4 segments = 12 pairs):
//   cities:   Lisbon PT, Mexico City MX, Tokyo JP
//   standard  2 adults, 1 room, 3-4 stars           Google: hotel_class=3,4 rating=8 (4.0+)   Nuitée: starRating [3,4]
//   budget    2 adults, 1 room, 2 stars              Google: hotel_class=2   rating=7 (3.5+)   Nuitée: starRating [2]
//   hostel-private 2 adults, 1 room, hostels         Google: property_types=14 rating=8         Nuitée: hostel hotelTypeIds
//   hostel-dorm    1 adult,  1 bed/room, hostels     Google: property_types=14 rating=8         Nuitée: hostel hotelTypeIds
// Each pair is sent at the same moment, so price movement does not distort the comparison.
//
// Data restrictions:
// - Raw SerpApi responses go to .cache/serpapi/ (git-ignored). Never commit them.
// - Nuitée responses are NEVER written to disk and no Nuitée amount is recorded. The summary keeps only
//   counts, latency, flags (taxes present, fees excluded, refundable, commission present, room type) and
//   Nuitée's price RELATIVE to Google's (percent difference). Do not reuse the output for planning.
// - The script refuses a Nuitée sandbox key: sandbox prices are not real.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, serpApiClient, plusDays, bytes, count, median } from './serpapi-client.mjs';

const require = createRequire(import.meta.url);
const nuitee = require('../../backend/services/providers/stays/nuitee/nuitee-hotel-708c.js');
const args = parseArgs();
const checkin = String(args.checkin || '2027-02-10'), nights = Number(args.nights || 4), checkout = plusDays(checkin, nights);
const currency = String(args.currency || 'CAD'), nationality = String(args.nationality || 'CA');
const dry = !!args['dry-run'];
const CITIES = [['Lisbon', 'PT'], ['Mexico City', 'MX'], ['Tokyo', 'JP']];
const SEGMENTS = [
  { id: 'standard', adults: 2, google: { hotel_class: '3,4', rating: 8 }, nuitee: { starRating: [3, 4] } },
  { id: 'budget', adults: 2, google: { hotel_class: '2', rating: 7 }, nuitee: { starRating: [2] } },
  { id: 'hostel-private', adults: 2, google: { property_types: '14', rating: 8 }, nuitee: { hostel: true }, want: 'private' },
  { id: 'hostel-dorm', adults: 1, google: { property_types: '14', rating: 8 }, nuitee: { hostel: true }, want: 'shared' }
];

if (!dry && !process.env.SERPAPI_API_KEY) { console.error('Set SERPAPI_API_KEY (or use --dry-run). No request was made.'); process.exit(2); }
let apiKey = '';
if (!dry) {
  try { apiKey = await nuitee.getApiKey(process.env, { apiKey: process.env.NUITEE_API_KEY }); }
  catch (e) {
    // NUITEE_SECRET_ID needs @aws-sdk/client-secrets-manager. The repository has no npm dependencies:
    // Lambda's Node.js runtime provides the AWS SDK v3, but a local machine does not.
    const hint = e.code === 'MODULE_NOT_FOUND' ? ' The AWS SDK is not installed locally (Lambda provides it). Set NUITEE_API_KEY from the secret instead,'
      + ' or run "npm install --no-save @aws-sdk/client-secrets-manager".' : '';
    console.error(`Nuitée key unavailable (${e.code || e.message}).${hint} No request was made.`); process.exit(2);
  }
  if (nuitee._internal.keyMode(apiKey) !== 'production') { console.error('A Nuitée production key is required: sandbox prices are not real. No request was made.'); process.exit(2); }
}
const serp = serpApiClient({ key: process.env.SERPAPI_API_KEY, max: 12, dry, label: 'accommodation' });

// Nuitée hotel types: find the hostel type id(s). A non-priced data endpoint.
let hostelTypeIds = [];
if (!dry) {
  const res = await fetch('https://api.liteapi.travel/v3.0/data/hotelTypes', { headers: { accept: 'application/json', 'X-API-Key': apiKey } });
  const types = (await res.json().catch(() => ({})))?.data || [];
  hostelTypeIds = types.filter(t => /hostel/i.test(t.name || '')).map(t => Number(t.id)).filter(Number.isFinite);
}

// Room labels, as in backend/services/domain/live-fares/nuitee-live-stays.js (GV-RECS-V2-STEP2).
const SHARED = /\b(shared|per bed|bed only|bed in|dormitory|dorm|bunk|capsule|mixed (dorm|room)|female dorm|male dorm|common bathroom|dortoir|compartid[ao]|schlafsaal|mehrbettzimmer)\b|ドミトリー|多人间|多人間|床位|도미토리/i;
const PRIVATE = /\b(private|room|suite|studio|apartment|king|queen|twin|double|single)\b/i;
const roomType = name => SHARED.test(name) ? 'shared' : PRIVATE.test(name) ? 'private' : 'unknown';
const norm = s => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\b(hotel|hostel|hostal|the|by|and|&|lisbon|lisboa|mexico|city|cdmx|tokyo|inn|suites?)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = s => new Set(norm(s).split(' ').filter(t => t.length > 1));
function sameProperty(a, b) {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return false;
  const shared = [...x].filter(t => y.has(t)).length;
  return shared / Math.min(x.size, y.size) >= 0.75;
}
const pct = (a, b) => Number.isFinite(a) && Number.isFinite(b) && b > 0 ? Math.round((a / b - 1) * 1000) / 10 : null;

async function nuiteeSearch(city, countryCode, seg) {
  const body = { occupancies: [{ adults: seg.adults }], currency, guestNationality: nationality, checkin, checkout, cityName: city, countryCode,
    timeout: 10, limit: 30, maxRatesPerHotel: 5, roomMapping: true, includeHotelData: true, stream: false,
    ...(seg.nuitee.starRating ? { starRating: seg.nuitee.starRating } : {}),
    ...(seg.nuitee.hostel && hostelTypeIds.length ? { hotelTypeIds: hostelTypeIds } : {}) };
  if (dry) { console.log('nuitee-rates', JSON.stringify({ ...body, hotelTypeIds: seg.nuitee.hostel ? '<hostel ids from /data/hotelTypes>' : undefined })); return null; }
  try { return await nuitee.postJson(nuitee.RATE_URL, body, apiKey, { timeoutMs: 20000 }); }
  catch (e) { return { status: 0, latencyMs: null, error: e.code || e.message }; }
}

const summary = { checkin, checkout, currency, nationality, hostelTypeIds, cells: [] };
for (const [city, cc] of CITIES) {
  for (const seg of SEGMENTS) {
    const name = `${city.toLowerCase().replace(/\s+/g, '-')}-${seg.id}`;
    const [g, n] = await Promise.all([
      serp.search(name, { engine: 'google_hotels', q: `${city} ${seg.id.startsWith('hostel') ? 'hostels' : 'hotels'}`, check_in_date: checkin,
        check_out_date: checkout, adults: seg.adults, sort_by: 3, currency, gl: currency === 'CAD' ? 'ca' : 'us', hl: 'en', ...seg.google }),
      nuiteeSearch(city, cc, seg)
    ]);
    if (dry) continue;

    // Google: the total per property, after tax where Google gives it.
    const gProps = (g?.properties || []).map(p => ({ name: p.name, type: p.type, stars: p.extracted_hotel_class ?? null, rating: p.overall_rating ?? null,
      reviews: p.reviews ?? null, total: p.total_rate?.extracted_after_taxes_fees ?? p.total_rate?.extracted_lowest ?? null,
      afterTax: Number.isFinite(p.total_rate?.extracted_after_taxes_fees), sources: (p.prices || []).length }))
      .filter(p => Number.isFinite(p.total)).sort((a, b) => a.total - b.total);

    // Nuitée: every offer, priced with fees paid at the property added; amounts stay in memory only.
    const payload = n?.payload || {};
    const content = new Map((payload.hotels || []).map(h => [String(h.hotelId || h.id), h]));
    const offers = [];
    for (const rh of payload.data || []) {
      const hotel = content.get(String(rh.hotelId || rh.id)) || null;
      for (const rt of rh.roomTypes || []) {
        const o = nuitee._internal.offerFromRoomType(rh, rt, hotel, true);
        if (!(o.amount > 0) || o.currency !== currency) continue;
        const excluded = (o.excludedFees || []).filter(f => f.currency === currency).reduce((s, f) => s + (f.amount || 0), 0);
        offers.push({ hotelId: o.hotelId, name: o.hotelName, rating: o.rating, stars: Number(hotel?.starRating ?? hotel?.stars) || null,
          total: o.amount + excluded, room: roomType(`${o.roomName} ${(rt.rates || []).map(r => r.name).join(' ')}`),
          refundable: o.refundableTag === 'RFN', taxesPresent: o.taxesAndFeesPresent, feesExcluded: o.excludedFeesPresent,
          commission: Array.isArray(rt.rates?.[0]?.commission) || Array.isArray(rh.commission) || rt.rates?.some(r => r.priceType === 'commission') || false });
      }
    }
    const nHotels = new Map();
    for (const o of offers.filter(o => !seg.want || o.room === seg.want || o.room === 'unknown').sort((a, b) => a.total - b.total))
      if (!nHotels.has(o.hotelId)) nHotels.set(o.hotelId, o);
    const nCheapest = [...nHotels.values()];
    const ratingMax = Math.max(0, ...offers.map(o => Number(o.rating) || 0));
    const wellRated = o => Number(o.rating) >= (ratingMax > 5 ? 8 : 4);

    const matches = gProps.map(gp => ({ gp, np: nCheapest.find(np => sameProperty(gp.name, np.name)) })).filter(m => m.np);
    summary.cells.push({
      city, segment: seg.id, adults: seg.adults,
      google: { status: g?._status, ms: g?._ms, error: g?.error, properties: (g?.properties || []).length, withTotal: gProps.length,
        afterTaxShare: gProps.length ? Math.round(gProps.filter(p => p.afterTax).length / gProps.length * 100) : null,
        wellRated: gProps.filter(p => p.rating >= 4).length, stars: count(gProps, p => p.stars ?? 'none'),
        hostelsByName: gProps.filter(p => /hostel|dorm|capsule/i.test(p.name)).length,
        cheapestTotal: gProps[0]?.total ?? null, medianTotal: median(gProps.map(p => p.total)),
        cheapest: gProps.slice(0, 5).map(p => ({ name: p.name, total: p.total, afterTax: p.afterTax, rating: p.rating, stars: p.stars })), bytes: bytes(g) },
      nuitee: { status: n?.status, ms: n?.latencyMs ?? null, error: n?.error || n?.rateFailure?.category || null, sandbox: payload.sandbox === true,
        hotelsWithRates: new Set(offers.map(o => o.hotelId)).size, offers: offers.length, hotelsInSegment: nCheapest.length,
        rooms: count(offers, o => o.room), wellRated: nCheapest.filter(wellRated).length, ratingScale: ratingMax > 5 ? '0-10' : '0-5',
        refundableShare: offers.length ? Math.round(offers.filter(o => o.refundable).length / offers.length * 100) : null,
        taxesPresentShare: offers.length ? Math.round(offers.filter(o => o.taxesPresent).length / offers.length * 100) : null,
        feesPaidAtPropertyShare: offers.length ? Math.round(offers.filter(o => o.feesExcluded).length / offers.length * 100) : null,
        commissionShare: offers.length ? Math.round(offers.filter(o => o.commission).length / offers.length * 100) : null,
        cheapestVsGooglePct: pct(nCheapest[0]?.total, gProps[0]?.total), medianVsGooglePct: pct(median(nCheapest.map(o => o.total)), median(gProps.map(p => p.total))) },
      overlap: { sameProperties: matches.length, googleFoundInNuiteePct: gProps.length ? Math.round(matches.length / gProps.length * 100) : null,
        matched: matches.slice(0, 8).map(m => ({ name: m.gp.name, nuiteeVsGooglePct: pct(m.np.total, m.gp.total), nuiteeRoom: m.np.room })) }
    });
    console.log(`${name}: Google ${gProps.length} priced (${g?._ms} ms), Nuitée ${nCheapest.length} hotels (${n?.latencyMs ?? '-'} ms), ${matches.length} matched`);
  }
}

if (dry) process.exit(0);
summary.serpApiRequestsSent = serp.sent();
summary.nuiteeRequests = { rates: summary.cells.length, hotelTypes: 1 };
fs.writeFileSync(path.join(serp.dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Sent ${serp.sent()} of at most 12 SerpApi requests. Local only, do not commit: ${serp.dir}. No Nuitée response or amount was written.`);
