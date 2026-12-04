'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { catalogue, preferenceFit, wantedThemes, effectiveStayLimits } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { records } = require('../../backend/data/grouped-city-foundation.json');
const { evidence } = require('../../backend/data/city-interest-evidence-003.json');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');

test('explicit PDX profile alias leaves Portland Maine distinct', () => {
  const rows = catalogue({codes:['PDX','PWM']});
  const pdx = rows.find(c=>c.code==='PDX'), pwm = rows.find(c=>c.code==='PWM');
  assert.equal(pdx.cityId,'portland-us-pdx');
  assert.equal(pdx.profileCityId,'portland-us');
  assert.equal(pdx.themes.beach,0);
  assert.equal(pwm.profileCityId,'portland-maine-us');
  assert.equal(pwm.themes.beach,1);
});
test('missing information is neutral and existing zero remains a low match', () => {
  assert.equal(preferenceFit({},['history']),1);
  assert.equal(preferenceFit({history:0},['history']),.85);
  assert.equal(preferenceFit({history:0},['history'],[{theme:'history'}]),.85);
  assert.equal(preferenceFit({},['history'],[{theme:'history'}]),1.05);
  assert.ok(Math.abs(preferenceFit({beach:5},['beach','history'])-1.075)<1e-10);
  assert.deepEqual(wantedThemes({themes:'history, history shopping'}),['history','shopping']);
});
test('pilot facts retain provenance and never become invented numeric scores', () => {
  const known = new Set([...records.map(c=>c.cityId), ...catalogue().map(c=>c.cityId)]);
  assert.equal(new Set(evidence.map(e=>e.cityId)).size,24);
  for(const fact of evidence) {
    assert.ok(known.has(fact.cityId));
    assert.equal(new URL(fact.sourceUrl).protocol,'https:');
    assert.equal(fact.confidence,'documented-place');
    assert.equal(Object.hasOwn(fact,'score'),false);
  }
  const rows = catalogue({wanted:['adventure']});
  assert.equal(rows.find(c=>c.code==='PDX').preferenceFit,1.05);
  assert.equal(rows.find(c=>c.code==='PWM').preferenceFit,1);
  assert.equal(rows.find(c=>c.code==='PDX').themes.adventure,undefined);
});
test('effective nights preserve registry fallback and do not change catalogue scope', () => {
  assert.deepEqual(effectiveStayLimits(),{minNights:2,maxNights:7});
  assert.deepEqual(effectiveStayLimits({minimumRecommendedNights:3,maximumRecommendedNights:18}),{minNights:3,maxNights:10});
  const foundation = new Map(records.map(c=>[c.cityId,c.multiCitySuitability]));
  const rows = catalogue();
  assert.equal(rows.length,443);
  assert.equal(rows.filter(c=>Object.keys(c.themes).length).length,443);
  const matched = rows.filter(c=>foundation.has(c.cityId));
  assert.equal(matched.length,442);
  for(const c of matched) {
    const f = foundation.get(c.cityId);
    assert.equal(c.minNights,f.recommendedMinNights,c.cityId);
    assert.equal(c.maxNights,f.recommendedMaxNights,c.cityId);
  }
});

test('a sourced interest can break an otherwise equal affordable ranking for each pilot theme', () => {
  const ranker = createRanker();
  for (const theme of ['history','adventure','family','shopping']) {
    const fact = evidence.find(item => item.theme === theme);
    const city = { countryCode: 'CA', hotelQuality: .6, attractiveness: .6, minNights: 2, maxNights: 6 };
    const make = code => ({key:code,start:'2027-01-05',cities:[code],p50Usd:800,planningUsd:900,pWithinLimit:.9,
      legs:[{stops:0,durationMinutes:120}],stays:[{city:code,nights:4}]});
    const fit = preferenceFit({},[theme],[fact]);
    const ctx = {limitUsd:1000,cities:new Map([['AAA',{...city,preferenceFit:1}],['ZZZ',{...city,preferenceFit:fit}]])};
    const [best, other] = ranker.rank([make('AAA'),make('ZZZ')],ctx);
    assert.equal(best.key,'ZZZ',theme);
    assert.equal(best.planningUsd,other.planningUsd);
  }
});
