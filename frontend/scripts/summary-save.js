(() => {
'use strict';
function accountSnapshot(tour, search, key) {
  const b = tour.displayBudget;
  if (!tour.bookingEvidence ||
      b.currency !== search.currency || b.totalBudget !== search.budget ||
      !Number.isFinite(b.totalBudget) || !Number.isFinite(b.reserveAmount) ||
      !Number.isFinite(b.tripEstimate) || b.tripEstimate <= 0 ||
      b.tripEstimate > b.totalBudget - b.reserveAmount || b.reserveAmount < b.totalBudget/10) throw Error('stale');
  const cities = tour.cities.map((c,i) => ({
    city:c.city, country:c.country, code:c.code, nights:c.nights,
    arrivalDate:c.hotel?.checkIn, departureDate:c.hotel?.checkOut, hotelName:c.hotel?.name, room:c.hotel?.nuiteeLiveRate?.roomName
  }));
  return {
    name:cities.map(c => c.city).join(' → ').slice(0,120),
    status:'planned',
    tripSnapshot:{
      schemaVersion:1, kind:cities.length>1 ? 'multi' : 'single',
      clientSaveKey:key, origin:search.origin, cities, city:cities[0].city,
      country:cities[0].country, nights:tour.totalNights, travellers:search.adults+(search.children||0),
      rooms:tour.passengerPricing?.rooms||1, currency:b.currency, snapshotMode:'summary', savedByVersion:'GV-PROD-019', partyBudget:b.totalBudget
    },
    priceSnapshot:{tripEstimate:b.tripEstimate, currency:b.currency, snapshotOnly:true, requiresRevalidation:true}
  };
}

const saving = new WeakSet(), saved = new WeakSet();
window.GVSummarySave = function(button,trip,search,owner,available,onSaved) {
  const auth=window.GlobevoyAuth705B;
  const policy=window.GLOBEVOY_ENVIRONMENT_POLICY?.resolve(location.origin);
  const notice=document.getElementById('portfolio-save-status');
  if(!auth || !notice || !policy?.accountsEnabled || policy.environment!=='production' ||
     policy.apiBaseUrl!==window.GLOBEVOY_CONFIG.apiBaseUrl || !owner || !available())return;
  const current=()=>available() && window.GlobevoyTripSearch.viewer()===owner;
  const amount = trip.displayBudget;
  button.hidden=false;

  notice.classList.remove('sr-only');
  notice.classList.add('estimate-note');
  button.after(notice);
  button.disabled=saving.has(trip)||saved.has(amount);
  button.textContent=saved.has(amount)?'Saved':'Save this trip';
  notice.textContent='Save an itinerary summary. Prices can change.';
  button.onclick=async () => {
    if (!current() || saved.has(amount) || saving.has(trip) || trip.displayBudget!==amount) return;
    saving.add(trip);
    button.disabled=true;
    try {
      const session=await auth.reverifySession();
      if (!current() || trip.displayBudget!==amount || session?.user?.sub!==owner || !session.accessToken) throw Error();
      const payload=accountSnapshot(trip,search,crypto.randomUUID());
      const response=await fetch(policy.apiBaseUrl+'/api/saved-trips',{
        method:'POST',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',
        signal:AbortSignal.timeout(9000),body:JSON.stringify(payload),
        headers:{Authorization:'Bearer '+session.accessToken,'Content-Type':'application/json'}
      });
      const result=await response.json();
      if(response.status!==201 || !result.ok || !result.trip?.tripId ||
         result.trip.tripSnapshot?.clientSaveKey!==payload.tripSnapshot.clientSaveKey) throw Error();
      saved.add(amount); if(current())onSaved?.();
      if(current() && trip.displayBudget===amount){
        button.textContent='Saved';
        notice.textContent='Saved to your account. Check prices again before booking.';
      }
    } catch {
      if(current() && trip.displayBudget===amount) notice.textContent='Save unconfirmed. Check Saved Trips before trying again.';
    } finally {
      saving.delete(trip);
      if(current() && button.textContent!=='Saved')button.disabled=false;
    }
  };
};
})();
