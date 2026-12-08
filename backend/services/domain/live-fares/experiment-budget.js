'use strict';
// GV-QUALITY-V55: Enforceable aggregate spending guard for bounded multi-search team/smoke experiments.
// Keeps test-cohort spending strictly bounded and separately attributed without modifying production-wide quotas.
// Fails closed before dispatching a new search or provider send once remaining aggregate headroom is exhausted.

function positiveInt(v, fallback) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function createExperimentBudget({
  experimentId = 'unnamed-experiment',
  maxIgnav = 40,
  maxNuitee = 16,
  maxTotal = null,
  minSearchReserveIgnav = 2,
  minSearchReserveNuitee = 1,
} = {}) {
  const caps = {
    ignav: positiveInt(maxIgnav, 40),
    nuitee: positiveInt(maxNuitee, 16),
    total: maxTotal == null ? positiveInt(maxIgnav, 40) + positiveInt(maxNuitee, 16) : positiveInt(maxTotal, 56),
  };
  const used = { ignav: 0, nuitee: 0, total: 0 };
  const blocked = { searches: 0, ignav: 0, nuitee: 0 };
  const searches = [];

  const remaining = () => ({
    ignav: Math.max(0, caps.ignav - used.ignav),
    nuitee: Math.max(0, caps.nuitee - used.nuitee),
    total: Math.max(0, caps.total - used.total),
  });

  // Pre-dispatch check BEFORE starting the next search in an experiment cohort.
  function canStartSearch({ expectedIgnav = minSearchReserveIgnav, expectedNuitee = minSearchReserveNuitee } = {}) {
    const rem = remaining();
    const needI = positiveInt(expectedIgnav, minSearchReserveIgnav);
    const needN = positiveInt(expectedNuitee, minSearchReserveNuitee);
    if (rem.ignav < needI) {
      blocked.searches++;
      return { ok: false, reason: 'experiment-ignav-allowance-exhausted', remaining: rem };
    }
    if (rem.nuitee < needN) {
      blocked.searches++;
      return { ok: false, reason: 'experiment-nuitee-allowance-exhausted', remaining: rem };
    }
    if (rem.total < needI + needN) {
      blocked.searches++;
      return { ok: false, reason: 'experiment-total-allowance-exhausted', remaining: rem };
    }
    return { ok: true, remaining: rem };
  }

  // Atomic pre-send reservation enforced BEFORE each provider HTTP request.
  function reserveSend(provider, searchTag = null) {
    const p = provider === 'ignav' || provider === 'nuitee' ? provider : null;
    if (!p) return { ok: false, reason: 'experiment-unknown-provider' };
    if (used[p] + 1 > caps[p] || used.total + 1 > caps.total) {
      blocked[p]++;
      return { ok: false, reason: 'experiment-aggregate-budget-exhausted', provider: p, remaining: remaining() };
    }
    used[p]++;
    used.total++;
    if (searchTag) {
      let row = searches.find(s => s.tag === searchTag);
      if (!row) { row = { tag: searchTag, ignav: 0, nuitee: 0, total: 0 }; searches.push(row); }
      row[p]++;
      row.total++;
    }
    return { ok: true, remaining: remaining() };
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
        if (res?.blocked) {
          // Underlying session blocked before sending -> refund aggregate reservation.
          if (provider === 'ignav' || provider === 'nuitee') {
            used[provider] = Math.max(0, used[provider] - 1);
            used.total = Math.max(0, used.total - 1);
            const row = searchTag ? searches.find(s => s.tag === searchTag) : null;
            if (row) { row[provider] = Math.max(0, row[provider] - 1); row.total = Math.max(0, row.total - 1); }
          }
        }
        return res;
      }
    };
  }

  function summary() {
    return {
      experimentId,
      caps: { ...caps },
      used: { ...used },
      remaining: remaining(),
      blocked: { ...blocked },
      searches: searches.map(s => ({ ...s })),
    };
  }

  return { canStartSearch, reserveSend, wrapVerification, remaining, summary };
}

module.exports = { createExperimentBudget };
