'use strict';

// Same response fields as the accepted generated-tour portfolio. No provider access.
const bookingEvidence = require('../../backend/services/domain/pricing/booking-evidence');
const signingEnv = { BOOKING_EVIDENCE_SIGNING_KEY: 'offline-portfolio-browser-fixture' };

function verifyFixtureQuote(token) { return bookingEvidence.verify(token, signingEnv); }

function portfolioFixture([balanced, savings, adventure]) {
  const observedAt = new Date().toISOString();
  const roles = [
    ['balanced-experience', 'Balanced Experience', 1450.17, balanced],
    ['maximum-savings', 'Maximum Savings', 1194.31, savings],
    ['comfort-upgrade', 'Comfort Upgrade', 1630.62, balanced],
    ['maximum-adventure', 'Maximum Adventure', 1740.53, adventure]
  ];
  const tours = roles.map(([role, label, total, source]) => {
    const tour = structuredClone(source);
    const entered = 2600, protectedBudget = 2340;
    const difference = (a, b) => Number((a - b).toFixed(2));
    const proof = role === 'comfort-upgrade' ? {
      ok: true, priceDeltaDisplay: difference(total, 1450.17),
      originalVerifiedBaseline: { currency: 'CAD', exactTotal: 1450.17 },
      improvements: { ratingDelta: 1.2, gainedBreakfastStays: 1, gainedRefundableStays: 1 }
    } : role === 'maximum-adventure' ? {
      ok: true, priceDeltaDisplay: difference(total, 1450.17),
      expansion: { extraCities: 0, extraCountries: 1, extraUsefulNights: 0 }
    } : null;
    tour.displayBudget = { ...tour.displayBudget, currency: 'CAD', symbol: 'C$', totalBudget: entered,
      tripEstimate: Math.round(total), reserveAmount: 260, amountLeft: Math.round(protectedBudget - total) };
    const fare = 115.23;
    const legs = tour.legs;
    legs.forEach(leg => {
      leg.liveFareVerified = true;
      leg.providerDateEvidence = { ...leg.providerDateEvidence, sourceType: 'LIVE', providerCurrency: 'CAD',
        providerPartyTotalAmount: fare, observedAt };
      leg.cheapestOneWay = { ...leg.cheapestOneWay, observedAt };
    });
    tour.backendLegs = legs;
    tour.fareMap = { ...tour.fareMap, arrivalDatesVerified: true };
    tour.ignavLiveFares = { partial: false };
    const hotels = tour.cities.map((city, index) => {
      const amount = index === 0 ? difference(total, legs.length * fare + (tour.cities.length - 1) * 78) : 78;
      city.hotel = { ...city.hotel, name: role === 'comfort-upgrade' ? 'Comfort House' : city.hotel?.name,
        livePriceVerified: true, nuiteeHotelId: role + '-hotel-' + index,
        nuiteeLiveRate: { ...city.hotel?.nuiteeLiveRate, sourceType: 'LIVE', currency: 'CAD', amount, payAtHotelAmount: 0,
          totalUsd: Math.round(amount * 0.735), observedAt,
          checkin: city.hotel?.checkIn || city.arrivalDate || legs[index].departureDate,
          checkout: city.hotel?.checkOut || city.departureDate || legs[index + 1].departureDate } };
      return { room: Math.round(amount), mandatoryFees: 0 };
    });
    tour.displayBudget.lineItems = { exactTotal: total, flights: legs.map(() => Math.round(fare)), stays: hotels };
    tour.displayBudget.flightEstimate = legs.length * Math.round(fare);
    tour.displayBudget.accommodationEstimate = hotels.reduce((sum, row) => sum + row.room, 0);
    Object.assign(tour, { portfolioRole: role, tourRole: role, tourRoleLabel: label, portfolioOption: {
      role, label, exactTotalDisplay: total, enteredBudgetDisplay: entered, protectedBudgetDisplay: protectedBudget,
      plannedSpendingReserveDisplay: 260, remainingSpendingReserveDisplay: 260,
      additionalUnspentTripAllowanceDisplay: difference(protectedBudget, total),
      totalMoneyRemainingDisplay: difference(entered, total), spendingReserveUsedDisplay: 0,
      aboveProtectedBudgetDisplay: 0, aboveEnteredBudgetDisplay: 0, approvedAdditionalSpendingDisplay: 0,
      budgetStatus: 'within-budget', requiresBudgetFlexConsent: false, proof
    } });
    tour.bookingEvidence = bookingEvidence.issue(tour, signingEnv);
    return tour;
  });
  return { ok: true, poolMode: true, poolSize: 4, tours, tour: tours[0] };
}

module.exports = { portfolioFixture, verifyFixtureQuote };
