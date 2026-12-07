#!/usr/bin/env node
'use strict';
// GV-V54 Phase 2 task E: offline replay of the flight-quality (layover) rule against the Ignav live-fare cache.
// No provider request. Reads the LIVE#ignav rows of the fare-map table (each keeps up to 12 itineraries per leg, including
// the cheapest acceptable one, see keepForSelection) and reports, for each candidate setting, how many legs the rule would
// re-pick, how many would lose every acceptable itinerary, the price premium and the hours saved. Aggregates only: no
// itinerary, fare or booking field is printed or written.
//
//   node ops/evidence/layover-rule-replay.cjs [--table globevoy-fare-map] [--region us-east-2] [--out <file>]
//     [--variants 240:1,240:2,360:2,480:2,720:2]   (max connection minutes : max stops)
const fs = require('fs');
const R = require('../../backend/services/domain/live-fares/flight-quality-rule');

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] == null || argv[i + 1].startsWith('--') ? true : argv[++i];
  return o;
}

const quantile = (values, p) => {
  const b = [...values].sort((x, y) => x - y);
  return b.length ? Math.round(b[Math.min(b.length - 1, Math.floor(b.length * p))] * 10) / 10 : null;
};

// Pure: the replay of one variant over parsed cache results.
function replay(results, maxConnectionMin, maxStops) {
  const rule = R.layoverRule({ FARE_MAP_LAYOVER_RULE: 'on', FARE_MAP_MAX_CONNECTION_MIN: maxConnectionMin, FARE_MAP_MAX_STOPS: maxStops });
  const verdicts = {}, premium = [], saved = [];
  let repicked = 0, lost = 0;
  for (const r of results) {
    const verdict = R._internal.check(r.cheapest, rule);
    verdicts[verdict] = (verdicts[verdict] || 0) + 1;
    const out = R.applyRule(r, rule);
    if (!out.cheapest) { lost++; continue; }
    // Unchanged unless the cheapest broke the rule or a nonstop within the premium replaced it.
    if (verdict === 'ok' && out.cheapest.partyTotalAmount === r.cheapest.partyTotalAmount) continue;
    repicked++;
    premium.push((out.cheapest.partyTotalAmount / r.cheapest.partyTotalAmount - 1) * 100);
    saved.push(((Number(r.cheapest.durationMinutes) || 0) - (Number(out.cheapest.durationMinutes) || 0)) / 60);
  }
  return { maxConnectionMin, maxStops, legs: results.length, cheapestVerdicts: verdicts, repicked, lostLegs: lost,
    lostPct: results.length ? Math.round(lost / results.length * 1000) / 10 : null,
    premiumPct: { p50: quantile(premium, 0.5), p90: quantile(premium, 0.9) }, hoursSaved: { p50: quantile(saved, 0.5), p90: quantile(saved, 0.9) } };
}

async function main() {
  const a = args(process.argv.slice(2));
  const { DynamoDBClient, QueryCommand } = require('@aws-sdk/client-dynamodb');
  const client = new DynamoDBClient({ region: a.region || 'us-east-2' });
  const items = []; let key;
  do {
    const r = await client.send(new QueryCommand({ TableName: a.table || 'globevoy-fare-map', KeyConditionExpression: 'pk = :p',
      ExpressionAttributeValues: { ':p': { S: 'LIVE#ignav' } }, ExclusiveStartKey: key }));
    items.push(...(r.Items || [])); key = r.LastEvaluatedKey;
  } while (key);
  const results = items.map(i => { try { return JSON.parse(i.result.S); } catch (_) { return null; } }).filter(r => r && r.ok && r.cheapest);
  const saved = items.map(i => Number(i.savedAt?.N)).filter(Number.isFinite);
  const variants = String(a.variants || '240:1,240:2,360:2,480:2,720:2').split(',').map(v => v.split(':').map(Number));
  const report = { version: 'gv-v54p2-layover-replay-v1', generatedAt: new Date().toISOString(), cacheRows: items.length, usableLegs: results.length,
    savedFrom: saved.length ? new Date(Math.min(...saved)).toISOString() : null, savedTo: saved.length ? new Date(Math.max(...saved)).toISOString() : null,
    variants: variants.map(([m, s]) => replay(results, m, s)) };
  const text = JSON.stringify(report, null, 1);
  if (a.out) fs.writeFileSync(a.out, text + '\n'); else console.log(text);
}

if (require.main === module) main().catch(e => { console.error(e.name || 'Error', e.message); process.exit(1); });
module.exports = { replay };
