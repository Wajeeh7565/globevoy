'use strict';

// GV-HOTEL-NUITEE-WL-001 — live Nuitee hotel rates for the FINAL selected tour,
// handed off to GlobeVoy's Nuitee White Label site.
//
// - Search only (POST /hotels/rates). No Prebook, no booking, no payment.
//   The White Label site is Nuitee's checkout; Nuitee is merchant of record.
// - Per stop: if Nuitee returns a usable production rate in the request
//   currency, that hotel and price replace the planning estimate and the stay
//   gets a White Label hotel-page link with the same dates and occupancy.
//   Otherwise the stop keeps its previous hotel/price and Agoda link.
// - Off unless ENABLE_NUITEE_LIVE_STAYS=true and NUITEE_SECRET_ID is set.

const HOTEL_LIMIT = 20;
const RATE_TIMEOUT_MS = 12000;
const nuitee = require('../../providers/stays/nuitee/nuitee-hotel-708c');
const { matchesMarket, matchesOccupancies, propertyId } = require('../../providers/stays/nuitee/nuitee-market');
const { applyTravellerPricingToTour } = require('../pricing/traveller-pricing');
const { currencyToUsdRate, normalizeCurrency } = require('../pricing/budget-presentation');

const VERSION = 'GV-HOTEL-NUITEE-WL-001';
const FLAG = 'ENABLE_NUITEE_LIVE_STAYS';
const DEFAULT_WL_DOMAIN = 'wajeeh-4443-racp8.nuitee.link';
const MAX_STOPS = 4;
const GOOD_RATING = 7.0;
const RATE_URL = nuitee.RATE_URL;
const internal = nuitee._internal;

function clean(v) { return String(v == null ? '' : v).trim(); }
function enabled(env = process.env) {
  return clean(env[FLAG]).toLowerCase() === 'true' && Boolean(clean(env.NUITEE_SECRET_ID));
}
function whitelabelDomain(env = process.env) {
  const d = clean(env.NUITEE_WHITELABEL_DOMAIN || DEFAULT_WL_DOMAIN).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : '';
}
function status(env = process.env) {
  return { version: VERSION, enabled: enabled(env), provider: 'Nuitee', handoff: 'whitelabel', whitelabelDomain: whitelabelDomain(env) || null, prebook: false, bookingCapability: false, maxStops: MAX_STOPS };
}

// Nuitee White Label checkout deep link: /booking?offerId=… (offers expire, so
// the page only uses it while the rate is fresh; the hotel page is the fallback).
function checkoutUrl(domain, offerId) {
  const id = clean(offerId);
  if (!domain || !/^[A-Za-z0-9._~+\/=-]{6,4096}$/.test(id)) return '';
  return `https://${domain}/booking?offerId=${encodeURIComponent(id)}`;
}

function whitelabelUrl(domain, hotelId, checkin, checkout, occupancies) {
  if (!domain || !/^[A-Za-z0-9_-]{2,64}$/.test(hotelId)) return '';
  const url = new URL(`https://${domain}/hotels/${encodeURIComponent(hotelId)}`);
  url.searchParams.set('checkin', checkin);
  url.searchParams.set('checkout', checkout);
  url.searchParams.set('occupancies', Buffer.from(JSON.stringify(occupancies)).toString('base64'));
  return url.toString();
}

// GV-HOTEL-FEES-001: fees paid at the hotel (e.g. Barcelona's tourist tax) are NOT in the
// Nuitee amount. Offers with them used to be dropped, which in tourist-tax cities removed
// the cheapest rooms (Nov 25 basis check: 34/34 cheapest Barcelona rooms had one). Now
// they are kept and priced honestly: the fee is converted to the offer currency and added
// to the stay total (`effectiveAmount`), and shown as "paid at the hotel". An offer whose
// fee can't be read or converted is still dropped. NUITEE_DROP_PAY_AT_HOTEL=true restores
// the old behaviour.
const CONVERTIBLE = new Set(['USD', 'CAD', 'EUR', 'GBP', 'AUD']);
function payAtHotel(offer, currency) {
  const fees = Array.isArray(offer.excludedFees) ? offer.excludedFees : [];
  if (offer.excludedFeesPresent === true && !fees.length) return null; // flagged but unreadable
  let amount = 0; const parts = [];
  for (const f of fees) {
    const cur = clean(f.currency).toUpperCase() || currency;
    if (f.amount == null || !(Number(f.amount) >= 0)) return null; // unreadable fee: cannot price honestly
    if (cur !== currency && !(CONVERTIBLE.has(cur) && CONVERTIBLE.has(currency))) return null;
    const inOffer = cur === currency ? Number(f.amount) : Number(f.amount) * currencyToUsdRate(cur) / currencyToUsdRate(currency);
    amount += inOffer; parts.push({ amount: Number(f.amount), currency: cur, description: f.description || null });
  }
  return { amount: Number(amount.toFixed(2)), parts };
}
function priced(offer, currency, env = process.env) {
  if (offer.excludedFeesPresent !== true) return { ...offer, payAtHotel: null, effectiveAmount: offer.amount };
  if (clean(env.NUITEE_DROP_PAY_AT_HOTEL).toLowerCase() === 'true') return null;
  const fee = payAtHotel(offer, currency);
  if (!fee) return null;
  return { ...offer, payAtHotel: fee, effectiveAmount: Number((offer.amount + fee.amount).toFixed(2)) };
}

// "Cheap but good": among offers with a decent review score, prefer refundable,
// then cheapest (including fees paid at the hotel). Fall back to all valid offers
// when none are well rated.
// GV-RECS-V2-STEP2 (NUITEE_HOTEL_CLASS=on; off by default): hostels, dorm beds, capsules
// and shared rooms are a separate class of stay. They are never picked for 2+ travellers,
// and for one traveller only when no hotel-class offer exists. Read from the property name,
// the room name and the star rating when Nuitee sends one.
const HOSTEL = /\b(hostel|backpacker|dorm|dormitory|capsule|pod hotel|bed in|shared (room|bathroom|dorm)|mixed (dorm|room)|bunk)\b/i;
const PRIVATE_ROOM_LABEL = /\b(room|suite|studio|villa|cabin|apartment|bungalow|chalet|cottage|king|queen|twin|double|single)\b/i;
const SHARED_OFFER_LABEL = /\b(shared|per bed|bed only|dormitory|dorm|bunk|capsule)\b/i;
function hostelClass(offer = {}, content = null) {
  const stars = Number(content?.starRating ?? content?.stars);
  return HOSTEL.test(String(offer.hotelName || '')) || HOSTEL.test(String(offer.roomName || '')) || (Number.isFinite(stars) && stars > 0 && stars < 1.5);
}
function classOn(env = process.env) { return String(env.NUITEE_HOTEL_CLASS || '').trim().toLowerCase() === 'on'; }

function chooseOffer(payload = {}, currency, options = {}) {
  const rateHotels = Array.isArray(payload.data) ? payload.data : [];
  const content = new Map((Array.isArray(payload.hotels) ? payload.hotels : []).map(h => [clean(h.hotelId || h.id), h]));
  const offers = [];
  const market = options.market;
  for (const rh of rateHotels) {
    const id = clean(rh.hotelId || rh.id);
    const hotel = content.get(id);
    if (market && (!propertyId.test(id) || !matchesMarket(hotel, market.stop))) continue;
    for (const rt of (Array.isArray(rh.roomTypes) ? rh.roomTypes : [])) {
      if (market && (!clean(rt?.offerId) || !matchesOccupancies(rt.rates, market.occupancies) ||
          rt.rates.some(rate => Array.isArray(rate.retailRate?.total) &&
            rate.retailRate.total.some(total => clean(total?.currency).toUpperCase() !== currency)))) continue;
      if (options.roomCount > 1 && rt?.rates?.length !== options.roomCount) continue;
      { const o = internal.offerFromRoomType(rh, rt, hotel || null, Boolean(market) || options.roomCount > 1); o.hostelClass = hostelClass(o, hotel || null); offers.push(o); }
    }
  }
  let valid = offers.filter(o => o.hotelId && o.amount > 0 && o.currency === currency).map(o => priced(o, currency, options.env)).filter(Boolean);
  if (options.requirePrivateRoom) {
    valid = valid.filter(o => !o.hostelClass && PRIVATE_ROOM_LABEL.test(o.roomName || '') && !SHARED_OFFER_LABEL.test(o.roomName || ''));
  } else if (classOn(options.env)) {
    const hotels = valid.filter(o => !o.hostelClass);
    valid = hotels.length || !options.solo ? hotels : valid;
  }
  if (!valid.length) return null;
  if (options.all) return valid;
  // Cheapest offer from a hotel rated 7.0+ (if any are rated); refundable only
  // breaks exact ties. Budget-first: price matters more than free cancellation.
  const good = valid.filter(o => Number(o.rating) >= GOOD_RATING);
  // hotelChoice 'cheapest': a trip that only fits with the cheapest room takes it,
  // whatever its rating (the page shows the rating).
  const pool = options.cheapest ? valid : (good.length ? good : valid);
  return pool.slice().sort((a, b) => a.effectiveAmount - b.effectiveAmount || (a.refundableTag === 'RFN' ? 0 : 1) - (b.refundableTag === 'RFN' ? 0 : 1))[0];
}

async function priceStop(stop, index, tour, query, env, options, apiKey, currency) {
  const stayWindow = internal.deriveStayWindow(tour, stop, index);
  const countryCode = internal.resolveCountryCode(stop);
  const verifyMarket = tour.fareMap?.expansionCandidate === true;
  const today = new Date().toISOString().slice(0, 10);
  if (verifyMarket && (tour.fareMap.arrivalDatesVerified !== true || !stayWindow.dateConfirmed)) {
    return { index, applied: false, reason: 'expansion-stay-dates-unverified' };
  }
  if (!clean(stop.city) || !countryCode || !stayWindow.checkin || !stayWindow.checkout || stayWindow.checkin < today) {
    return { index, applied: false, reason: !countryCode ? 'country-code-unresolved' : 'stay-dates-unavailable' };
  }
  let body;
  try {
    const searchCity = verifyMarket && stop.nuiteeSearchCity ? stop.nuiteeSearchCity : stop.city;
    body = internal.searchBody({ ...stop, city: searchCity, hotel: {} }, { ...query, guestNationality: query.guestNationality || query.nationality || env.NUITEE_GUEST_NATIONALITY || 'CA', currency }, stayWindow, countryCode, env);
  } catch (error) {
    return { index, applied: false, reason: clean(error.code || 'occupancy-invalid') };
  }
  // Big markets (London, New York, Cancun) timed out at 50 hotels within 9 s;
  // 20 still leaves a well-rated, cheap choice and returns faster.
  body.limit = HOTEL_LIMIT;
  body.maxRatesPerHotel = 1;
  // rateCache (GV-HOTEL-UPGRADE-002): one search may price the same stay twice (first
  // without upgrades, then with its role's upgrade limit); the second pass reuses the reply.
  const cacheKey = options.rateCache ? JSON.stringify(body) : null;
  const hit = Boolean(cacheKey && options.rateCache.has(cacheKey));
  if (hit) options.verification?.cache('nuitee', 'request');
  if (cacheKey && !hit) options.rateCache.set(cacheKey, nuitee.postJson(RATE_URL, body, apiKey, options).catch(e => { options.rateCache.delete(cacheKey); throw e; }));
  const result = cacheKey ? await options.rateCache.get(cacheKey) : await nuitee.postJson(RATE_URL, body, apiKey, options);
  if (cacheKey && result.status !== 200) options.rateCache.delete(cacheKey);
  const requests = hit ? 0 : 1;
  if (result.status !== 200 || result.payload?.error) return { index, applied: false, reason: `rates-http-${result.status}`, providerRequests: requests };
  if (result.payload?.sandbox === true) return { index, applied: false, reason: 'sandbox-response', providerRequests: requests };
  const travellers = (body.occupancies || []).reduce((n, o) => n + (Number(o.adults) || 0) + ((o.children || []).length || 0), 0);
  const offerOptions = { env, roomCount: body.occupancies.length, solo: travellers <= 1, requirePrivateRoom: options.requirePrivateRoom,
    ...(verifyMarket ? { market: { stop, occupancies: body.occupancies } } : {}) };
  const offer = chooseOffer(result.payload || {}, currency, { ...offerOptions, cheapest: options.hotelChoice === 'cheapest' });
  if (!offer) return { index, applied: false, reason: verifyMarket ? 'no-matching-market-and-occupancy-offer' : 'no-usable-offer', providerRequests: requests };
  const pool = chooseOffer(result.payload || {}, currency, { ...offerOptions, all: true }) || [];
  return { index, applied: true, offer, pool, stayWindow, marketVerified: verifyMarket,
    occupancies: body.occupancies, roomCount: body.occupancies.length, providerRequests: requests };
}

// Best use of budget (GV-HOTEL-BUDGET-UPGRADE-001): when the caller passes the most the
// trip's hotels may cost (hotelBudgetUsd), spend what the cheap-but-good picks leave over on
// better-rated hotels, longest stays first. Each upgrade must raise the review score and fit
// the money left; without a hotel budget the cheap-but-good pick is unchanged.
// GV-HOTEL-UPGRADE-002 policy (options.upgradePolicy, from the trip's role):
//   perStayPct  most an upgrade may add to one stay, as a share of that stay's base price
//               (Best use 0.5, Something different 0.25; Lowest cost gets no hotel budget).
//   minGain     a "meaningful" upgrade: review score up by at least this much (0-10 scale),
//               or breakfast added at an equal-or-better score. Location and amenities are
//               not in the rates reply, so they cannot be judged here yet.
// Without a policy the legacy rule applies (any higher score, no per-stay limit).
const BREAKFAST = /breakfast|half board|full board|all inclusive|bed and breakfast|\bbb\b/i;
function meaningful(base, better, minGain) {
  const gain = (Number(better.rating) || 0) - (Number(base.rating) || 0);
  if (!(minGain > 0)) return gain > 0;
  return gain >= minGain - 1e-9 || (gain >= 0 && BREAKFAST.test(better.boardName || '') && !BREAKFAST.test(base.boardName || ''));
}
function upgradeHotels(rows, hotelBudgetUsd, usdRate, policy = null) {
  const cap = Number(hotelBudgetUsd);
  if (!Number.isFinite(cap) || cap <= 0) return null;
  const applied = rows.filter(r => r.applied && r.offer);
  if (!applied.length || applied.length !== rows.length) return { attempted: false, reason: 'not-all-hotels-priced' };
  const usd = o => Math.round((o.effectiveAmount ?? o.amount) * usdRate);
  const perStay = policy && Number(policy.perStayPct) >= 0 ? Number(policy.perStayPct) : Infinity;
  const minGain = policy ? Number(policy.minGain ?? 0.5) : 0;
  let left = cap - applied.reduce((sum, r) => sum + usd(r.offer), 0);
  const startLeft = left;
  if (left <= 0) return { attempted: true, upgradedCount: 0, leftUsd: Math.round(left), ...(policy ? { policy } : {}) };
  let upgradedCount = 0;
  for (const row of applied.slice().sort((a, b) => (b.stayWindow?.nights || 0) - (a.stayWindow?.nights || 0))) {
    const base = row.offer, baseRating = Number(base.rating) || 0, limit = Math.min(left, perStay * usd(base));
    const better = (row.pool || []).filter(o => o.hotelId !== base.hotelId && (policy ? meaningful(base, o, minGain) : Number(o.rating) > baseRating) && usd(o) - usd(base) <= limit)
      .sort((a, b) => Number(b.rating) - Number(a.rating) || a.amount - b.amount)[0];
    if (!better) continue;
    left -= usd(better) - usd(base);
    row.upgraded = { fromHotelId: base.hotelId, fromRating: base.rating ?? null, extraUsd: usd(better) - usd(base), ...(policy ? { role: policy.role || null, ratingGain: Number(((Number(better.rating) || 0) - baseRating).toFixed(1)) } : {}) };
    row.offer = better; upgradedCount += 1;
  }
  return { attempted: true, upgradedCount, budgetUsd: Math.round(cap), spentUsd: Math.round(startLeft - left), leftUsd: Math.round(left), ...(policy ? { policy } : {}) };
}

async function applyNuiteeLiveStays(tour = {}, query = {}, options = {}) {
  const env = options.env || process.env;
  const base = { ...status(env), attempted: false, applied: false, appliedCount: 0 };
  if (!enabled(env)) return { tour, summary: { ...base, reason: 'nuitee-live-stays-disabled' } };
  const domain = whitelabelDomain(env);
  if (!domain) return { tour, summary: { ...base, reason: 'whitelabel-domain-invalid' } };
  const stops = Array.isArray(tour.stops) ? tour.stops : [];
  if (!stops.length) return { tour, summary: { ...base, reason: 'no-stays' } };

  let apiKey;
  try { apiKey = await nuitee.getApiKey(env, options); }
  catch (_) { return { tour, summary: { ...base, reason: 'nuitee-secret-unavailable' } }; }
  if (internal.keyMode(apiKey) !== 'production') return { tour, summary: { ...base, reason: 'nuitee-key-not-production' } };

  const currency = normalizeCurrency(query.currency || query.displayCurrency || 'CAD');
  const usdRate = currencyToUsdRate(currency);
  const targets = stops.slice(0, MAX_STOPS).map((stop, index) => ({ stop, index })).filter(({ stop }) => Number(stop.nights || 0) > 0);
  const rows = await Promise.all(targets.map(({ stop, index }) =>
    (async () => {
      const started = Date.now();
      const row = await priceStop(stop, index, tour, query, env, { ...options, timeoutMs: options.timeoutMs || RATE_TIMEOUT_MS }, apiKey, currency)
        .catch(error => ({ index, applied: false,
          reason: error?.code === 'verification-provider-budget' || error?.code === 'verification-deadline' ? error.code : error?.name === 'AbortError' ? 'rates-timeout' : 'rates-error',
          providerRequests: String(error?.code || '').startsWith('verification-') ? 0 : 1 }));
      return { ...row, ms: Date.now() - started };
    })()));

  const upgrade = upgradeHotels(rows, options.hotelBudgetUsd, usdRate, options.upgradePolicy || null);
  const nextStops = stops.map(stop => ({ ...stop }));
  const observedAt = new Date().toISOString();
  for (const row of rows) {
    if (!row.applied) continue;
    const stop = nextStops[row.index];
    const nights = Math.max(1, Math.round(row.stayWindow.nights || stop.nights || 1));
    // Trip total includes fees paid at the hotel; the Nuitee checkout shows `amount` only.
    const totalUsd = Math.round((row.offer.effectiveAmount ?? row.offer.amount) * usdRate);
    const payUsd = row.offer.payAtHotel ? Math.round(row.offer.payAtHotel.amount * usdRate) : 0;
    const nightlyPerRoomUsd = totalUsd / (nights * row.roomCount);
    const url = whitelabelUrl(domain, row.offer.hotelId, row.stayWindow.checkin, row.stayWindow.checkout, row.occupancies);
    if (!url) { row.applied = false; row.reason = 'whitelabel-link-invalid'; continue; }
    const previous = stop.hotel || {};
    stop.hotel = {
      ...previous,
      name: row.offer.hotelName || previous.name,
      hotelName: row.offer.hotelName || previous.hotelName,
      rating: row.offer.rating ?? previous.rating ?? null,
      photoUrl: row.offer.photoUrl || previous.photoUrl || null,
      address: row.offer.address || previous.address || null,
      provider: 'nuitee',
      source: 'nuitee-live-rate',
      nuiteeHotelId: row.offer.hotelId,
      estimatedNightlyUsd: Number(nightlyPerRoomUsd.toFixed(2)),
      averageNightlyUsd: Number(nightlyPerRoomUsd.toFixed(2)),
      estimatedStayUsd: totalUsd,
      totalStayUsd: totalUsd,
      providerBacked: true,
      livePriceVerified: true,
      checkIn: row.stayWindow.checkin,
      checkOut: row.stayWindow.checkout,
      payAtHotel: payUsd > 0 ? { usd: payUsd, amount: row.offer.payAtHotel.amount, currency: row.offer.currency, parts: row.offer.payAtHotel.parts, label: 'Paid at the hotel (local taxes)' } : null,
      pricingIntegrity: { ...(previous.pricingIntegrity || {}), nightlyPerRoomUsd: Number(nightlyPerRoomUsd.toFixed(2)), roomCount: row.roomCount, nights, rateBasis: 'per-room-per-night' },
      nuiteeLiveRate: {
        version: VERSION,
        amount: row.offer.amount,
        currency: row.offer.currency,
        totalUsd,
        roomName: row.offer.roomName || null,
        boardName: row.offer.boardName || null,
        refundableTag: row.offer.refundableTag,
        taxesAndFeesPresent: row.offer.taxesAndFeesPresent,
        bookingAmount: row.offer.amount,
        payAtHotelAmount: row.offer.payAtHotel ? row.offer.payAtHotel.amount : 0,
        checkin: row.stayWindow.checkin,
        checkout: row.stayWindow.checkout,
        dateBasis: row.stayWindow.dateBasis,
        observedAt,
        sourceType: 'LIVE',
        ...(options.requirePrivateRoom ? { privateRoom: true } : {}),
        ...(row.marketVerified ? { marketVerified: true } : {}),
        reserved: false,
        finalPriceRequiresPartnerConfirmation: true
      },
      ...(row.upgraded ? { budgetUpgrade: { fromHotelId: row.upgraded.fromHotelId, fromRating: row.upgraded.fromRating, extraUsd: row.upgraded.extraUsd, ...(row.upgraded.role !== undefined ? { role: row.upgraded.role, ratingGain: row.upgraded.ratingGain } : {}), reason: 'Better-rated hotel chosen with budget the route left unspent.' } } : {}),
      nuiteeWhitelabel: { url, checkoutUrl: checkoutUrl(domain, row.offer.offerId), offerObservedAt: observedAt, domain, hotelId: row.offer.hotelId, label: 'Book this hotel', merchant: 'Nuitee' }
    };
  }
  const appliedCount = rows.filter(r => r.applied).length;
  const patched = appliedCount ? applyTravellerPricingToTour({ ...tour, stops: nextStops }, query) : tour;
  return {
    tour: patched,
    summary: {
      ...base,
      attempted: true,
      applied: appliedCount > 0,
      appliedCount,
      stopCount: stops.length,
      providerRequests: rows.reduce((s, r) => s + (r.providerRequests || 0), 0),
      currency,
      reason: appliedCount === targets.length ? null : 'partial-hotel-coverage',
      budgetUpgrade: upgrade,
      rows: rows.map(r => ({ index: r.index, applied: r.applied, reason: r.reason || null, hotelId: r.offer?.hotelId || null, ms: r.ms ?? null }))
    }
  };
}

module.exports = {
  _hotelClass: { hostelClass, HOSTEL }, VERSION, FLAG, enabled, status, applyNuiteeLiveStays, _internal: { chooseOffer, whitelabelUrl, checkoutUrl, upgradeHotels, meaningful, payAtHotel, priced } };
