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
const { matchesMarket, matchesReportedMarket, matchesOccupancies, propertyId } = require('../../providers/stays/nuitee/nuitee-market');
const { applyTravellerPricingToTour } = require('../pricing/traveller-pricing');
const { currencyToUsdRate, normalizeCurrency } = require('../pricing/budget-presentation');

const VERSION = 'GV-HOTEL-NUITEE-WL-001';
const FLAG = 'ENABLE_NUITEE_LIVE_STAYS';
const DEFAULT_WL_DOMAIN = 'wajeeh-4443-racp8.nuitee.link';
const MAX_STOPS = 4;
const GOOD_RATING = 7.0;
// Keep in step with the White Label checkout freshness limit in booking-trip-v2.js.
const OFFER_MAX_AGE_MS = 30 * 60 * 1000;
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
function feeEvidenceOn(env = process.env) { return clean(env.NUITEE_REQUIRE_FEE_EVIDENCE).toLowerCase() === 'on'; }

function feeEvidenceRejection(offer, rates, currency, roomCount) {
  // The pilot's SAHARA price conflicts with the property's published fee policy.
  // Keep this property out of verified results until exact supplier fee evidence is reconciled.
  if (/\bsahara las vegas\b/i.test(roomLabel(offer.hotelName))) return 'property-fees-unreconciled';
  if (!Array.isArray(rates) || rates.length !== roomCount) return 'room-price-unconfirmed';
  let prepaidMinor = 0;
  for (const rate of rates) {
    const retail = rate?.retailRate;
    const total = retail?.total;
    if (!Array.isArray(total) || total.length !== 1 ||
        clean(total[0]?.currency).toUpperCase() !== currency ||
        !Number.isFinite(total[0]?.amount) || total[0].amount < 0) return 'room-price-unconfirmed';
    prepaidMinor += Math.round(total[0].amount * 100);
    const fees = retail.taxesAndFees;
    // Nuitée documents null as no separately payable charges. A missing field
    // is not that documented value. An explicit array can declare zero charges.
    if (fees !== null && !Array.isArray(fees)) return 'fees-unconfirmed';
    for (const fee of fees || []) {
      if (typeof fee?.included !== 'boolean') return 'fee-inclusion-unconfirmed';
      const feeCurrency = clean(fee.currency).toUpperCase();
      if (fee.included) {
        if (fee.amount != null && (!Number.isFinite(fee.amount) || fee.amount < 0 ||
            (feeCurrency === currency && fee.amount > total[0].amount))) return 'room-price-unconfirmed';
        continue;
      }
      if (!Number.isFinite(fee.amount) || fee.amount < 0 ||
          (feeCurrency !== currency && !CONVERTIBLE.has(feeCurrency))) return 'payable-fee-unconfirmed';
    }
  }
  return prepaidMinor === Math.round(offer.amount * 100) ? null : 'room-price-unconfirmed';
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
const SHARED_OFFER_LABEL = /\b(shared|per bed|bed only|dormitory|dorm|bunk|capsule|common bathroom|dortoir|compartid[ao]|partage[es]?|schlafsaal|mehrbettzimmer|ostello|albergue|auberge de jeunesse|jugendherberge)\b|ドミトリー|多人间|多人間|床位|도미토리/i;
const SHARED_ROOM_DETAILS = /\b(shared (room|bedroom|bathroom|dorm)|common bathroom|per bed|dormitory bed)\b/i;
const roomLabel = value => clean(value).normalize('NFKD').replace(/\p{M}/gu, '');

function privateRoomRejection(offer, rateHotel, hotel, rates, occupancies) {
  const type = hotel?.hotelType ?? rateHotel.hotelType;
  const typeName = roomLabel(typeof type === 'string' ? type : type?.name);
  const propertyLabels = [offer.hotelName, rateHotel.name, hotel?.name, typeName];
  const stars = Number(hotel?.starRating ?? hotel?.stars);
  if (propertyLabels.some(value => HOSTEL.test(roomLabel(value)) || SHARED_OFFER_LABEL.test(roomLabel(value))) ||
      (Number.isFinite(stars) && stars > 0 && stars < 1.5)) return 'hostel-property';

  const roomContent = hotel?.rooms ?? rateHotel.rooms;
  const mappedRooms = new Map((Array.isArray(roomContent) ? roomContent : []).filter(room => room?.id != null)
    .map(room => [clean(room.id), room]));
  const evidence = rates.map(rate => {
    const mapped = mappedRooms.get(clean(rate?.mappedRoomId));
    const names = [rate?.name, mapped?.roomName].map(roomLabel);
    const beds = Array.isArray(mapped?.bedTypes) ? mapped.bedTypes.map(bed => roomLabel(bed?.bedType)) : [];
    const amenities = Array.isArray(mapped?.roomAmenities) ? mapped.roomAmenities.map(amenity => amenity?.name) : [];
    const shared = [...names, ...beds].some(name => HOSTEL.test(name) || SHARED_OFFER_LABEL.test(name)) ||
      [mapped?.description, ...amenities].some(detail => SHARED_ROOM_DETAILS.test(roomLabel(detail)));
    return { names, shared };
  });
  if (evidence.some(room => room.shared)) return 'shared-room';
  // The rate feed may provide only a numeric type. An unclassified type can be a hostel.
  const typeId = hotel?.hotelTypeId ?? rateHotel.hotelTypeId ?? type?.id ?? type;
  const opaqueType = /^\d+$/.test(clean(typeId)) && !/\p{L}/u.test(typeName);
  if (opaqueType || !propertyLabels.some(value => /\p{L}/u.test(roomLabel(value)))) return 'property-class-unconfirmed';
  // Occupancy is a consistency check. Capacity or a bed type alone cannot establish exclusive use.
  const hasOccupancy = rates.length > 0 && rates.every(rate => Number.isInteger(rate?.adultCount) &&
    Number.isInteger(rate?.childCount) && (rate.childCount === 0 || Array.isArray(rate.childrenAges)));
  if (occupancies && hasOccupancy && !matchesOccupancies(rates, occupancies)) return 'occupancy-mismatch';
  if (!evidence.length || evidence.some(room => !room.names.some(name => PRIVATE_ROOM_LABEL.test(name)))) {
    return 'private-room-unconfirmed';
  }
  return null;
}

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
  const requireFeeEvidence = options.requireRepairEvidence || feeEvidenceOn(options.env);
  for (const rh of rateHotels) {
    const id = clean(rh.hotelId || rh.id);
    const hotel = content.get(id);
    if (market && (!propertyId.test(id) || !matchesMarket(hotel, market.stop))) continue;
    for (const rt of (Array.isArray(rh.roomTypes) ? rh.roomTypes : [])) {
      if (market && (!clean(rt?.offerId) || !matchesOccupancies(rt.rates, market.occupancies) ||
          rt.rates.some(rate => Array.isArray(rate.retailRate?.total) &&
            rate.retailRate.total.some(total => clean(total?.currency).toUpperCase() !== currency)))) continue;
      if (options.requireRepairEvidence && !matchesOccupancies(rt.rates, options.occupancies)) continue;
      if (options.roomCount > 1 && rt?.rates?.length !== options.roomCount) continue;
      const offer = internal.offerFromRoomType(rh, rt, hotel || null, Boolean(market) || options.roomCount > 1);
      if (!offer.hotelId || !(offer.amount > 0) || offer.currency !== currency) continue;
      const feeReason = requireFeeEvidence ? feeEvidenceRejection(offer, rt?.rates, currency, options.roomCount || 1) : null;
      if (feeReason) {
        if (options.feeRejections) options.feeRejections[feeReason] = (options.feeRejections[feeReason] || 0) + 1;
        continue;
      }
      const withFees = priced(offer, currency, options.env);
      if (withFees && (options.requireRepairEvidence || options.stars)) withFees.starRating = hotel?.starRating ?? hotel?.stars ?? null;
      if (!withFees) continue;
      if (options.requirePrivateRoom) {
        const reason = privateRoomRejection(offer, rh, hotel, Array.isArray(rt?.rates) ? rt.rates : [], options.occupancies);
        if (reason) {
          if (options.roomRejections) options.roomRejections[reason] = (options.roomRejections[reason] || 0) + 1;
          continue;
        }
      }
      const portfolioVerified = options.capturePortfolioEvidence &&
        matchesReportedMarket(hotel, options.capturePortfolioEvidence) &&
        (options.requireRepairEvidence || (matchesOccupancies(rt.rates, options.occupancies) &&
          (requireFeeEvidence || !feeEvidenceRejection(offer, rt.rates, currency, options.roomCount))));
      offers.push({ ...withFees, ...(portfolioVerified ? { portfolioVerified } : {}), hostelClass: hostelClass(offer, hotel || null) });
    }
  }
  let valid = offers;
  if (!options.requirePrivateRoom && classOn(options.env)) {
    const hotels = valid.filter(o => !o.hostelClass);
    valid = hotels.length || !options.solo ? hotels : valid;
  }
  if (!valid.length) return null;
  if (options.all) return valid;
  return selectBestOffer(valid, options);
}

function selectBestOffer(valid, options) {
  // Cheapest offer from a hotel rated 7.0+ (if any are rated); refundable only
  // breaks exact ties. Budget-first: price matters more than free cancellation.
  const good = valid.filter(o => Number(o.rating) >= GOOD_RATING);
  // hotelChoice 'cheapest': a trip that only fits with the cheapest room takes it,
  // whatever its rating (the page shows the rating).
  const pool = options.cheapest ? valid : (good.length ? good : valid);
  return pool.slice().sort((a, b) => a.effectiveAmount - b.effectiveAmount || (a.refundableTag === 'RFN' ? 0 : 1) - (b.refundableTag === 'RFN' ? 0 : 1))[0];
}

// The rate request for one stop, or the reason it cannot be quoted. Shared by priceStop and prefetchNuiteeStays so a
// prefetched reply is reused only for a byte-identical request (same city, dates, occupancy and currency).
function stopRequest(stop, index, tour, query, env, currency) {
  const stayWindow = internal.deriveStayWindow(tour, stop, index);
  const countryCode = internal.resolveCountryCode(stop);
  const verifyMarket = tour.fareMap?.expansionCandidate === true;
  const today = new Date().toISOString().slice(0, 10);
  if (verifyMarket && (tour.fareMap.arrivalDatesVerified !== true || !stayWindow.dateConfirmed)) {
    return { stayWindow, countryCode, verifyMarket, reason: 'expansion-stay-dates-unverified' };
  }
  if (!clean(stop.city) || !countryCode || !stayWindow.checkin || !stayWindow.checkout || stayWindow.checkin < today) {
    return { stayWindow, countryCode, verifyMarket, reason: !countryCode ? 'country-code-unresolved' : 'stay-dates-unavailable' };
  }
  let body;
  try {
    const searchCity = verifyMarket && stop.nuiteeSearchCity ? stop.nuiteeSearchCity : stop.city;
    body = internal.searchBody({ ...stop, city: searchCity, hotel: {} }, { ...query, guestNationality: query.guestNationality || query.nationality || env.NUITEE_GUEST_NATIONALITY || 'CA', currency }, stayWindow, countryCode, env);
  } catch (error) {
    return { stayWindow, countryCode, verifyMarket, reason: clean(error.code || 'occupancy-invalid') };
  }
  // Big markets (London, New York, Cancun) timed out at 50 hotels within 9 s;
  // 20 still leaves a well-rated, cheap choice and returns faster.
  body.limit = HOTEL_LIMIT;
  body.maxRatesPerHotel = 1;
  return { stayWindow, countryCode, verifyMarket, body };
}

const recovery = require('../discovery/hotel-recovery'); // GV-EXPLORE-HOTELS-001: only used when options.stayRetry or moreHotels is given
const RATE_CACHE_META = new WeakMap();
const PORTFOLIO_QUOTES = new WeakMap();

function portfolioHotelQuote(rate) { return PORTFOLIO_QUOTES.get(rate); }

function sameCachedHotelRequest(baselineRate, upgradedRate, rateCache) {
  const before = portfolioHotelQuote(baselineRate), after = portfolioHotelQuote(upgradedRate);
  return !!rateCache && before?.cache === rateCache && after?.cache === rateCache && after.cacheOnly &&
    before.key === after.key && before.entry === after.entry && rateCache.get(after.key) === after.entry &&
    RATE_CACHE_META.has(after.entry);
}

async function priceStop(stop, index, tour, query, env, options, apiKey, currency) {
  const trace = options.quoteTrace || null;
  if (trace) { trace.quoteSource = 'local'; trace.stage = 'local'; }
  const req = stopRequest(stop, index, tour, query, env, currency);
  if (!req.body) return { index, applied: false, reason: req.reason };
  const { stayWindow, countryCode, verifyMarket } = req, body = options.hotelOffset ? { ...req.body, offset: options.hotelOffset } : req.body;
  // rateCache (GV-HOTEL-UPGRADE-002): one search may price the same stay twice (first
  // without upgrades, then with its role's upgrade limit); the second pass reuses the reply.
  const cacheKey = options.rateCache ? JSON.stringify(body) : null;
  const cachedReply = cacheKey ? options.rateCache.get(cacheKey) : null;
  const hit = Boolean(cachedReply);
  // GV-V56.1-R1: strictly cache-only reads MUST terminate before provider admission, reservation, or send accounting.
  if (options.cacheOnly === true && !hit) {
    return { index, applied: false, reason: 'cache-only-miss' };
  }
  if (hit) {
    if (options.cacheOnly !== true && options.shadowCacheRead !== true) options.verification?.cache('nuitee', 'request');
    const meta = RATE_CACHE_META.get(cachedReply);
    if (trace) { trace.quoteSource = meta?.quoteSource || 'coalesced'; trace.stage = meta?.stage || 'verify'; }
  } else {
    if (trace) { trace.quoteSource = 'live'; trace.stage = 'verify'; }
  }
  if (cacheKey && !hit) {
    const meta = { quoteSource: 'coalesced', stage: 'verify' };
    options.stayRetry?.sent(cacheKey);
    const p = nuitee.postJson(RATE_URL, body, apiKey, options)
      .then(reply => { meta.receivedAt = Date.now(); return reply; })
      .catch(e => { options.rateCache.delete(cacheKey); throw e; });
    RATE_CACHE_META.set(p, meta);
    options.rateCache.set(cacheKey, p);
  }
  const entry = cacheKey ? options.rateCache.get(cacheKey) : null;
  const result = entry ? await entry : await nuitee.postJson(RATE_URL, body, apiKey, options);
  if (cacheKey && result.status !== 200 && options.cacheOnly !== true) options.rateCache.delete(cacheKey);
  // Reply size and the provider time limit used, for the per-stop timing rows (no provider content).
  const meta = { responseBytes: result.responseBytes ?? null, ...(result.providerTimeoutS != null ? { providerTimeoutS: result.providerTimeoutS } : {}) };
  const { rateFailure } = result;
  if (rateFailure) return { index, applied: false, reason: 'rates-' + rateFailure.category, rateFailure, ...meta };
  if (result.payload?.sandbox === true) return { index, applied: false, reason: 'sandbox-response', ...meta };
  // V49: availability counts for the rate-deadline experiment (counts only: no hotel IDs, names or prices).
  const replied = Array.isArray(result.payload?.data) ? result.payload.data : [];
  Object.assign(meta, { hotelsReturned: replied.length, offersReturned: replied.reduce((n, h) => n + (Array.isArray(h?.roomTypes) ? h.roomTypes.length : 0), 0) });
  const travellers = (body.occupancies || []).reduce((n, o) => n + (Number(o.adults) || 0) + ((o.children || []).length || 0), 0);
  const roomRejections = options.requirePrivateRoom ? {} : undefined;
  const feeRejections = feeEvidenceOn(env) ? {} : undefined;
  const offerOptions = { env, requireRepairEvidence: options.requireRepairEvidence,
    capturePortfolioEvidence: options.capturePortfolioEvidence ? body : null,
    roomCount: body.occupancies.length, solo: travellers <= 1, requirePrivateRoom: options.requirePrivateRoom, stars: !!options.moreHotels,
    occupancies: body.occupancies, roomRejections, feeRejections,
    ...(verifyMarket ? { market: { stop, occupancies: body.occupancies } } : {}) };
  let pool = chooseOffer(result.payload || {}, currency, { ...offerOptions, all: true }) || [];
  if (options.hotelOffset) pool = pool.filter(o => recovery.goodEnough(o, query));
  if (!pool.length) {
    const reason = roomRejections && Object.keys(roomRejections).length ? 'no-confirmed-private-room' :
      feeRejections && Object.keys(feeRejections).length ? 'no-fee-confirmed-offer' :
      verifyMarket ? 'no-matching-market-and-occupancy-offer' : 'no-usable-offer';
    return { index, applied: false, reason, roomRejections, ...(feeRejections ? { feeRejections } : {}), ...meta, usableOffers: 0 };
  }
  const offer = selectBestOffer(pool, { cheapest: options.hotelChoice === 'cheapest' });
  require('../discovery/selective').capture(pool, () => chooseOffer(result.payload, currency, {
    ...offerOptions, requirePrivateRoom:true, requireRepairEvidence:true, capturePortfolioEvidence:body,
    roomRejections:{}, feeRejections:{}, all:true
  }) || []);
  return { index, applied: true, offer, pool, stayWindow, marketVerified: verifyMarket, roomRejections, ...(feeRejections ? { feeRejections } : {}), ...meta, usableOffers: pool.length,
    occupancies: body.occupancies, roomCount: body.occupancies.length,
    ...(options.capturePortfolioEvidence ? { body, entry, cacheKey, receivedAt: RATE_CACHE_META.get(entry)?.receivedAt ?? Date.now() } : {}) };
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

// GV-V54 P2 (review correction): the diagnostic error class is restricted to an approved, frozen enumeration of
// Node/undici transport codes and standard JavaScript error names. A code or name that is not listed (for example
// provider text attached to an error) is reported as 'other', so no provider- or message-derived text can reach the
// summary, the logs or the evidence through this field.
const ERROR_CLASSES = Object.freeze([
  // Node.js system and DNS errors
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH',
  'ENETUNREACH', 'ENETDOWN', 'EADDRINUSE', 'EMFILE', 'ENFILE', 'ENOMEM', 'EPROTO', 'ECANCELED',
  // undici (fetch) and Node.js internal codes
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED', 'UND_ERR_ABORTED', 'UND_ERR_RESPONSE_STATUS_CODE', 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH',
  'ABORT_ERR', 'ERR_INVALID_URL', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE', 'ERR_OUT_OF_RANGE',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  // standard JavaScript and DOM error names
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError',
  'AbortError', 'TimeoutError',
]);
const APPROVED_ERROR_CLASSES = new Set(ERROR_CLASSES);
// A safe label for an unclassified error: its code if it has one and it is approved; otherwise, for an error with
// no code, its standard name if approved; anything else is 'other'.
// Never the message, never an unlisted code or name.
function errorClass(error) {
  const code = error?.code;
  // An error that carries a code is classified by that code alone: an unlisted code is 'other', not its generic name.
  if (code !== undefined && code !== null && code !== '') return APPROVED_ERROR_CLASSES.has(code) ? code : 'other';
  const name = typeof error?.name === 'string' ? error.name : '';
  return APPROVED_ERROR_CLASSES.has(name) ? name : 'other';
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
  if (options.cacheOnly !== true) {
    try { apiKey = await nuitee.getApiKey(env, options); }
    catch (_) { return { tour, summary: { ...base, reason: 'nuitee-secret-unavailable' } }; }
    if (internal.keyMode(apiKey) !== 'production') return { tour, summary: { ...base, reason: 'nuitee-key-not-production' } };
  }

  const currency = normalizeCurrency(query.currency || query.displayCurrency || 'CAD');
  const usdRate = currencyToUsdRate(currency);
  const targets = stops.slice(0, MAX_STOPS).map((stop, index) => ({ stop, index })).filter(({ stop }) => Number(stop.nights || 0) > 0);
  const keyFor = (stop, index) => { const { body } = stopRequest(stop, index, tour, query, env, currency); return body ? JSON.stringify(body) : null; };
  const rows = await Promise.all(targets.map(({ stop, index }) =>
    (async () => {
      const started = Date.now();
      const requestAccounting = { count: 0 };
      const quoteTrace = { quoteSource: 'local', stage: 'local' };
      const ask = more => priceStop(stop, index, tour, query, env, { ...options, ...more, requestAccounting, quoteTrace, timeoutMs: options.timeoutMs || RATE_TIMEOUT_MS }, apiKey, currency)
        .catch(error => {
          const known = ['verification-provider-budget','verification-deadline','rates-timeout','rates-insufficient-time'].includes(error?.code);
          // GV-V54 P2 + RC2: an unclassified failure reports its approved errorClass, errorStage, and explicit
          // quoteSource ('live' | 'prefetched' | 'coalesced' | 'local') + stage ('prefetch' | 'verify' | 'local')
          // so inherited prefetched/coalesced failures are cleanly distinguished from local failures.
          return { index, applied: false, reason: known ? error.code : 'rates-error',
            quoteSource: quoteTrace.quoteSource, stage: quoteTrace.stage, ...(options.stayRetry ? { why: recovery.errorFailure(error) } : {}),
            ...(known ? {} : { errorClass: errorClass(error), errorStage: requestAccounting.count ? 'after-own-provider-request' : 'no-own-provider-request' }) };
        });
      let row = await ask();
      if (options.stayRetry && !row.applied) {
        const why = r => r.why || recovery.replyFailure(r.rateFailure?.category), key = keyFor(stop, index);
        // A lost answer only, once. A reply that arrived but was a fault is dropped first, so that it is not read again.
        if (await options.stayRetry.again(key, why(row), options.verification)) { options.rateCache?.delete(key); row = { ...await ask(), retried: true }; }
        if (!row.applied) row.failure = why(row).kind;
      }
      if (row.applied && options.moreHotels?.index === index) {
        const other = await ask({ hotelOffset: recovery.PAGE, hotelChoice: undefined });
        if (other.applied && other.offer.effectiveAmount < row.offer.effectiveAmount) row = { ...other, otherHotels: true };
      }
      return { ...row, providerRequests: requestAccounting.count, ms: Date.now() - started };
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
    const occupancy = {
      adults: row.occupancies.reduce((total, room) => total + room.adults, 0),
      children: row.occupancies.reduce((total, room) => total + (room.children?.length || 0), 0),
      rooms: row.roomCount
    };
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
        ...(options.moreHotels ? { rating: row.offer.rating ?? null, starRating: row.offer.starRating } : {}),
        ...(options.requireRepairEvidence ? {
          feesVerified: true,
          rating: row.offer.rating ?? null,
          starRating: row.offer.starRating,
          verifiedOccupancy: occupancy,
          ...(row.offer.portfolioVerified ? {
            hotelId: row.offer.hotelId,
            requestMarket: { city: row.body.cityName, country: row.body.countryCode },
            verifiedRoomOccupancies: row.occupancies
          } : {})
        } : {}),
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
    if (options && row.pool?.length > 1) {
      // Read the already filtered pool only after the main selection has finished.
      require('../discovery/selective').observe(stop.hotel, row, offer =>
        replacementHotel({ ...row, offer, upgraded: null }, stop, usdRate, domain, observedAt, { ...options, requirePrivateRoom:true }));
    }
    if (row.offer.portfolioVerified) {
      PORTFOLIO_QUOTES.set(stop.hotel.nuiteeLiveRate, {
        hotelId: row.offer.hotelId, city: row.body.cityName, country: row.body.countryCode,
        occupancies: row.occupancies, occupancy, amount: row.offer.amount,
        payAtHotelAmount: row.offer.payAtHotel?.amount ?? 0, refundableTag: row.offer.refundableTag,
        receivedAt: row.receivedAt, cache: options.rateCache, key: row.cacheKey, entry: row.entry,
        cacheOnly: options.cacheOnly === true
      });
    }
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
      rows: rows.map(r => ({ index: r.index, applied: r.applied, reason: r.reason || null, hotelId: r.offer?.hotelId || null, ms: r.ms ?? null,
        ...(r.responseBytes != null ? { responseBytes: r.responseBytes } : {}),
        ...(r.errorClass ? { errorClass: r.errorClass, errorStage: r.errorStage } : {}),
        ...(r.quoteSource ? { quoteSource: r.quoteSource, stage: r.stage } : {}),
        ...(r.providerTimeoutS != null ? { providerTimeoutS: r.providerTimeoutS } : {}),
        ...(r.hotelsReturned != null ? { hotelsReturned: r.hotelsReturned, offersReturned: r.offersReturned, usableOffers: r.usableOffers ?? null } : {}),
        ...(r.rateFailure ? { rateFailure: r.rateFailure } : {}),
        ...(r.failure ? { failure: r.failure } : {}), ...(r.retried ? { retried: true } : {}), ...(r.otherHotels ? { otherHotels: true } : {}),
        ...(r.roomRejections ? { roomRejections: r.roomRejections } : {}),
        ...(r.feeRejections && Object.keys(r.feeRejections).length ? { feeRejections: r.feeRejections } : {}) }))
    }
  };
}

// GV-V55.1: compute reliable arrival-day offset for speculative hotel prefetch ONLY (never alters live priceStop verification).
// Uses exact dated arrival evidence -> Planner V2 feasibility offset -> geometry+IANA timezone burden offset (never blind +1).
function prefetchArrivalOffset(tour, stop, index) {
  const legs = Array.isArray(tour?.legs) ? tour.legs : [];
  const leg = legs[index];
  const depDate = typeof leg?.departureDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(leg.departureDate) ? leg.departureDate : null;
  if (!depDate) return 0;
  // 1. Exact arrival-date evidence on leg (schedule or cached live evidence).
  const proof=leg.providerDateEvidence;
  const lastSegment=proof?.sourceType==='LIVE'?proof.segments?.at(-1):null;
  const exactArr = [lastSegment?.arriveLocal, proof?.arrivalDate, leg?.schedule?.arrivalDate, leg?.arrivalDate]
    .map(value=>String(value||'').slice(0,10))
    .find(day=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&addIsoDays(day,0)===day);
  if (exactArr) {
    const diff = Math.round((Date.parse(exactArr) - Date.parse(depDate)) / 86400000);
    return diff >= -1 && diff <= 2 ? diff : 0;
  }
  // 2. Planner V2 feasibility-computed offset (already derived from IANA time zones, longitude, and airborne hours).
  const v2Off = tour?.plannerV2?.expectedOffsets?.[index];
  if (Number.isInteger(v2Off) && v2Off >= 0 && v2Off <= 2) return v2Off;
  // 3. Reliable geometry + IANA time zones via stay-burden.arrivalDayOffset (for V1/current trips).
  const fromNode = leg?.from || (index === 0 ? tour?.origin : tour?.stops?.[index - 1]) || null;
  const toNode = leg?.to || stop || null;
  const fromTz = fromNode?.timeZone || fromNode?.timezone || null;
  const toTz = toNode?.timeZone || toNode?.timezone || null;
  const fromLat = Number(fromNode?.latitude), fromLon = Number(fromNode?.longitude);
  const toLat = Number(toNode?.latitude), toLon = Number(toNode?.longitude);
  if (Number.isFinite(fromLat) && Number.isFinite(fromLon) && Number.isFinite(toLat) && Number.isFinite(toLon)) {
    const { _internal: rf } = require('../routing/route-feasibility');
    const burden = require('../routing/stay-burden');
    const distanceKm = Number(leg?.distanceKm) > 0 ? Number(leg.distanceKm) : rf.haversineKm({ latitude: fromLat, longitude: fromLon }, { latitude: toLat, longitude: toLon });
    const stops = Number.isInteger(leg?.stops ?? leg?.transfers) ? (leg.stops ?? leg.transfers) : (distanceKm >= burden.LONG.km ? 1 : 0);
    const durMin = Number(leg?.durationMinutes) > 0 ? Number(leg.durationMinutes) : null;
    const travelHours = rf.estimateLegTravelHours({ transfers: stops, durationMinutes: durMin }, distanceKm);
    const airborneHours = Math.max(0, travelHours - 3.5);
    const off = burden.arrivalDayOffset({ airborneHours, distanceKm, departureDate: depDate, fromTimeZone: fromTz, toTimeZone: toTz, fromLongitude: fromLon, toLongitude: toLon });
    return Number.isInteger(off) && off >= 0 && off <= 2 ? off : 0;
  }
  return 0;
}

function addIsoDays(isoDate, days) {
  const ms = Date.parse(isoDate + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

// GV-REC-V2 team testing (PLANNER_V2_HOTEL_PREFETCH): start each stay's rate request with the trip's planned dates
// while its flights are being checked, into the search's rateCache. priceStop later builds the request from the
// flight-checked tour: when the dates are unchanged it is the same request and reuses the reply in flight; when a
// check-in moved it is a different request and is sent as before. Requests are metered by options.verification (the
// search's send cap and deadline). Expansion trips (dates must be verified first) are never prefetched. Returns the
// number of requests started; never throws.
async function prefetchNuiteeStays(tour = {}, query = {}, options = {}) {
  try {
    const env = options.env || process.env;
    if (!options.rateCache || !enabled(env) || !whitelabelDomain(env) || tour.fareMap?.expansionCandidate === true) return 0;
    const stops = Array.isArray(tour.stops) ? tour.stops : [];
    if (!stops.length) return 0;
    const apiKey = await nuitee.getApiKey(env, options);
    if (internal.keyMode(apiKey) !== 'production') return 0;
    const currency = normalizeCurrency(query.currency || query.displayCurrency || 'CAD');
    const landed = tour.fareMap?.opportunity?.landingDates; // GV-REC-BREAKTHROUGH-010: real landing days of a trip checked beforehand
    const arrivalAware = options.arrivalAwarePrefetch === true || Array.isArray(landed);
    let started = 0;
    stops.slice(0, MAX_STOPS).forEach((stop, index) => {
      if (started >= (options.prefetchLimit ?? Infinity)) return;
      const origNights = Number(stop.nights || 0);
      if (!(origNights > 0)) return;
      let targetStop = stop;
      let targetTour = tour;
      if (arrivalAware) {
        const offset = prefetchArrivalOffset(tour, stop, index);
        const legDep = tour?.legs?.[index]?.departureDate;
        const shiftedCheckin = landed?.[index] || (legDep ? addIsoDays(legDep, offset) : null);
        const checkout = stop.departureDate || tour.legs?.[index+1]?.departureDate;
        const nights = (Date.parse(checkout)-Date.parse(shiftedCheckin))/86400000;
        if (!shiftedCheckin || !Number.isInteger(nights) || nights<2) return;
        if (shiftedCheckin!==stop.arrivalDate || checkout!==stop.departureDate || nights!==origNights) {
          targetStop = { ...stop, checkin:shiftedCheckin, checkIn:shiftedCheckin, arrivalDate:shiftedCheckin,
            checkout, checkOut:checkout, departureDate:checkout, nights,
            hotel:{...stop.hotel, checkin:shiftedCheckin, checkIn:shiftedCheckin, checkout, checkOut:checkout} };
          const nextStops = stops.slice();
          nextStops[index] = targetStop;
          targetTour = { ...tour, stops: nextStops };
        }
      }
      const req = stopRequest(targetStop, index, targetTour, query, env, currency);
      if (!req.body) return;
      const key = JSON.stringify(req.body);
      if (options.rateCache.has(key)) return;
      const meta = { quoteSource: 'prefetched', stage: 'prefetch' };
      options.stayRetry?.sent(key);
      const pending = nuitee.postJson(RATE_URL, req.body, apiKey, { ...options, requestAccounting: { count: 0 }, timeoutMs: options.timeoutMs || RATE_TIMEOUT_MS })
        .then(reply => { meta.receivedAt = Date.now(); return reply; })
        .catch(error => { options.rateCache.delete(key); throw error; });
      pending.catch(() => {});
      RATE_CACHE_META.set(pending, meta);
      options.rateCache.set(key, pending);
      started++;
    });
    return started;
  } catch (_) { return 0; }
}

module.exports = {
  _hotelClass: { hostelClass, HOSTEL }, VERSION, FLAG, enabled, status, applyNuiteeLiveStays, prefetchNuiteeStays,
  OFFER_MAX_AGE_MS, portfolioHotelQuote, sameCachedHotelRequest,
  _internal: { ERROR_CLASSES, errorClass, stopRequest, chooseOffer, whitelabelUrl, checkoutUrl, upgradeHotels, meaningful, payAtHotel, priced, prefetchArrivalOffset } };

// Same room and link representation as the signed rate. No inherited property metadata.
function replacementHotel(row,stop,usdRate,domain,observedAt,options){
    const nights = Math.max(1, Math.round(row.stayWindow.nights || stop.nights || 1));
    // Trip total includes fees paid at the hotel; the Nuitee checkout shows `amount` only.
    const totalUsd = Math.round((row.offer.effectiveAmount ?? row.offer.amount) * usdRate);
    const payUsd = row.offer.payAtHotel ? Math.round(row.offer.payAtHotel.amount * usdRate) : 0;
    const nightlyPerRoomUsd = totalUsd / (nights * row.roomCount);
    const url = whitelabelUrl(domain, row.offer.hotelId, row.stayWindow.checkin, row.stayWindow.checkout, row.occupancies);
    if (!url) return null;
    const previous = {};
    const occupancy = {
      adults: row.occupancies.reduce((total, room) => total + room.adults, 0),
      children: row.occupancies.reduce((total, room) => total + (room.children?.length || 0), 0),
      rooms: row.roomCount
    };
    return {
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
        ...(options.requireRepairEvidence ? {
          feesVerified: true,
          rating: row.offer.rating ?? null,
          starRating: row.offer.starRating,
          verifiedOccupancy: occupancy,
          ...(row.offer.portfolioVerified && row.body ? {
            hotelId: row.offer.hotelId,
            requestMarket: { city: row.body.cityName, country: row.body.countryCode },
            verifiedRoomOccupancies: row.occupancies
          } : {})
        } : {}),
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
