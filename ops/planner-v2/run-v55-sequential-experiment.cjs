'use strict';

// Operator-side only. Keep the ledger on one filesystem and use the same path on resume.
// The exclusive lock is deliberately left on a crash: confirm the worker stopped before clearing it.
const fs = require('node:fs');
const path = require('node:path');
const { createExperimentBudget } = require('../../backend/services/domain/live-fares/experiment-budget');

async function runSequentialExperiment({ ledgerPath, experimentId, caps, initialize = false, cases, servingOptions }) {
  if (!ledgerPath || !experimentId || !Array.isArray(cases) || !cases.length ||
      !['maxIgnav', 'maxNuitee', 'maxTotal'].every(k => Number.isSafeInteger(caps?.[k]) && caps[k] >= 0)) {
    throw new Error('A ledger, experiment ID, all three caps and the ordered case list are required');
  }
  const file = path.resolve(ledgerPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Resolve the parent to avoid accidentally acquiring separate locks through aliased directory paths.
  const ledger = path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
  const lock = ledger + '.lock';
  const fd = fs.openSync(lock, 'wx');
  try {
    if (fs.existsSync(ledger) && !fs.lstatSync(ledger).isFile()) throw new Error('Experiment ledger must be a regular file');
    const budget = createExperimentBudget({ ...caps, ledgerPath: ledger, experimentId, requireExistingLedger: true });
    if (initialize) budget.initializeLedger();
    if (budget.summary().corruptLedger) throw new Error('Experiment ledger missing, invalid, or exhausted by a reduced cap');
    const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
    const results = [];
    for (const entry of cases) {
      if (!entry?.id || !entry.query || !entry.options?.plannerV2Team) throw new Error('Trusted team cases are required');
      results.push(await getGeneratedTour(entry.query, {
        ...servingOptions, ...entry.options,
        experimentBudget: budget, experimentSearchTag: entry.id,
        experimentSearchReserve: { expectedIgnav: 0, expectedNuitee: 0 }
      }));
    }
    return { results, budget: budget.summary() };
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

module.exports = { runSequentialExperiment };
