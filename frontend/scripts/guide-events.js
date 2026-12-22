// Only fixed guide slugs cross pages. No search data, IDs or outbound URLs.
(() => {
  const paths = new Set(['trips-from-toronto-under-1500','multi-city-europe-trip-planner','where-can-i-travel-on-my-budget']);
  const guide = document.body.dataset.guide;
  const key = 'gv-guide-source';
  const consent = () => window.GlobevoyConsent?.get() === 'granted' && window.__gvGa4Loaded;
  function send(event, source) {
    try {
      if (consent() && paths.has(source)) window.gtag?.('event','seo_'+event,{
        guide:source, page_location:location.origin+location.pathname, page_referrer:''
      });
    } catch { /* Never interrupt a search or referral. */ }
  }
  document.addEventListener('click', e => {
    const link=e.target.closest?.('a');
    if(!link) return;
    if(link.origin===location.origin && link.pathname!==location.pathname) send('guide_clicked',link.pathname.slice(1));
    if(link.hasAttribute('data-idea')) send('destination_clicked',guide);
  },true);
  try {
    if(document.querySelector('#search')){
      sessionStorage.removeItem(key);
      if(guide) {
        send('landing_view',guide);
        document.addEventListener('gv-search-ready',()=>{
          if(!consent())return;
          send('search_started',guide);
          try { sessionStorage.setItem(key,guide); } catch {}
        },{once:true});
      }
      return;
    }
    const source=sessionStorage.getItem(key);
    if(!paths.has(source)||!consent())return;
    const ref=new URL(document.referrer);
    if(ref.origin!==location.origin||!['/'+source,'/results.html','/multi-city-trip.html','/booking.html'].includes(ref.pathname))return;
    const results=document.getElementById('results');
    if(results){
      const check=()=>{
        if(results.hidden||!results.querySelector('#option-tabs [role="tab"]'))return;
        observer.disconnect();
        send('results_loaded',source);
      };
      const observer=new MutationObserver(check);
      observer.observe(results,{attributes:true,attributeFilter:['hidden'],childList:true,subtree:true});
      check();
    }
    document.addEventListener('click',e=>{
      if(e.target.closest?.('.gvb2-item a[target="_blank"][href^="https://"]'))send('booking_referral',source);
    },true);
  } catch { /* Restricted storage or missing referrer. */ }
})();
