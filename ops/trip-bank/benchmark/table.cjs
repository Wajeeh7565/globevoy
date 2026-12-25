'use strict';
// The fare-map table of the benchmark: the recorded fare map for reading (a private snapshot) and an empty part for the trip bank,
// with the same operations and limits the product uses. mute(rule): writes to the parts for which rule(pk) is true are dropped, for measuring without teaching the bank.
const fs = require('node:fs'), zlib = require('node:zlib'), path = require('node:path');
function createTable({ snapshot = null, root }) {
  const rows = new Map(); let muted = () => false, broken = false; const count = { reads: 0, writes: 0, dropped: 0 };
  const body = snapshot ? JSON.parse(zlib.gunzipSync(fs.readFileSync(snapshot)).toString('utf8')) : {}, packed = body.packedDates || {}, days = body.dates || {}, out = new Map(), dates = require(path.join(root, 'backend/services/domain/fare-map/fare-map-dates'));
  for (const k of new Set([...Object.keys(packed), ...Object.keys(days)])) { const [pair, m] = k.split('|'), [from, to] = pair.split('>'), g = from + '|' + m; if (!out.has(g)) out.set(g, []); out.get(g).push(to); }
  const ttl = { N: '4102444800' }, N = v => ({ N: String(v) });
  const fares = (from, month, to) => { const k = from + '>' + to + '|' + month, r = days[k], p = packed[k]; return r?.length || p ? { pk: { S: `D#${from}#${month}` }, sk: { S: to }, d: { S: r?.length ? dates.pack(r) : p.d }, observedAt: { S: r?.[0]?.observedAt || p?.at || body.takenAt }, ttl } : null; };
  const learned = { pk: { S: 'MEM#hotel' }, sk: { S: 'ratios' } }; for (const [id, m] of body.memory || []) { learned['r_' + id] = N(m.ratio); learned['n_' + id] = N(m.n); learned['t_' + id] = N(m.at); if (m.c > 0) { learned['q_' + id] = N(m.q); learned['c_' + id] = N(m.c); } }
  const index = (body.priceIndex || []).map(({ ttlMs, collectedAt, ...x }) => ({ pk: { S: 'PI#city' }, sk: { S: x.cityId }, summary: { S: JSON.stringify(x) }, collectedAt: { S: collectedAt }, ttl: N(Math.floor(ttlMs / 1000)) }));
  const put = item => { if (muted(item.pk.S)) { count.dropped++; return; } count.writes++; const pk = item.pk.S; if (!rows.has(pk)) rows.set(pk, new Map()); rows.get(pk).set(item.sk.S, item); };
  const mine = pk => /^TB/.test(pk || '');
  const dynamo = { async send(c) {
    const i = c.input, q = i.ExpressionAttributeValues?.[':pk']?.S, key = i.Key; if (broken && (mine(q) || mine(key?.pk?.S))) throw Object.assign(Error('storage'), { name: 'ServiceUnavailable' });
    if (i.RequestItems) { for (const r of Object.values(i.RequestItems).flat()) { if (r.PutRequest) { if (mine(r.PutRequest.Item.pk.S)) put(r.PutRequest.Item); } else if (r.DeleteRequest) rows.get(r.DeleteRequest.Key.pk.S)?.delete(r.DeleteRequest.Key.sk.S); } return {}; }
    if (i.Item) { const old = rows.get(i.Item.pk.S)?.get(i.Item.sk.S); if (i.ConditionExpression && old && !(Number(old.until?.N || 0) < Number(i.ExpressionAttributeValues?.[':now']?.N || 0) || (i.ExpressionAttributeValues?.[':own'] && old.owner?.S === i.ExpressionAttributeValues[':own'].S))) throw Object.assign(Error('condition'), { name: 'ConditionalCheckFailedException' }); if (mine(i.Item.pk.S)) put(i.Item); return {}; }
    if (q) { count.reads++; if (q === 'PI#city') return { Items: index }; if (q.startsWith('D#')) { const [, o, m] = q.split('#'); return { Items: (out.get(o + '|' + m) || []).map(to => fares(o, m, to)).filter(Boolean) }; } return { Items: [...(rows.get(q)?.values() || [])] }; }
    if (key) { count.reads++; if (key.pk.S === 'MEM#hotel') return { Item: learned }; if (key.pk.S.startsWith('D#')) { const [, o, m] = key.pk.S.split('#'); return { Item: fares(o, m, key.sk.S) || undefined }; } return { Item: rows.get(key.pk.S)?.get(key.sk.S) }; }
    return {}; } };
  return { dynamo, rows, count, body, mute: rule => { muted = rule || (() => false); }, fail: v => { broken = v; }, readRoutes: async (o, m) => body.partitions?.[o + '|' + m] || [] };
}
module.exports = { createTable };
