import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMentionedPeople } from '../shared/mentions.js';

const participants = [
  { id: 'owner', name: 'Alice' },
  { id: 'member-1', name: 'Alice Smith' },
  { id: 'member-2', name: 'Bob' },
];

test('matches mentions case-insensitively and prefers longer names', () => {
  assert.deepEqual(findMentionedPeople('Hey @alice smith and @BOB!', participants), [
    { id: 'member-1', name: 'Alice Smith' },
    { id: 'member-2', name: 'Bob' },
  ]);
  assert.deepEqual(findMentionedPeople('Ping @alice, please check.', participants), [
    { id: 'owner', name: 'Alice' },
  ]);
});

test('ignores email addresses and partial word matches', () => {
  assert.deepEqual(findMentionedPeople('Mail me at test@alice.com or @bobby', participants), []);
});

test('deduplicates repeated mentions', () => {
  assert.deepEqual(findMentionedPeople('@bob and again @Bob', participants), [
    { id: 'member-2', name: 'Bob' },
  ]);
});

test('handles Unicode word boundaries and equivalent spellings', () => {
  const person = { id: 'member-3', name: 'Éva' };
  assert.deepEqual(findMentionedPeople('@E\u0301va!', [person]), [person]);
  assert.deepEqual(findMentionedPeople('𐐀@éva and @éva𐐀 and @éva\u0301', [person]), []);
});

test('uses exact spelling when multiple participants share a case-insensitive name', () => {
  const names = [{ id: 'owner', name: 'Sam' }, { id: 'member-1', name: 'SAM' }];
  assert.deepEqual(findMentionedPeople('@SAM', names), [names[1]]);
  assert.deepEqual(findMentionedPeople('@sam', names), []);
});
