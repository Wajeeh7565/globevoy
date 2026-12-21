// Explicit low-cardinality fields only. Never include page queries, tokens or referral URLs.
(() => {
  const events = new Set(['explore_view','explore_shuffle','explore_filter','explore_open',
    'explore_success','explore_failure','explore_itinerary','booking_referral']);
  const reasons = new Set(['flight','hotel','budget','changed','invalid','timeout','service',
    'schedule','capacity','expired','unconfirmed','priced']);
  window.gvMeasure = (event, multi, reason, ms) => {
    try {
      if (!events.has(event) || window.GlobevoyConsent?.get() !== 'granted' || !window.__gvGa4Loaded) return;
      const params={page_location:location.origin+location.pathname,page_referrer:''};
      if (typeof multi==='boolean') params.trip_type=multi?'multi':'single';
      if (reasons.has(reason)) params[event==='booking_referral'?'partner_type':'outcome']=reason;
      if (Number.isFinite(ms)) params.duration_ms=Math.max(0,Math.round(ms));
      window.gtag?.('event',event,params);
    } catch { /* Analytics must never prevent navigation. */ }
  };
  document.addEventListener('click', e => {
    const link=e.target.closest?.('.gvb2-item a[target="_blank"][href]');
    if(link && link.protocol==='https:') window.gvMeasure('booking_referral',undefined,link.closest('.stay')?'hotel':'flight');
    if(e.target.closest?.('.total-link[href="#trip-budget"]')){
      const details=document.getElementById('trip-budget');
      if(details)details.open=true;
    }
  },true);
})();
