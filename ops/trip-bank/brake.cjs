#!/usr/bin/env node
'use strict';
// GV-TRIP-BANK-PROD-002: emergency stop and state of the trip bank. Uses your own AWS sign-in (AWS CLI) and touches one row.
//
//   node ops/trip-bank/brake.cjs status            how the bank is doing: counts only, reads only
//   node ops/trip-bank/brake.cjs on  --by <name>   stop: every search is V55 alone within a minute, and the checker asks nobody
//   node ops/trip-bank/brake.cjs off --by <name>   start again
//   optional: --table globevoy-fare-map --region us-east-2
//
// The website reads the row at most once a minute, so "on" works without a release and without a change of settings.
const { execFileSync } = require('node:child_process'), path = require('node:path');
const M = require(path.join(__dirname, '../../backend/services/domain/trip-bank/memory')), { resolveOrigin } = require(path.join(__dirname, '../../backend/services/domain/opportunities/opportunity-world'));

// The memory module's own commands, sent through the AWS CLI, so this tool needs no SDK and no stored key.
const OPERATIONS = { QueryCommand: 'query', GetItemCommand: 'get-item', BatchWriteItemCommand: 'batch-write-item' };
function cliTable({ region, run = args => execFileSync('aws', args, { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, AWS_PAGER: '', AWS_MAX_ATTEMPTS: '1' } }) }) {
  return { async send(c) { const op = OPERATIONS[c.constructor.name]; if (!op) throw Error('not allowed: ' + c.constructor.name); const out = run(['dynamodb', op, '--region', region, '--output', 'json', '--no-paginate', '--cli-input-json', JSON.stringify(c.input)]); return out.trim() ? JSON.parse(out) : {}; } };
}

async function status(options, now = Date.now()) {
  const home = resolveOrigin('Toronto (YYZ)').homeCode, days = M.recentDays(now), [brake, run, trips, legs, pages] = await Promise.all([M.readOne('TBCTRL', 'BRAKE', options), M.readOne('TBCTRL', 'RUN#' + home, options),
    Promise.all(days.map(d => M.readDay(`TBPASS#${home}#${d}`, options))), Promise.all(days.map(d => M.readDay('TBLEG#' + d, options))), M.pages(options, 2)]);
  const good = trips.flat().map(r => r.v).filter(v => Array.isArray(v?.l) && Math.min(...v.l.map(l => l[6])) + M.HOLD_MS > now), lands = v => new Set(v.c.map(id => id.slice(-2))).size, day = M.lastDay(pages, now);
  return { brake: brake?.v?.on === true ? { on: true, by: brake.v.by, since: new Date(brake.at - 3650 * M.DAY).toISOString() } : { on: false },
    trips: { ready: good.length, combinations: new Set(good.map(v => v.c.slice().sort().join('+'))).size, multiCity: good.filter(v => v.c.length > 1).length, multiCountry: good.filter(v => lands(v) > 1).length, forTwo: good.filter(v => v.a === 2).length, cities: new Set(good.flatMap(v => v.c)).size },
    flightPrices: legs.flat().length, lastDay: { ...day, healthy: M.healthy(pages, now) }, checker: run ? { day: run.v.day, runs: run.v.runs, flights: run.v.flights, stays: run.v.stays, checked: run.v.checked, passed: run.v.passed } : null };
}

async function main(argv = process.argv.slice(2), { dynamo, log = x => console.log(x), now = Date.now } = {}) {
  const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; }, what = argv[0], by = String(opt('--by', '') || '').trim();
  if (!['on', 'off', 'status'].includes(what)) throw Error('Say on, off or status.');
  const table = opt('--table', 'globevoy-fare-map'), region = opt('--region', 'us-east-2'); if (!/^[a-zA-Z0-9_.-]{3,255}$/.test(table) || !/^[a-z]{2}-[a-z]+-\d$/.test(region)) throw Error('Unusable table or region name.');
  const options = { env: { FARE_MAP_TABLE: table }, dynamo: dynamo || cliTable({ region }), clock: now };
  if (what !== 'status') {
    if (!/^[\p{L} .'-]{2,40}$/u.test(by)) throw Error('Add --by <name>.');
    await M.setBrake(what === 'on', { by, at: new Date(now()).toISOString() }, options);
    const back = await M.readOne('TBCTRL', 'BRAKE', options); if ((back?.v?.on === true) !== (what === 'on')) throw Error('The row does not read back. Remove FARE_MAP_TRIP_BANK from the Lambda settings instead.');
    log(what === 'on' ? 'Stopped. Within a minute every search is V55 alone, and the checker asks nobody.' : 'Started again. Searches use the trip bank within a minute.');
  }
  const s = await status(options, now()); log(JSON.stringify(s, null, 2)); return s;
}

if (require.main === module) main().catch(e => { console.error('Not done: ' + String(e.message).split('\n')[0]); process.exit(1); });
module.exports = { main, status, cliTable };
