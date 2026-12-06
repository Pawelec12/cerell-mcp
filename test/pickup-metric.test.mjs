import test from 'node:test';
import assert from 'node:assert/strict';
import { allowSucceededByPriorResolve } from '../dist/pickup-metric.js';

test('allow succeeds when prior resolve covers intent', () => {
  const events = [
    { event: 'nudge', intent: 'hosting', ts: 100, repoKey: '/r' },
    { event: 'resolve', phase: 'plan', caps: ['hosting'], ts: 200, repoKey: '/r' },
  ];
  const allow = { event: 'boundary_allow', intent: 'hosting', ts: 300, repoKey: '/r', reason: 'recent_check' };
  assert.equal(allowSucceededByPriorResolve(events, allow), true);
});

test('allow fails without prior resolve', () => {
  const events = [
    { event: 'nudge', intent: 'hosting', ts: 100, repoKey: '/r' },
  ];
  const allow = { event: 'boundary_allow', intent: 'hosting', ts: 300, repoKey: '/r' };
  assert.equal(allowSucceededByPriorResolve(events, allow), false);
});

test('allow fails when resolve is after allow', () => {
  const events = [
    { event: 'resolve', caps: ['hosting'], ts: 400, repoKey: '/r' },
  ];
  const allow = { event: 'boundary_allow', intent: 'hosting', ts: 300, repoKey: '/r' };
  assert.equal(allowSucceededByPriorResolve(events, allow), false);
});
