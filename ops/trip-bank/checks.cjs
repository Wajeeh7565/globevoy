'use strict';
// The questions themselves live in backend/services/domain/trip-bank/supplier-checks.js, shared with the daily job.
const fs = require('node:fs'), path = require('node:path');
const root = process.env.GV_ROOT || path.resolve(__dirname, '../..');
module.exports = { ...require(path.join(root, 'backend/services/domain/trip-bank/supplier-checks')), settings: file => JSON.parse(fs.readFileSync(file, 'utf8')) };
