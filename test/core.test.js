'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findSecretRanges,
  isFileIncluded,
  matchesFilePattern,
  matchesKey,
  nextRevealedLines
} = require('../src/core');

test('click inside a secret reveals its line until the cursor leaves', () => {
  const secrets = [{ start: 8, end: 13 }];
  const clicked = nextRevealedLines(new Set(), [{ line: 0, offset: 13 }], secrets);
  assert.deepEqual([...clicked], [0]);
  assert.deepEqual([...nextRevealedLines(new Set(), [{ line: 0, offset: 2 }], secrets)], []);
  assert.deepEqual([...nextRevealedLines(new Set(), [{ line: 0, offset: 10 }], [])], []);
  assert.deepEqual([...nextRevealedLines(clicked, [{ line: 0, offset: 20 }], [])], [0]);
  assert.deepEqual([...nextRevealedLines(clicked, [{ line: 1, offset: 30 }], [])], []);
});

test('empty include list protects no files', () => {
  assert.equal(isFileIncluded('.env', []), false);
});

test('only matching files are included', () => {
  const includes = ['**/.env*', 'config/secrets.json'];
  assert.equal(isFileIncluded('.env', includes), true);
  assert.equal(isFileIncluded('apps/web/.env.local', includes), true);
  assert.equal(isFileIncluded('config/secrets.json', includes), true);
  assert.equal(isFileIncluded('config/public.json', includes), false);
  assert.equal(isFileIncluded('src/app.ts', includes), false);
});

test('exclude patterns always win', () => {
  assert.equal(
    isFileIncluded('fixtures/.env.example', ['**/.env*'], ['**/*.example']),
    false
  );
});

test('filename-only patterns match at any depth', () => {
  assert.equal(matchesFilePattern('apps/api/secrets.yaml', 'secrets.yaml'), true);
  assert.equal(matchesFilePattern('apps/api/public.yaml', 'secrets.yaml'), false);
});

test('key matching is case insensitive and wildcard aware', () => {
  assert.equal(matchesKey('database_password', ['*PASSWORD*']), true);
  assert.equal(matchesKey('PORT', ['*PASSWORD*']), false);
});

test('finds secret values without masking quotes, commas, or comments', () => {
  const text = [
    'API_KEY="alpha" # keep comment',
    'PORT=3000',
    '"accessToken": "beta",',
    'database_password: gamma // keep comment'
  ].join('\n');
  const ranges = findSecretRanges(text, ['*KEY*', '*TOKEN*', '*PASSWORD*']);
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), [
    'alpha',
    'beta',
    'gamma'
  ]);
});

test('excluded keys remain visible', () => {
  const text = 'PUBLIC_API_KEY=visible\nPRIVATE_API_KEY=hidden';
  const ranges = findSecretRanges(text, ['*KEY*'], ['PUBLIC*']);
  assert.deepEqual(ranges.map((range) => text.slice(range.start, range.end)), ['hidden']);
});
