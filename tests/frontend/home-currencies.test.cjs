'use strict';
// The homepage once lost every currency but CAD. Choosing New York then left the box blank and searched in CAD.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'../../frontend',f),'utf8');
const listed=read('pages/index.html').match(/<select id="currency">(.*?)<\/select>/s)[1].match(/[A-Z]{3}/g);
const supported=read('scripts/trip-search.js').match(/const CURRENCIES = \[(.*?)\]/)[1].match(/[A-Z]{3}/g);
test('the homepage offers every currency a search supports, CAD first',()=>{
  assert.deepEqual(listed,supported);
  assert.equal(listed[0],'CAD');
});
test('the budget label does not name one currency',()=>{
  const label=read('pages/index.html').match(/<label for="budget">(.*?)<\/label>/)[1];
  assert.ok(!listed.some(currency=>label.includes(currency)),label);
});
test('departure cities suggest a currency the homepage offers',()=>{
  const window={};require('node:vm').runInNewContext(read('runtime/supported-origins.js'),{window});
  const O=Object.values(window).find(x=>x?.currencyFor);
  for(const [city,currency] of [['Toronto','CAD'],['New York','USD'],['London','GBP'],['Paris','EUR'],['Sydney','AUD']]){
    const found=O.matching(city)[0];assert.equal(O.currencyFor(found),currency,city);assert.ok(listed.includes(currency));
  }
});
