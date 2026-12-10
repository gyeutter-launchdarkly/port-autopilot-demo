import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAutopilotComment, planId } from '../src/parse.mjs';

const fx = (n) => readFileSync(new URL(`./fixtures/comment${n}.md`, import.meta.url), 'utf8');

test('proposal comment', () => {
  const p = parseAutopilotComment(fx(1));
  assert.equal(p.kind, 'proposed');
  assert.equal(p.flagKey, 'perks-clip-banner');
  assert.equal(p.flagType, 'boolean');
  assert.equal(p.flagReleasePlan, 'cart-feature-release');
  assert.deepEqual(p.environments, ['dev']);
  assert.equal(p.environmentReleasePlans.dev, 'guarded-cart-feature');
  assert.match(p.rationale, /Clip banner/);
  assert.equal(p.reviewUrl, 'https://app.launchdarkly.com/review/acme/demo-store/pull/1');
  assert.equal(p.commitSha, 'db2c468');
});

test('plan applied comment', () => {
  const p = parseAutopilotComment(fx(2));
  assert.equal(p.kind, 'applied');
  assert.equal(p.flagKey, 'perks-clip-banner');
  assert.equal(p.rolloutConfigId, '8b30cfaa-7c80-48dd-a22a-7b7180618e0f');
  assert.equal(p.flagReleasePlan, 'cart-feature-release');
});

test('no changes comment', () => {
  const p = parseAutopilotComment(fx(3));
  assert.equal(p.kind, 'no_flag_needed');
  assert.match(p.rationale, /No flag needed yet/);
});

test('proposal with preamble and refine prompt', () => {
  assert.equal(parseAutopilotComment(fx(5)).kind, 'proposed');
  assert.equal(parseAutopilotComment(fx(6)), null);
  const last = parseAutopilotComment(fx(8));
  assert.equal(last.kind, 'applied');
  assert.equal(last.rolloutConfigId, '03d49abe-f4c0-4ee8-89eb-d07b134bb0b1');
});

test('plan id', () => {
  assert.equal(planId('acme/checkout-api', 12), 'acme_checkout-api_12');
});
