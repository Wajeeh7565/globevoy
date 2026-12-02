'use client';

import type { JsonObject, SavedTrip } from '@/lib/contracts';
import { getSavedTrip } from '@/lib/api';

const VERSION = 'GV-BOOK-706A';
const SAVED_TRIPS_VERSION = 'GV-ACCOUNT-705C';
const HANDOFF_PREFIX = 'gv.account.booking.route.706a.';
const HANDOFF_TTL_MS = 15 * 60 * 1000;
const MULTI_STORAGE = 'globevoy.multi.route.v2';
const MULTI_SNAPSHOT_PREFIX = 'globevoy.generated.route.v2.';
const SINGLE_STORAGE = 'gv-selected-offer';

function clean(value: unknown): string { return String(value == null ? '' : value).trim(); }
function number(value: unknown, fallback = 0): number { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : fallback; }
function validTripId(value: unknown): boolean { return /^[A-Za-z0-9_-]{8,80}$/.test(clean(value)); }
function isRecord(value: unknown): value is JsonObject { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function records(value: unknown): JsonObject[] { return Array.isArray(value) ? value.filter(isRecord) : []; }

const routeFields = new Set(['tourId','city','cityId','id','name','code','airportCode','country','countryCode','lat','lon','latitude','longitude',
  'nights','totalNights','checkIn','checkOut','arrivalDate','departureDate','returnDate','canonicalDepartureDate','canonicalReturnDate',
  'from','to','origin','cities','stops','legs','backendLegs','itineraryDatePlan','mode','transportType','tourRole','fareMapRole']);
export function routeOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(routeOnly);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => routeFields.has(key)).map(([key, child]) => [key, routeOnly(child)]));
}
function priceMetadata(trip: SavedTrip): JsonObject {
  return { currency: clean(trip.priceSnapshot?.currency), capturedAt: clean(trip.priceSnapshot?.capturedAt), requiresRevalidation: true };
}
function accountTourForBooking(trip: SavedTrip): JsonObject | null {
  const tour = routeOnly(trip.tripSnapshot.tour);
  if (!isRecord(tour) || !records(tour.cities).length) return null;
  tour.savedAccountContext706A = {
    version: VERSION, tripId: clean(trip.tripId), capturedAt: clean(trip.priceSnapshot?.capturedAt || trip.updatedAt || trip.createdAt),
    snapshotOnly: true, requiresRevalidation: true
  };
  return tour;
}

function singleOfferForBooking(trip: SavedTrip): JsonObject | null {
  const snapshot = trip.tripSnapshot;
  if (snapshot.kind !== 'single' || !clean(snapshot.city)) return null;
  return {
    city: clean(snapshot.city),
    country: clean(snapshot.country),
    code: clean(snapshot.code).toUpperCase(),
    nights: Math.max(1, number(snapshot.nights, 1)),
    _accountTrip706A: clean(trip.tripId),
    _accountSnapshotOnly706A: true
  };
}

function sameOriginSourceQuery(sourceUrl?: string): URLSearchParams {
  try {
    const url = new URL(clean(sourceUrl), window.location.origin);
    return url.origin === window.location.origin ? url.searchParams : new URLSearchParams();
  } catch {
    return new URLSearchParams();
  }
}

function bookingUrlForTrip(trip: SavedTrip): string {
  const snapshot = trip.tripSnapshot;
  const price = trip.priceSnapshot || { currency: 'CAD' };
  const params = new URLSearchParams({ accountTrip: clean(trip.tripId), accountSnapshot: '1' });
  if (snapshot.kind === 'multi') {
    params.set('multi', 'true');
    return `/booking.html?${params.toString()}`;
  }
  if (snapshot.kind !== 'single') return '';
  const source = sameOriginSourceQuery(snapshot.sourceUrl);
  params.set('multi', 'false');
  params.set('origin', clean(snapshot.origin));
  params.set('city', clean(snapshot.city));
  params.set('country', clean(snapshot.country));
  params.set('destinationCode', clean(snapshot.code).toUpperCase());
  params.set('passengers', String(Math.max(1, number(snapshot.travellers, 1))));
  params.set('currency', clean(price.currency || snapshot.currency || 'CAD').toUpperCase());
  params.set('budget', String(number(price.totalBudget, 0)));
  ['departureDate', 'returnDate', 'adults', 'children', 'infants', 'rooms'].forEach((key) => {
    const value = clean(source.get(key));
    if (value) params.set(key, value);
  });
  return `/booking.html?${params.toString()}`;
}

function buildBookingHandoff(trip: SavedTrip): JsonObject {
  if (!validTripId(trip.tripId)) throw new Error('invalid-trip-id');
  const createdAt = Date.now();
  if (trip.tripSnapshot.kind === 'multi') {
    const tour = accountTourForBooking(trip);
    if (!tour) throw new Error('saved-multi-route-unavailable');
    return {
      version: VERSION,
      tripId: clean(trip.tripId),
      kind: 'multi',
      createdAt,
      expiresAt: createdAt + HANDOFF_TTL_MS,
      tour,
      priceSnapshot: priceMetadata(trip)
    };
  }
  const offer = singleOfferForBooking(trip);
  if (!offer) throw new Error('saved-single-route-unavailable');
  return {
    version: VERSION,
    tripId: clean(trip.tripId),
    kind: 'single',
    createdAt,
    expiresAt: createdAt + HANDOFF_TTL_MS,
    offer,
    priceSnapshot: priceMetadata(trip)
  };
}

export function openSavedTrip(trip: SavedTrip): boolean {
  const snapshot = trip.tripSnapshot;
  if (snapshot.kind === 'single' && snapshot.offer) {
    window.sessionStorage.setItem(SINGLE_STORAGE, JSON.stringify(singleOfferForBooking(trip)));
  }
  if (snapshot.kind === 'multi' && snapshot.tour) {
    window.sessionStorage.setItem(MULTI_STORAGE, JSON.stringify(routeOnly(snapshot.tour)));
    if (snapshot.snapshotId) {
      window.localStorage.setItem(`${MULTI_SNAPSHOT_PREFIX}${snapshot.snapshotId}`, JSON.stringify({
        version: SAVED_TRIPS_VERSION,
        savedAt: new Date().toISOString(),
        tour: routeOnly(snapshot.tour)
      }));
    }
  }
  try {
    const url = new URL(clean(snapshot.sourceUrl), window.location.origin);
    if (url.origin !== window.location.origin) return false;
    const name = url.pathname.split('/').pop() || '';
    if (!['trip.html', 'multicity-visualizer.html', 'multi-city-trip.html'].includes(name)) return false;
    window.location.assign(`/${name}${url.search}`);
    return true;
  } catch {
    return false;
  }
}

export async function continueSavedTripToBooking(accessToken: string, tripId: string): Promise<void> {
  const id = clean(tripId);
  if (!validTripId(id)) throw new Error('invalid-trip-id');
  // 706A trust boundary: always re-fetch the exact owner-private record immediately before handoff.
  const trip = await getSavedTrip(accessToken, id);
  if (!trip || clean(trip.tripId) !== id) throw new Error('saved-trip-not-found');
  const handoff = buildBookingHandoff(trip);
  window.sessionStorage.setItem(`${HANDOFF_PREFIX}${id}`, JSON.stringify(handoff));
  const path = bookingUrlForTrip(trip);
  if (!path) throw new Error('booking-route-unavailable');
  window.location.assign(path);
}

export const SAVED_TRIP_HANDOFF_CONTRACT = Object.freeze({
  version: VERSION,
  handoffPrefix: HANDOFF_PREFIX,
  handoffTtlMs: HANDOFF_TTL_MS,
  freshOwnerPrivateGetRequired: true,
  snapshotOnly: true,
  requiresRevalidation: true
});
