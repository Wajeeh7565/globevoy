// Optional controls for production quotes. Recommended owns the active trip and its original CTA.
window.GVChoices = function ({result, search, valid, get, all, update}) {
  const S=window.GlobevoyTripSearch, $=s=>document.querySelector(s);
  const extra=result.supplement, key=S.cacheKey(search,S.isMember());
  const text=(tag,content,cls='')=>{
    const n=document.createElement(tag);
    n.className=cls; n.textContent=content; return n;
  };
  const btn=(label,fn)=>{
    const n=text('button',label,'gv-action'); n.type='button'; n.onclick=fn; return n;
  };
  const money=n=>new Intl.NumberFormat('en-CA',{style:'currency',currency:search.currency}).format(n)+' '+search.currency;
  const signed=async (path,body)=>{
    if(!valid())throw Error();
    const base=String(window.GLOBEVOY_CONFIG?.apiBaseUrl||'').replace(/\/+$/,'');
    const res=await fetch(base+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(path==='stay-selection'?10000:88000)});
    if(!res.ok)throw Error();
    const {ok,tour}=await res.json();
    const proof=ok && await window.GlobevoyJourneyQuote.readVerifiedQuote(tour);
    if(!valid()||!proof||proof.quote.displayBudget.amountLeft<0)throw Error();
    return {tour:{...tour,displayBudget:proof.quote.displayBudget},proof};
  };
  const data=t=>extra.hotels?.find(x=>x && x.tourId===t.tour.tourId);
  const current=(t,h)=>t.selection || h.rows.map(()=>0);
  let busy=false;
  function compare(t,h,i){
    if(!valid()||get()!==t||busy)return;
    const dialog=document.createElement('dialog');
    const choices=current(t,h), selected=h.rows[i][choices[i]], city=t.tour.stops[i];
    const status=text('p',''); status.role='status';
    dialog.className='gv-stays';
    dialog.setAttribute('aria-label','Compare hotels');
    dialog.append(btn('Close',()=>dialog.close()),text('h2','Hotels in '+city.city),
      text('p',city.arrivalDate+' – '+city.departureDate+' · '+search.adults+' adult'+(search.adults===1?'':'s')+
        ' · '+t.tour.passengerPricing.rooms+' room(s)'),
      text('p','Whole stay, including reported mandatory fees. Confirm the room and final price with the partner.'),status);
    h.rows[i].forEach((stay,j)=>{
      const diff=(stay.amount-selected.amount)/100;
      const label=j===choices[i]?'Current hotel':j===0?'Original hotel':stay.rating>selected.rating && selected.rating>0?'Higher rating':diff<0?'Lower price':diff>0?'Higher price':'Same price';
      const row=text('section','');
      row.append(text('small',label),text('h3',stay.name),
        text('p',[stay.room,stay.board,stay.rating?'Rating '+stay.rating:'',stay.fees?money(stay.fees/100)+' due at property':''].filter(Boolean).join(' · ')),
        text('strong',money(stay.amount/100)+(diff?' ('+(diff>0?'+':'−')+money(Math.abs(diff))+')':'')));
      if(j!==choices[i]){
        const b=t.tour.displayBudget;
        if(b.lineItems.exactTotal+diff>b.usableTripBudget+0.00001) row.append(text('p','Above your trip allowance'));
        else row.append(btn(j===0?'Back to original':'Choose hotel',async()=>{
          if(busy||get()!==t||!valid())return;
          const next=choices.slice(); next[i]=j;
          busy=true; status.textContent='Checking your quote…';
          try {
            if(h.until<=Date.now())throw Error();
            const {tour,proof}=await signed('stay-selection',{token:h.token,choice:next});
            if(!dialog.open||get()!==t||!valid()||tour.tourId!==t.tour.tourId||proof.expiresAt<=Date.now())return;
            const index=all().indexOf(t);
            const saved=JSON.parse(sessionStorage.getItem(key)||'null');
            if(saved?.at!==result.at||saved.trips[index]?.tour?.bookingEvidence!==t.tour.bookingEvidence)throw Error();
            saved.trips[index]={...saved.trips[index],tour,selection:next};
            sessionStorage.setItem(key,JSON.stringify(saved));
            t.selection=next;
            dialog.close();
            update(t,tour,proof);
            document.querySelectorAll('.gv-change')[i]?.focus({preventScroll:true});
          } catch (_) {
            status.textContent='The change could not be verified or saved. Your previous choice is unchanged.';
            status.scrollIntoView({block:'nearest'});
          } finally {busy=false;}
        }));
      }
      dialog.append(row);
    });
    document.body.append(dialog);
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
  }
  function buttons(){
    const t=get(),h=data(t);
    if(!valid()||!h||t.verifiedUntil<=Date.now()||h.until<=Date.now())return;
    t.view.cities.forEach((c,i)=>{
      const foot=document.getElementById('card-'+c.id)?.querySelector('.jfoot');
      if(!foot||h.rows[i]?.length<2||foot.parentNode.querySelector('.gv-change'))return;
      const b=btn('Change hotel',()=>compare(t,h,i)); b.classList.add('gv-change');
      foot.before(b);
      setTimeout(()=>b.remove(),Math.max(0,Math.min(h.until,t.verifiedUntil)-Date.now()));
    });
  }
  const x=extra.explore;
  if(x?.ideas?.length){
    const gallery=text('section','','gv-gallery'), nav=text('div','','gv-switch'), main=$('#results');
    const results=text('div','','gv-ideas'), check=new Map(), maps=[];
    const show=on=>{
      gallery.hidden=!on; main.hidden=on;
      document.body.classList.toggle('gv-exploring',on);
      rec.setAttribute('aria-pressed',String(!on));more.setAttribute('aria-pressed',String(on));
      if(on) draw();
      else window.dispatchEvent(new Event('resize'));
    };
    const rec=btn('Recommended',()=>show(false)), more=btn('Explore more destinations',()=>show(true));
    rec.setAttribute('aria-pressed','true');more.setAttribute('aria-pressed','false');
    nav.append(rec,more);gallery.hidden=true;
    const filter=document.createElement('select');
    filter.setAttribute('aria-label','Trip type');
    ['All trips','Single city','Multi-city'].forEach((s,i)=>filter.add(new Option(s,String(i))));
    filter.onchange=()=>{offset=0;draw()};
    let offset=0;
    const tools=text('div','','gv-switch');
    tools.append(filter,btn('Shuffle',()=>{offset++;draw()}));
    gallery.append(text('h2','Explore more destinations'),text('p','Estimates for your party. Flights, arrival dates and hotel availability are checked only when you ask.'),tools,results);
    main.before(nav,gallery);
    const pending=new Set();
    let geography;
    const visible=new IntersectionObserver(items=>{
      for(const item of items){
        if(!item.isIntersecting)continue;
        const box=item.target;
        visible.unobserve(box);
        if(!box.isConnected)continue;
        const m=box.map;
        m.invalidateSize();
        geography ||= fetch('./assets/map/countries.geo.json').then(r=>r.json());
        geography.then(land=>{
          if(!box.isConnected)return;
          const layer=L.geoJSON(land,{interactive:false,style:{color:'#b4c5b7',weight:0.5,fillColor:'#f3f1e6',fillOpacity:1}}).addTo(m);
          layer.bringToBack();
          m.attributionControl.addAttribution('© Natural Earth');
        }).catch(()=>{});
      }
    });
    function control(row,idea){
      row.replaceChildren();
      const q=check.get(idea.key);
      if(q?.proof?.expiresAt>Date.now()){
        row.append(text('strong','Checked price · '+money(q.proof.quote.displayBudget.lineItems.exactTotal)),
          btn('View trip & book',()=>{
            if(valid()&&q.proof.expiresAt>Date.now())location.assign(S.tripDetailsUrl(q.tour,search));
            else control(row,idea);
          }));
        setTimeout(()=>{if(row.isConnected)control(row,idea)},q.proof.expiresAt-Date.now()+1);
        return;
      }
      if(q===false)row.append(text('p','We couldn’t verify this itinerary. Your recommended trips are still available.'));
      if(x.until<=Date.now()){row.append(text('p','Search again for current prices.'));return;}
      if(pending.has(idea.key)){row.append(text('p','Checking availability…'));return;}
      row.append(btn('Check live prices',async()=>{
        if(pending.has(idea.key)||!valid())return;
        pending.add(idea.key);control(row,idea);
        try { check.set(idea.key,await signed('explore-selection',{token:x.token,key:idea.key})); }
        catch(_){check.set(idea.key,false)}
        finally{
          pending.delete(idea.key);
          const out=document.getElementById('gv-price-'+idea.key);
          if(out&&valid())control(out,idea);
        }
      }));
    }
    function draw(){
      visible.disconnect(); maps.splice(0).forEach(m=>m.remove()); results.replaceChildren();
      let prefs={};
      try {prefs=JSON.parse(sessionStorage.getItem('globevoy.explore.preferences:'+S.viewer()))||{}}catch(_){}
      const score=i=>i.interests.filter(v=>prefs.experiences?.includes(v)).length;
      for(const multi of [true,false]){
        if(filter.value===(multi?'1':'2'))continue;
        const list=x.ideas.filter(i=>(i.stops.length>1)===multi).sort((a,b)=>score(b)-score(a));
        for(let n=0;n<list.length;n++){
          const idea=list[(n+offset)%list.length];
          const card=text('article',''), route=[idea.origin,...idea.stops,idea.origin];
          const points=route.map(c=>[c.lat,c.lng]);
          card.append(text('h3',idea.stops.map(c=>c.city).join(' → ')),text('p',route.map(c=>c.city||c.code).join(' → ')));
          results.append(card);
          if(window.L&&points.every(p=>p.every(Number.isFinite))){
            const box=text('div','','gv-mini');card.append(box);
            try {
              const m=L.map(box,{scrollWheelZoom:false,zoomControl:false,dragging:false,keyboard:false,touchZoom:false});
              maps.push(m);
              box.map=m;visible.observe(box);
              const line=L.polyline(points,{color:'#00696d'}).addTo(m);
              points.forEach(p=>L.circleMarker(p,{radius:4,color:'#e95921'}).addTo(m));
              m.fitBounds(line.getBounds(),{padding:[10,10],maxZoom:6});
            }catch(_){box.hidden=true}
          }
          card.append(text('p','Depart '+idea.dates[0]));
          for(const c of idea.stops)card.append(text('p',[c.city,c.country,c.nights+' night(s)',(c.from||'Arrival pending')+' – '+c.to].filter(Boolean).join(' · ')));
          const out=text('div','');out.id='gv-price-'+idea.key;out.role='status';
          card.append(text('strong','Estimate · '+money(idea.estimate)),out);
          control(out,idea);
        }
      }
      if(!results.children.length)results.append(text('p','No matching routes in this search.'));
    }
    document.addEventListener('globevoy:preferences-changed',()=>{if(!gallery.hidden)draw()});
  }
  return {buttons};
};
