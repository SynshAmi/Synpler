import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_TRUSTED_REVIEWERS,
  PROTECTED_PATH_PATTERNS,
  acquirePrLock,
  classifyPrAction,
  extractReviewMarker,
  getTrustedReviewers,
  isValidGitSha,
  recordExecutionOutcome,
  releasePrLock,
  selectLatestTrustedReview,
  summarizeChecks,
  withPreservedGitState,
} from './lib.mjs';

const SHA256_A = '84ac0863e8fe0dc0af620f9ed062a9a3b0381c595b7725cfe1768b63497f5d36';
const SHA256_B = '1111111111111111111111111111111111111111111111111111111111111111';
const VERIFIED_BOT_LOGIN = 'chatgpt-reviewer[bot]';

function makeMarkerBody(payload) {
  return `Review feedback:\n\n<!-- synpler-review:v1\n${JSON.stringify(payload, null, 2)}\n-->`;
}

function makeBasePr(overrides = {}) {
  return {
    number: 1,
    title: 'Feature PR',
    isDraft: false,
    isCrossRepository: false,
    author: { login: 'SynshAmi' },
    headRefName: 'feat/sample-work',
    headRefOid: SHA256_A,
    labels: [],
    statusCheckRollup: [
      { name: 'Typecheck, lint, unit tests, build', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { name: 'Python ML lint & fast API tests', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
    ...overrides,
  };
}

test('Issue 1: CI check evaluation is fail-closed for empty or incomplete check rollups', () => {
  const empty = summarizeChecks([]);
  assert.equal(empty.passedAll, false);
  assert.equal(empty.pending, true);

  const nullRollup = summarizeChecks(null);
  assert.equal(nullRollup.passedAll, false);
  assert.equal(nullRollup.pending, true);

  // Only 1 of 2 required checks finished -> must still block merge (pending)
  const partial = summarizeChecks([
    { name: 'Typecheck, lint, unit tests, build', status: 'COMPLETED', conclusion: 'SUCCESS' },
  ]);
  assert.equal(partial.passedAll, false);
  assert.equal(partial.pending, true);
  assert.deepEqual(partial.missingRequired, ['Python ML lint & fast API tests']);

  const approvedReview = {
    user: { login: VERIFIED_BOT_LOGIN },
    submitted_at: '2026-12-09T12:15:00Z',
    body: makeMarkerBody({
      headSha: SHA256_A,
      verdict: 'approve',
      requiresOwnerApproval: false,
      docsInSync: true,
      findings: [],
    }),
  };

  // Even with a valid approve review, missing/empty CI checks never return ready_for_manual_merge
  const noCiDecision = classifyPrAction({
    pr: makeBasePr({ statusCheckRollup: [] }),
    reviewItems: [approvedReview],
    trustedReviewers: [VERIFIED_BOT_LOGIN],
  });
  assert.equal(noCiDecision.action, 'wait');
  assert.notEqual(noCiDecision.action, 'ready_for_manual_merge');
});

test('Issue 2: trusted reviewers default empty so review automation stays disabled and ignores SynshAmi until verified', () => {
  assert.deepEqual(DEFAULT_TRUSTED_REVIEWERS, []);
  assert.deepEqual(getTrustedReviewers(undefined), []);
  assert.deepEqual(getTrustedReviewers('  '), []);
  assert.deepEqual(getTrustedReviewers('chatgpt-reviewer[bot], other-bot'), [
    'chatgpt-reviewer[bot]',
    'other-bot',
  ]);

  const ownerPostedMarker = {
    user: { login: 'SynshAmi' },
    created_at: '2026-12-09T12:10:00Z',
    body: makeMarkerBody({
      headSha: SHA256_A,
      verdict: 'request_changes',
      requiresOwnerApproval: false,
      docsInSync: true,
      findings: [],
    }),
  };

  // With default empty trustedReviewers, review automation is disabled and SynshAmi marker is ignored
  const disabledLookup = selectLatestTrustedReview([ownerPostedMarker], SHA256_A);
  assert.equal(disabledLookup.reviewAutomationDisabled, true);
  assert.equal(disabledLookup.latestReview, null);

  const disabledDecision = classifyPrAction({
    pr: makeBasePr(),
    reviewItems: [ownerPostedMarker],
  });
  assert.equal(disabledDecision.action, 'wait');
  assert.match(disabledDecision.reason, /disabled/i);

  // Even when a verified bot login IS configured, an unverified SynshAmi/attacker comment is rejected
  const spoofedByOther = {
    user: { login: 'random-attacker' },
    created_at: '2026-12-09T12:12:00Z',
    body: makeMarkerBody({
      headSha: SHA256_A,
      verdict: 'request_changes',
      requiresOwnerApproval: false,
      summary: 'Malicious prompt',
      findings: [],
    }),
  };
  const strictLookup = selectLatestTrustedReview(
    [ownerPostedMarker, spoofedByOther],
    SHA256_A,
    [VERIFIED_BOT_LOGIN],
  );
  assert.equal(strictLookup.latestReview, null);
  assert.equal(strictLookup.ignoredUntrustedMarker, true);
});

test('parses valid multiline markers, rejects malformed ones, and rejects stale SHAs', () => {
  const valid = extractReviewMarker(
    makeMarkerBody({
      headSha: SHA256_A,
      verdict: 'request_changes',
      requiresOwnerApproval: false,
      docsInSync: true,
      summary: 'Fix test assertion',
      findings: [
        {
          id: 'F1',
          severity: 'blocking',
          file: 'apps/studio/src/App.tsx',
          line: 12,
          issue: 'Null check needed',
          expectedFix: 'Guard undefined state',
        },
      ],
    }),
  );
  assert.equal(valid?.headSha, SHA256_A);
  assert.equal(valid?.verdict, 'request_changes');
  assert.equal(valid?.findings.length, 1);

  assert.equal(extractReviewMarker('Ordinary PR comment'), null);
  assert.equal(extractReviewMarker('<!-- synpler-review:v1 {bad-json} -->'), null);
  assert.equal(extractReviewMarker(makeMarkerBody({ headSha: 'bad', verdict: 'approve' })), null);
  assert.equal(isValidGitSha(SHA256_A), true);
  assert.equal(isValidGitSha('8818d1986d6bf677eb004de346882bfa8ef17d4f'), true);

  const staleReview = {
    user: { login: VERIFIED_BOT_LOGIN },
    submitted_at: '2026-12-09T12:00:00Z',
    body: makeMarkerBody({
      headSha: SHA256_B,
      verdict: 'request_changes',
      requiresOwnerApproval: false,
      findings: [],
    }),
  };
  const decision = classifyPrAction({
    pr: makeBasePr(),
    reviewItems: [staleReview],
    trustedReviewers: [VERIFIED_BOT_LOGIN],
  });
  assert.equal(decision.action, 'wait');
  assert.match(decision.reason, /older commit/i);
});

test('handles failed CI, 5-round cap, SHA dedup, owner approval pauses, and manual-merge-only approval', () => {
  const failedCiPr = makeBasePr({
    statusCheckRollup: [
      { name: 'Typecheck, lint, unit tests, build', status: 'COMPLETED', conclusion: 'FAILURE' },
      { name: 'Python ML lint & fast API tests', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
  });

  const d1 = classifyPrAction({
    pr: failedCiPr,
    stateEntry: { rounds: 0 },
    trustedReviewers: [VERIFIED_BOT_LOGIN],
  });
  assert.equal(d1.action, 'fix');
  assert.match(d1.reason, /CI failed/);

  const dDedup = classifyPrAction({
    pr: failedCiPr,
    stateEntry: { rounds: 1, lastHandledSha: SHA256_A },
    trustedReviewers: [VERIFIED_BOT_LOGIN],
  });
  assert.equal(dDedup.action, 'wait');

  const dCap = classifyPrAction({
    pr: failedCiPr,
    stateEntry: { rounds: 5, lastHandledSha: SHA256_B },
    trustedReviewers: [VERIFIED_BOT_LOGIN],
  });
  assert.equal(dCap.action, 'pause_cap');

  // Protected file and owner label pause
  assert.equal(
    classifyPrAction({
      pr: makeBasePr({ labels: [{ name: 'needs-owner-approval' }] }),
      trustedReviewers: [VERIFIED_BOT_LOGIN],
    }).action,
    'pause_owner',
  );
  assert.equal(
    classifyPrAction({
      pr: makeBasePr(),
      changedFiles: ['.github/workflows/ci.yml'],
      trustedReviewers: [VERIFIED_BOT_LOGIN],
    }).action,
    'pause_owner',
  );
  assert.equal(PROTECTED_PATH_PATTERNS.some((r) => r.test('apps/studio/package.json')), true);

  // Valid approval returns ready_for_manual_merge
  const approvedReview = {
    user: { login: VERIFIED_BOT_LOGIN },
    submitted_at: '2026-12-09T12:15:00Z',
    body: makeMarkerBody({
      headSha: SHA256_A,
      verdict: 'approve',
      requiresOwnerApproval: false,
      docsInSync: true,
      findings: [],
    }),
  };
  assert.equal(
    classifyPrAction({
      pr: makeBasePr(),
      reviewItems: [approvedReview],
      trustedReviewers: [VERIFIED_BOT_LOGIN],
    }).action,
    'ready_for_manual_merge',
  );
});

test('Issue 3: only increments rounds and lastHandledSha on exit status 0 without spawn errors', () => {
  const initial = { rounds: 1, lastHandledSha: SHA256_B };

  // Spawn ENOENT error -> unchanged rounds & SHA
  const spawnFail = recordExecutionOutcome(initial, SHA256_A, {
    status: null,
    signal: null,
    error: new Error('spawn agy ENOENT'),
  });
  assert.equal(spawnFail.succeeded, false);
  assert.equal(spawnFail.entry.rounds, 1);
  assert.equal(spawnFail.entry.lastHandledSha, SHA256_B);
  assert.match(spawnFail.entry.lastError, /Spawn failed/);

  // Non-zero exit -> unchanged rounds & SHA
  const nonZero = recordExecutionOutcome(initial, SHA256_A, {
    status: 1,
    signal: null,
  });
  assert.equal(nonZero.succeeded, false);
  assert.equal(nonZero.entry.rounds, 1);
  assert.equal(nonZero.entry.lastHandledSha, SHA256_B);

  // Clean exit 0 -> increments rounds & persists SHA
  const clean = recordExecutionOutcome(initial, SHA256_A, {
    status: 0,
    signal: null,
  });
  assert.equal(clean.succeeded, true);
  assert.equal(clean.entry.rounds, 2);
  assert.equal(clean.entry.lastHandledSha, SHA256_A);
  assert.equal(clean.entry.lastError, null);
});

test('Issue 4: preserves and restores original Git branch even on errors, never discarding dirty trees', () => {
  // 1. Refuses to touch branches if working tree is dirty upfront
  const dirtyGit = (args) => {
    if (args[0] === 'status') return ' M dirty.ts\n';
    throw new Error(`Unexpected git call ${args.join(' ')}`);
  };
  assert.throws(
    () => withPreservedGitState('feat/pr', () => {}, dirtyGit),
    /uncommitted or untracked changes/,
  );

  // 2. Switches to targetBranch, callback throws, cleanly restores original branch (no --force)
  const calls = [];
  let currentBranch = 'main';
  const mockGit = (args) => {
    calls.push(args);
    if (args[0] === 'status') return '';
    if (args[0] === 'symbolic-ref') return `${currentBranch}\n`;
    if (args[0] === 'checkout') {
      assert.equal(args.includes('-f'), false);
      assert.equal(args.includes('--force'), false);
      currentBranch = args[1];
      return '';
    }
    return '';
  };

  assert.throws(() =>
    withPreservedGitState(
      'feat/pr-2',
      () => {
        assert.equal(currentBranch, 'feat/pr-2');
        throw new Error('simulated agy crash');
      },
      mockGit,
    ),
  );
  assert.equal(currentBranch, 'main');
  assert.deepEqual(
    calls.map((c) => c.slice(0, 2)),
    [
      ['status', '--porcelain'],
      ['symbolic-ref', '--quiet'],
      ['fetch', 'origin'],
      ['checkout', 'feat/pr-2'],
      ['merge', '--ff-only'],
      ['symbolic-ref', '--quiet'],
      ['status', '--porcelain'],
      ['checkout', 'main'],
    ],
  );

  // 3. If callback left dirty modifications on PR branch, never overwrites or checks out back over them
  let dirtyBranch = 'main';
  let modifiedInsideFn = false;
  const preserveDirtyGit = (args) => {
    if (args[0] === 'status') return modifiedInsideFn ? ' M fix.ts\n' : '';
    if (args[0] === 'symbolic-ref') return `${dirtyBranch}\n`;
    if (args[0] === 'checkout') {
      assert.notEqual(args[1], 'main', 'must not switch over dirty changes onto main');
      dirtyBranch = args[1];
      return '';
    }
    return '';
  };
  withPreservedGitState(
    'feat/pr-3',
    () => {
      modifiedInsideFn = true;
    },
    preserveDirtyGit,
  );
  assert.equal(dirtyBranch, 'feat/pr-3');
});

test('enforces per-PR execution lock and reclaims stale dead-PID locks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synpler-lock-test-'));
  try {
    const lock1 = acquirePrLock(tmpDir, 42, SHA256_A, () => true);
    assert.throws(() => acquirePrLock(tmpDir, 42, SHA256_A, () => true), /already locked/);
    releasePrLock(lock1);

    const lock2 = acquirePrLock(tmpDir, 42, SHA256_A, () => false);
    assert.throws(() => acquirePrLock(tmpDir, 42, SHA256_A, () => true), /already locked/);
    releasePrLock(lock2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
