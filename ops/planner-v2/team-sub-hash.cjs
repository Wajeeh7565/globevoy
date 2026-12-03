'use strict';
// Prints the PLANNER_V2_TEAM_SUBS entry (sha256 hex) for a team member's Cognito `sub`. Run locally; the sub is not
// stored anywhere. Usage: node ops/planner-v2/team-sub-hash.cjs <sub> [<sub> ...]
const { hashSub } = require('../../backend/services/domain/planner-v2/team-access');
const subs = process.argv.slice(2);
if (!subs.length) { console.error('usage: node ops/planner-v2/team-sub-hash.cjs <cognito-sub> [...]'); process.exit(1); }
console.log(subs.map(hashSub).join(','));
