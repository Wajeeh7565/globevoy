'use strict';
// Keeps hotel requests under a per-minute level. The supplier's own limit is per minute, differs by account and is not published.
// Returns how long to wait (ms) before starting work that may send `need` requests, given when earlier ones were sent.
function waitMs(sent, now, need, perMinute) {
  if (!(perMinute > 0)) return 0;
  const recent = sent.filter(t => t > now - 60000).sort((a, b) => a - b), over = recent.length + need - perMinute;
  if (over <= 0) return 0;
  // Work larger than the level itself waits until the minute is empty.
  return recent.length ? recent[Math.min(over, recent.length) - 1] + 60000 - now + 1 : 0;
}
module.exports = { waitMs };
