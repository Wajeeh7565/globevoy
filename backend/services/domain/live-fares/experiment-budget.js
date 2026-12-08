'use strict';
// GV-QUALITY-V55-R2: Enforceable aggregate spending guard for bounded multi-search team/smoke experiments.
// Keeps test-cohort spending strictly bounded and separately attributed without modifying production-wide quotas
// or requiring new AWS infrastructure / IAM permissions.
//
// Supports:
//   - In-process enforcement (default) for single-process runs.
//   - Atomic file-backed cross-invocation persistence (`ledgerPath`) using temp-file + fsync + rename so
//     separate sequential invocations / Node processes share enforceable Ignav, Nuitee, and combined caps.
//   - Direct integration in generated-tour.js at both search dispatch (canStartSearch) and provider
//     reservation (wrapVerification -> beginSend), failing closed before any HTTP request is sent.

const fs = require('node:fs');
const path = require('node:path');

function positiveInt(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function writeAtomicJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  const fd = fs.openSync(tmp, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

function createExperimentBudget({
  experimentId = 'unnamed-experiment',
  maxIgnav = 40,
  maxNuitee = 16,
  maxTotal = null,
  minSearchReserveIgnav = 2,
  minSearchReserveNuitee = 1,
  ledgerPath = null
} = {}) {
  const caps = {
    ignav: positiveInt(maxIgnav, 40),
    nuitee: positiveInt(maxNuitee, 16),
    total: maxTotal == null ? positiveInt(maxIgnav, 40) + positiveInt(maxNuitee, 16) : positiveInt(maxTotal, 56),
  };

  function defaultState() {
    return {
      experimentId,
      caps: { ...caps },
      used: { ignav: 0, nuitee: 0, total: 0 },
      blocked: { searches: 0, ignav: 0, nuitee: 0 },
      searches: []
    };
  }

  let memState = defaultState();

  function readState() {
    if (!ledgerPath) return memState;
    if (!fs.existsSync(ledgerPath)) return memState;
    try {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.used) {
        // Keep the strictest caps between caller and persisted ledger so a second invocation cannot raise caps.
        const effCaps = {
          ignav: Math.min(caps.ignav, positiveInt(parsed.caps?.ignav, caps.ignav)),
          nuitee: Math.min(caps.nuitee, positiveInt(parsed.caps?.nuitee, caps.nuitee)),
          total: Math.min(caps.total, positiveInt(parsed.caps?.total, caps.total))
        };
        memState = {
          experimentId: parsed.experimentId || experimentId,
          caps: effCaps,
          used: {
            ignav: positiveInt(parsed.used.ignav, 0),
            nuitee: positiveInt(parsed.used.nuitee, 0),
            total: positiveInt(parsed.used.total, 0)
          },
          blocked: {
            searches: positiveInt(parsed.blocked?.searches, 0),
            ignav: positiveInt(parsed.blocked?.ignav, 0),
            nuitee: positiveInt(parsed.blocked?.nuitee, 0)
          },
          searches: Array.isArray(parsed.searches) ? parsed.searches.map(s => ({ ...s })) : []
        };
      }
      return memState;
    } catch (_) {
      // Fail closed on corrupt ledger: treat as exhausted rather than silently resetting to 0!
      return {
        ...memState,
        used: { ignav: caps.ignav, nuitee: caps.nuitee, total: caps.total },
        corruptLedger: true
      };
    }
  }

  function saveState(st) {
    memState = st;
    if (ledgerPath) {
      writeAtomicJson(ledgerPath, { ...st, updatedAt: new Date().toISOString() });
    }
  }

  function remainingOf(st) {
    return {
      ignav: Math.max(0, st.caps.ignav - st.used.ignav),
      nuitee: Math.max(0, st.caps.nuitee - st.used.nuitee),
      total: Math.max(0, st.caps.total - st.used.total)
    };
  }

  const remaining = () => remainingOf(readState());

  // Pre-dispatch check BEFORE starting the next search in an experiment cohort.
  function canStartSearch({ expectedIgnav = minSearchReserveIgnav, expectedNuitee = minSearchReserveNuitee } = {}) {
    const st = readState();
    const rem = remainingOf(st);
    if (st.corruptLedger) return { ok: false, reason: 'experiment-ledger-unreadable', remaining: rem };
    const needI = positiveInt(expectedIgnav, minSearchReserveIgnav);
    const needN = positiveInt(expectedNuitee, minSearchReserveNuitee);
    if (rem.ignav < needI) {
      st.blocked.searches++;
      saveState(st);
      return { ok: false, reason: 'experiment-ignav-allowance-exhausted', remaining: rem };
    }
    if (rem.nuitee < needN) {
      st.blocked.searches++;
      saveState(st);
      return { ok: false, reason: 'experiment-nuitee-allowance-exhausted', remaining: rem };
    }
    if (rem.total < needI + needN) {
      st.blocked.searches++;
      saveState(st);
      return { ok: false, reason: 'experiment-total-allowance-exhausted', remaining: rem };
    }
    return { ok: true, remaining: rem };
  }

  // Atomic pre-send reservation enforced BEFORE each provider HTTP request.
  function reserveSend(provider, searchTag = null) {
    const p = provider === 'ignav' || provider === 'nuitee' ? provider : null;
    if (!p) return { ok: false, reason: 'experiment-unknown-provider' };
    const st = readState();
    if (st.corruptLedger) return { ok: false, reason: 'experiment-ledger-unreadable', provider: p, remaining: remainingOf(st) };
    if (st.used[p] + 1 > st.caps[p] || st.used.total + 1 > st.caps.total) {
      st.blocked[p]++;
      saveState(st);
      return { ok: false, reason: 'experiment-aggregate-budget-exhausted', provider: p, remaining: remainingOf(st) };
    }
    st.used[p]++;
    st.used.total++;
    if (searchTag) {
      let row = st.searches.find(s => s.tag === searchTag);
      if (!row) { row = { tag: searchTag, ignav: 0, nuitee: 0, total: 0 }; st.searches.push(row); }
      row[p]++;
      row.total++;
    }
    saveState(st);
    return { ok: true, remaining: remainingOf(st) };
  }

  function refundSend(provider, searchTag = null) {
    if (provider !== 'ignav' && provider !== 'nuitee') return;
    const st = readState();
    if (st.corruptLedger) return;
    st.used[provider] = Math.max(0, st.used[provider] - 1);
    st.used.total = Math.max(0, st.used.total - 1);
    const row = searchTag ? st.searches.find(s => s.tag === searchTag) : null;
    if (row) {
      row[provider] = Math.max(0, row[provider] - 1);
      row.total = Math.max(0, row.total - 1);
    }
    saveState(st);
  }

  // Wrap an existing verification session so every beginSend() is also gated by the aggregate cohort cap.
  function wrapVerification(verification, searchTag = null) {
    if (!verification || typeof verification.beginSend !== 'function') return verification;
    return {
      ...verification,
      beginSend(provider) {
        const check = reserveSend(provider, searchTag);
        if (!check.ok) return { blocked: check.reason };
        const res = verification.beginSend(provider);
        if (res?.blocked) refundSend(provider, searchTag);
        return res;
      }
    };
  }

  function summary() {
    const st = readState();
    return {
      experimentId: st.experimentId,
      scope: ledgerPath ? 'file-backed-cross-invocation' : 'in-process',
      caps: { ...st.caps },
      used: { ...st.used },
      remaining: remainingOf(st),
      blocked: { ...st.blocked },
      searches: st.searches.map(s => ({ ...s })),
    };
  }

  return { canStartSearch, reserveSend, refundSend, wrapVerification, remaining, summary };
}

module.exports = { createExperimentBudget };
