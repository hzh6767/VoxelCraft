'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Script } = require('node:vm');
const { build } = require('../scripts/offline.cjs');

test('the offline page is deterministic and contains usable local resources', () => {
  const html = build();
  assert.equal(html, build());
  assert.doesNotMatch(html, /<script\s+src=|<link rel="stylesheet"/i);
  assert.match(html, /data:image\/svg\+xml;base64,/);
  assert.match(html, /Copyright 2010-2023 Three\.js Authors/);
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m => m[1]);
  assert.ok(scripts.length >= 16);
  for (const source of scripts) new Script(source);
  assert.match(scripts.at(-1), /global\.VoxelEngine\.ready/);
});
