// Shared helper for the GV-PROVIDER-RESEARCH trial scripts: a SerpApi client with a hard request cap.
// Raw responses are written only under .cache/serpapi/ (git-ignored); never commit them.
import fs from 'node:fs';
import path from 'node:path';

export function parseArgs(argv = process.argv.slice(2)) {
  return Object.fromEntries(argv.reduce((out, a, i, all) => {
    if (a.startsWith('--')) out.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return out;
  }, []));
}

export const plusDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const bytes = b => b ? JSON.stringify(b).length : 0;
export const count = (rows, f) => rows.reduce((a, x) => { const k = f(x); a[k] = (a[k] || 0) + 1; return a; }, {});
export const median = values => { const v = values.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };

// A client that refuses the (max+1)th request. `dry` prints the requests and sends nothing.
export function serpApiClient({ key, max, dry, label }) {
  let sent = 0;
  const dir = path.join('.cache', 'serpapi', new Date().toISOString().replace(/[:.]/g, '-') + '-' + label);
  if (!dry) fs.mkdirSync(dir, { recursive: true });
  async function search(name, params) {
    if (sent >= max) throw new Error(`Limit of ${max} SerpApi requests reached.`);
    if (dry) { console.log(name, JSON.stringify(params)); return null; }
    sent++;
    const url = new URL('https://serpapi.com/search.json');
    for (const [k, v] of Object.entries({ ...params, api_key: key })) url.searchParams.set(k, String(v));
    const started = Date.now();
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    const ms = Date.now() - started;
    const { search_metadata: meta = {}, search_parameters, ...rest } = body;
    fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify({ params, status: res.status, ms, at: new Date(started).toISOString(),
      search_metadata: { status: meta.status, total_time_taken: meta.total_time_taken }, ...rest }, null, 2));
    return { ...body, _status: res.status, _ms: ms, _at: new Date(started).toISOString() };
  }
  return { search, dir, sent: () => sent };
}
