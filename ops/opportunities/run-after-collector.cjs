#!/usr/bin/env node
'use strict';
// An exit of zero lets the unrelated Travelpayouts systemd pass complete.
console.log(JSON.stringify({ component: 'opportunity-builder', event: 'skipped', reason: 'hotel-compliance-containment' }));
