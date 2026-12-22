import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import source from '../../ops/frontend/source-layout.cjs';
import {readPageLayout} from '../../ops/frontend/page-layout.mjs';
import {writeClassicSeo,verifySeo,publicPages} from '../../ops/frontend/seo.mjs';
import {guides} from '../../ops/frontend/guides.mjs';

test('external redirects preserve route inputs and never match internal document resolution',()=>{
 const rules=JSON.parse(fs.readFileSync('docs/releases/seo-2026-12-21-rules.json'));
 assert.equal(rules.at(-1).status,'404-200');
 for(const name of ['index',...guides.map(g=>g.slug)]){
  const query='?origin=Toronto&budget=1500&currency=CAD&adults=2&ref=a%2Bb&utm_source=x#form';
  const u=new URL('http://www.globevoy.com/'+name+'.html'+query);
  u.protocol='https:';
  for(const rule of rules.filter(r=>r.status==='301')){
   if(u.origin===rule.source)u.host=new URL(rule.target).host;
   if(u.pathname===rule.source)u.pathname=rule.target;
  }
  assert.equal(u.href,'https://globevoy.com/'+(name==='index'?'':name)+query);
  assert(!rules.some(r=>r.source===u.pathname));
 }
});
test('guide graph, accessible brand links, user-only search and package guard',()=>{
 const out=fs.mkdtempSync(path.join(os.tmpdir(),'gv-seo-'));
 try{
  source.copyFrontendSource(out);
  writeClassicSeo(out,readPageLayout().publicPageSources);
  verifySeo(out);
  assert.equal(publicPages.size,7);
  const read=n=>fs.readFileSync(path.join(out,n),'utf8');
  for(const file of fs.readdirSync(out).filter(n=>n.endsWith('.html'))){
   const html=read(file);
   for(const logo of html.matchAll(/<img [^>]*globevoy-(?:logo|mark)[^>]*>/g)){
    assert.match(html.slice(0,logo.index),/<a [^>]*href="\/"[^>]*aria-label="GlobeVoy home"[^>]*>$|<a [^>]*aria-label="GlobeVoy home"[^>]*href="\/"[^>]*>$/);
   }
  }
  for(const g of guides){
   const html=read(g.slug+'.html');
   assert.ok(read('index.html').includes('href="/'+g.slug+'"'));
   assert.equal(html.split('<h1>').length,2);
   assert.ok(html.includes(g.heading));
   assert.equal(html.split('id="search"').length,2);
   assert.ok(html.includes('value="'+g.budget+'"'));
   assert(!html.includes('results.html?'));
   for(const other of guides.filter(x=>x!==g))assert(html.includes('href="/'+other.slug+'"'));
  }
  fs.writeFileSync(path.join(out,'index.html'),read('index.html').replace('canonical','broken'));
  assert.throws(()=>verifySeo(out),/canonical/);
 }finally{fs.rmSync(out,{recursive:true,force:true})}
});

test('guide anchors do not double count, consent gates events and attribution',async()=>{
 const {runInNewContext}=await import('node:vm');
 for(const allowed of [true,false]){
  const events=[],listeners={},store=new Map(),guide=guides[0].slug;
  const location={origin:'https://globevoy.com',pathname:'/'+guide};
  const document={body:{dataset:{guide}},addEventListener:(name,f)=>listeners[name]=f,querySelector:()=>true};
  const window={GlobevoyConsent:{get:()=>allowed?'granted':'denied'},__gvGa4Loaded:true,gtag:(_,event,data)=>events.push([event,data])};
  runInNewContext(fs.readFileSync('frontend/scripts/guide-events.js','utf8'),{document,location,window,
   sessionStorage:{setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}});
  for(const pathname of [location.pathname,'/'+guides[1].slug]){
   listeners.click({target:{closest:()=>({origin:location.origin,pathname,hasAttribute:()=>pathname===location.pathname})}});
  }
  listeners['gv-search-ready']();
  assert.deepEqual(events.map(e=>e[0]),allowed?['seo_landing_view','seo_destination_clicked','seo_guide_clicked','seo_search_started']:[]);
  assert.equal(store.size,allowed?1:0);
  for(const [,data] of events)assert.deepEqual(Object.keys(data),['guide','page_location','page_referrer']);
 }
});
