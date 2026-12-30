'use strict';
// GV-EXPLORE-HOTELS-001: whole Explore More clicks with the real product code on the invented world of ops/trip-bank/benchmark, a clock
// that moves by itself and no supplier. The same search and the same card, with chosen hotel answers.
const {test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const ROOT=path.resolve(__dirname,'../..'),B=path.join(ROOT,'ops/trip-bank/benchmark/'),folder=fs.mkdtempSync(path.join(os.tmpdir(),'gv-explore-')),START=Date.parse('2026-12-14T00:00:00Z');
require(B+'clock.cjs').install(START);
require(B+'example-world.cjs').write(folder,{places:['lisbon-pt','porto-pt','madrid-es','paris-fr','budapest-hu','krakow-pl','mexico-city-mx','cancun-mx']});
const site=require(B+'site.cjs').createSite({root:ROOT,world:folder+'/world.json.gz',snapshot:folder+'/main4.json.gz',settings:folder+'/settings.json',seed:1,start:START,planNow:Date.parse('2026-12-25T00:00:00Z'),flags:{FARE_MAP_TRIP_BANK:'on'}});
after(()=>{site.restore();fs.rmSync(folder,{recursive:true,force:true});});
const NAMES=['EXPLORE_HOTEL_RECOVERY','EXPLORE_HOTEL_MARGIN','EXPLORE_HOTEL_ALTERNATIVES'],set=(...on)=>{for(const n of NAMES)delete process.env[n];for(const n of on)process.env['EXPLORE_HOTEL_'+n]='on';};
// plan(n): what hotel request n of this click gets: an answer after so many ms (above 12 s: too late), 'none' for no room, or 'dear'.
const answer=site.world.answer,stay=site.world.stay;
function hotels(plan){let n=0,last;site.world.answer=provider=>{if(provider!=='hotels')return {ms:3500,lost:false};last=plan(++n);return {ms:typeof last==='number'?last:2000,lost:false};};
 site.world.stay=(...a)=>last==='none'?null:last==='dear'?40*stay(...a):stay(...a);}
const quiet=()=>{site.world.answer=answer;site.world.stay=stay;};
let search,card;
test('a card that passes its check',async()=>{
 set();hotels(()=>2000);search=(await site.search({month:'2027-02',budget:3000,adults:1,visitor:'v1'})).result;
 for(const idea of search.supplement.explore.ideas){set('RECOVERY');const r=await site.click(search,idea);if(r.ok&&r.stays===idea.stops.length){card=idea;break;}}
 assert.ok(card);
});
const click=async(plan,...on)=>{set(...on);hotels(plan);try{return await site.click(search,card);}finally{quiet();set();}};
test('hotels are asked with the flights: sooner, and no request more',async()=>{
 const now=await click(()=>8000),then=await click(()=>8000,'RECOVERY');assert.deepEqual([now.ok,then.ok],[true,true]);assert.ok(then.ms<now.ms,then.ms+' '+now.ms);assert.equal(then.stays,now.stays);assert.equal(then.total,now.total);
});
test('one hotel answer that never comes: a failed card today, a priced one with one request more',async()=>{
 const plan=n=>n===1?60000:3000,now=await click(plan),then=await click(plan,'RECOVERY');assert.deepEqual([now.ok,now.why],[false,'timeout']);assert.equal(then.ok,true);assert.equal(then.stays,card.stops.length+1);
});
test('no answer at all ends in time, as a timeout, with at most two requests per stay',async()=>{
 const r=await click(()=>60000,'RECOVERY');assert.deepEqual([r.ok,r.why],[false,'timeout']);assert.ok(r.ms<=21500,r.ms);assert.ok(r.stays<=2*card.stops.length);
});
test('no room is final: not asked again',async()=>{const r=await click(()=>'none','RECOVERY');assert.deepEqual([r.why,r.stays],['hotel',card.stops.length]);});
test('over budget is final: not asked again, and the second click asks nobody',async()=>{
 const plan=()=>'dear',r=await click(plan,'RECOVERY');assert.deepEqual([r.ok,r.why,r.stays],[false,'budget',card.stops.length]);
 const again=await click(plan,'RECOVERY');assert.deepEqual([again.why,again.stays,again.flights],['budget',0,0]);
});
test('a normal search is the same with every setting on, apart from the Explore cards',async()=>{
 const q={month:'2027-03',budget:2500,adults:1,visitor:'v2'},at=()=>site.sent.length,one=async(...on)=>{site.table.rows.clear();require(ROOT+'/backend/services/domain/trip-bank/memory')._internal.reset();site.clock.jump(site.clock.now()+3600000);set(...on);hotels(()=>2000);const n=at(),r=await site.search(q);quiet();set();return [r.out.trips.map(t=>[t.c,t.d,t.n]),at()-n,r.out.checks.map(c=>c.c)];};
 assert.deepEqual(await one('RECOVERY','MARGIN','ALTERNATIVES'),await one());
});
