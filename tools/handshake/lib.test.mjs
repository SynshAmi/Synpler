import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROTECTED_PATH_PATTERNS,
  classifyPrAction,
  extractReviewMarker,
  isValidGitSha,
  summarizeChecks,
} from './lib.mjs';

const SHA256_A = '84ac0863e8fe0dc0af620f9ed062a9a3b0381c595b7725cfe1768b63497f5d36';
const SHA256_B = '1111111111111111111111111111111111111111111111111111111111111111';

test('isValidGitSha supports both 40-char SHA-1 and 64-char SHA-256 hashes', () => {
  assert.equal(isValidGitSha('8818d1986d6bf677eb004de346882bfa8ef17d4f'), true);
  assert.equal(isValidGitSha(SHA256_A), true);
  assert.equal(isValidGitSha('not-a-sha'), false);
});

test('extractReviewMarker parses embedded structured review JSON cleanly', () => {
  const body = `<!-- synpler-chatgpt-review:v1 {"headSha":"${SHA256_A}","verdict":"request_changes","requires_owner_approval":false} -->\n### Review`;
  const parsed = extractReviewMarker(body);
  assert.equal(parsed?.headSha, SHA256_A);
  assert.equal(parsed?.verdict, 'request_changes');
  assert.equal(parsed?.requires_owner_approval, false);
});

test('classifyPrAction enforces fork safety, owner label, dedup, cap, and auto-merge eligibility', () => {
  const basePr = {
    number: 1,
    title: 'Test PR',
    isDraft: false,
    isCrossRepository: false,
    author: { login: 'SynshAmi' },
    headRefName: 'feat/test',
    headRefOid: SHA256_A,
    labels: [],
    statusCheckRollup: [
      { name: 'Typecheck, lint, unit tests, build', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { name: 'chatgpt-review', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
  };

  assert.equal(
    classifyPrAction({ ...basePr, isCrossRepository: true }, [], {}).action,
    'wait',
  );
  assert.equal(
    classifyPrAction({ ...basePr, labels: [{ name: 'needs-owner-approval' }] }, [], {}).action,
    'pause_owner',
  );

  const approveReview = [
    { body: `<!-- synpler-chatgpt-review:v1 {"headSha":"${SHA256_A}","verdict":"approve","requires_owner_approval":false} -->` },
  ];
  assert.equal(classifyPrAction(basePr, approveReview, {}).action, 'merge');

  const changesPr = {
    ...basePr,
    statusCheckRollup: [
      { name: 'Typecheck, lint, unit tests, build', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { name: 'chatgpt-review', status: 'COMPLETED', conclusion: 'FAILURE' },
    ],
  };
  const reqChangesReview = [
    { body: `<!-- synpler-chatgpt-review:v1 {"headSha":"${SHA256_A}","verdict":"request_changes","requires_owner_approval":false} -->` },
  ];
  assert.equal(classifyPrAction(changesPr, reqChangesReview, { rounds: 0 }).action, 'fix');
  assert.equal(
    classifyPrAction(changesPr, reqChangesReview, { rounds: 1, lastHandledSha: SHA256_A }).action,
    'wait',
  );
  assert.equal(
    classifyPrAction(changesPr, reqChangesReview, { rounds: 5, lastHandledSha: SHA256_B }).action,
    'pause_cap',
  );
});

test('protected path matcher catches product spec, workflows, and manifests', () => {
  assert.equal(PROTECTED_PATH_PATTERNS.some((r) => r.test('docs/01-PRODUCT.md')), true);
  assert.equal(PROTECTED_PATH_PATTERNS.some((r) => r.test('.github/workflows/ci.yml')), true);
  assert.equal(PROTECTED_PATH_PATTERNS.some((r) => r.test('apps/studio/package.json')), true);
  assert.equal(PROTECTED_PATH_PATTERNS.some((r) => r.test('apps/studio/src/App.tsx')), false);
  assert.equal(summarizeChecks([]).pending, true);
});
