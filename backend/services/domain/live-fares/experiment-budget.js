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
  ledgerPath = null,
  requireExistingLedger = false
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
  const isCount = value => Number.isSafeInteger(value) && value >= 0;
  const validCounts = counts => counts && ['ignav', 'nuitee', 'total'].every(p => isCount(counts[p]));
  const consistentCounts = counts => validCounts(counts) && counts.ignav + counts.nuitee === counts.total;

  function readState() {
    if (!ledgerPath) return memState;
    try {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      const tags = new Set();
      const attributed = { ignav: 0, nuitee: 0, total: 0 };
      if (parsed?.experimentId !== experimentId || !validCounts(parsed.caps) || !consistentCounts(parsed.used) ||
          !isCount(parsed.blocked?.searches) || !isCount(parsed.blocked?.ignav) || !isCount(parsed.blocked?.nuitee) ||
          !Array.isArray(parsed.searches)) throw new Error('Invalid experiment ledger');
      for (const row of parsed.searches) {
        if (typeof row?.tag !== 'string' || !row.tag || tags.has(row.tag) || !consistentCounts(row)) {
          throw new Error('Invalid experiment attribution');
        }
        tags.add(row.tag);
        for (const p of Object.keys(attributed)) attributed[p] += row[p];
      }
      for (const p of Object.keys(attributed)) {
        if (attributed[p] > parsed.used[p] || parsed.used[p] > parsed.caps[p]) throw new Error('Invalid experiment counter');
      }
      const effCaps = Object.fromEntries(Object.keys(caps).map(p => [p, Math.min(caps[p], parsed.caps[p])]));
      if (Object.keys(caps).some(p => parsed.used[p] > effCaps[p])) throw new Error('Experiment exceeds reduced cap');
      memState = { ...parsed, caps: effCaps };
      return memState;
    } catch (error) {
      if (error.code === 'ENOENT' && !requireExistingLedger && !memState.used.total) return memState;
      return { ...memState, used: { ...caps }, corruptLedger: true };
    }
  }

  function saveState(st) {
    if (ledgerPath) writeAtomicJson(ledgerPath, { ...st, updatedAt: new Date().toISOString() });
    memState = st;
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
      ...(typeof verification.reserveSend === 'function' ? {
        reserveSend(provider) {
          const permit = verification.reserveSend(provider);
          if (permit.blocked) return permit;
          let check;
          try { check = reserveSend(provider, searchTag); }
          catch (error) { permit.release(); throw error; }
          if (!check.ok) { permit.release(); return { blocked: check.reason }; }
          return {
            release() {
              if (permit.release()) refundSend(provider, searchTag);
            },
            dispatch() {
              const send = permit.dispatch();
              if (send.blocked === 'verification-deadline') refundSend(provider, searchTag);
              return send;
            }
          };
        }
      } : {}),
      beginSend(provider) {
        const stopped = verification.stopReason?.();
        if (verification.signal?.aborted || stopped) return { blocked: stopped || 'verification-deadline' };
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
      corruptLedger: st.corruptLedger === true,
      scope: ledgerPath ? 'file-backed-cross-invocation' : 'in-process',
      caps: { ...st.caps },
      used: { ...st.used },
      remaining: remainingOf(st),
      blocked: { ...st.blocked },
      searches: st.searches.map(s => ({ ...s })),
    };
  }

  function initializeLedger() {
    if (!ledgerPath || fs.existsSync(ledgerPath)) throw new Error('Experiment ledger already exists or has no path');
    saveState(defaultState());
  }

  return { initializeLedger, canStartSearch, reserveSend, refundSend, wrapVerification, remaining, summary };
}

module.exports = { createExperimentBudget };
