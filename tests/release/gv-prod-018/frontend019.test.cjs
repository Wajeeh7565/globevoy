const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const frontend=__dirname+'/../../../frontend/';
const read=k=>fs.readFileSync(frontend+k,'utf8');
test('019 staged presentation uses production navigation and no guest card locks',()=>{
 const js=read('scripts/results.js');
 assert.match(js,/S\.tripDetailsUrl\(tour, search\)/);
 assert.doesNotMatch(js,/is-locked|data-locked/);
 assert.match(js,/s3-tab-facts/);
 for(const page of ['index','about','results','sign-in','multi-city-trip','booking','privacy','terms']){
   const html=read('pages/'+page+'.html');
   for(const link of ['instagram.com/globevoy','tiktok.com/@globevoy','linkedin.com/company/globevoy/'])assert.ok(html.includes(link),page+' '+link);
   assert.doesNotMatch(html,/guest-stage\.js|guest-results\.js|staging\.dy4/);
 }
});
for(const mode of ['member','expired','changed account','over budget']){
 test('019 save summary only after member revalidation / '+mode,async()=>{
  let sent=0,payload;
  const notice={classList:{add(){},remove(){}}},button={after(){}};
  const apiBaseUrl='https://example.invalid';
  const window={
    GlobevoyTripSearch:{viewer:()=> 'local'},
    GLOBEVOY_CONFIG:{apiBaseUrl},
    GLOBEVOY_ENVIRONMENT_POLICY:{resolve:()=>({accountsEnabled:true,environment:'production',apiBaseUrl})},
    GlobevoyAuth705B:{reverifySession:async()=>({user:{sub:mode==='changed account'?'other':'local'},accessToken:'fixture'})}
  };
  vm.runInNewContext(read('scripts/summary-save.js'),{window,crypto,AbortSignal,location:{origin:apiBaseUrl},document:{getElementById:()=>notice},
    fetch:async (url,init)=>{
     sent++;payload=JSON.parse(init.body);
     return {status:201,json:async()=>({ok:true,trip:{tripId:'ok',tripSnapshot:payload.tripSnapshot}})};
    }});
  const trip={bookingEvidence:'never-saved',cities:[{city:'Montreal',nights:3}],displayBudget:{currency:'CAD',totalBudget:1000,reserveAmount:100,tripEstimate:mode==='over budget'?901:800}};
  let live=true;
  window.GVSummarySave(button,trip,{origin:'Toronto (YYZ)',currency:'CAD',adults:1,budget:1000},'local',()=>live);
  if(mode==='expired')live=false;
  await button.onclick();await button.onclick();
  assert.equal(sent,mode==='member'?1:0);
  if(sent){assert.equal(button.textContent,'Saved');assert.ok(payload.priceSnapshot.requiresRevalidation);assert.doesNotMatch(JSON.stringify(payload),/never-saved|fixture/)}
 });
}
