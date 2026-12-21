import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureProblem, titleFromCapture, titleFromTranscript, titleProblem } from './titles.ts';

test('a capture becomes a title without surrounding whitespace', () => {
  assert.equal(titleFromCapture('  Buy oat milk \n'), 'Buy oat milk');
});

test('blank titles and captures are refused', () => {
  assert.notEqual(titleProblem('   '), null);
  assert.notEqual(captureProblem('\n'), null);
  assert.equal(titleProblem('Call Sam'), null);
});

test('a transcript becomes a title on one line, unless nothing was heard', () => {
  assert.equal(titleFromTranscript(' Book the ferry.\n Then pay the invoice. '), 'Book the ferry. Then pay the invoice.');
  assert.equal(titleFromTranscript(''), null);
  assert.equal(titleFromTranscript(' ... \n'), null);
  assert.equal(titleFromTranscript('Café 2'), 'Café 2');
});
