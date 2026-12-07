'use strict';
// GV-V54: fare-map reads must share one DynamoDB client per instance. A client per call leaked keep-alive connections
// until the Lambda instance ran out of file descriptors (EMFILE).
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

test('fare-map-store and fare-map-dates reuse one DynamoDB client per region', () => {
  let created = 0;
  class DynamoDBClient { constructor(config) { created++; this.config = config; } async send() { return {}; } }
  const realLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === '@aws-sdk/client-dynamodb') return { DynamoDBClient, GetItemCommand: class { constructor(i) { this.input = i; } } };
    return realLoad.call(this, request, ...rest);
  };
  try {
    const storePath = require.resolve('../../backend/services/domain/fare-map/fare-map-store');
    delete require.cache[storePath];
    const store = require(storePath);
    const a = store._internal.client(), b = store._internal.client({ env: {} });
    for (let i = 0; i < 50; i++) store._internal.client();
    assert.equal(a, b);
    assert.equal(created, 1);
    const injected = { send: async () => ({}) };
    assert.equal(store._internal.client({ dynamo: injected }), injected);
    assert.equal(created, 1);
  } finally { Module._load = realLoad; }
});
