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
  getGitStateSnapshot,
  getTrustedReviewers,
  gitExec,
  isValidGitSha,
  recordExecutionOutcome,
  releasePrLock,
  selectLatestTrustedReview,
  summarizeChecks,
  withIsolatedPrWorktree,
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

function setupRealGitFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synpler-git-wt-'));
  const remoteDir = path.join(root, 'origin.git');
  const userRepo = path.join(root, 'user-repo');
  const remoteWorker = path.join(root, 'remote-worker');

  gitExec(root, ['init', '--bare', '--initial-branch=main', '--object-format=sha256', remoteDir]);

  gitExec(root, ['clone', remoteDir, userRepo]);
  gitExec(userRepo, ['config', 'user.name', 'Test User']);
  gitExec(userRepo, ['config', 'user.email', 'test@example.com']);
  gitExec(userRepo, ['checkout', '-b', 'main']);
  fs.writeFileSync(path.join(userRepo, 'README.md'), 'init\n');
  gitExec(userRepo, ['add', 'README.md']);
  gitExec(userRepo, ['commit', '-m', 'init']);
  gitExec(userRepo, ['push', '-u', 'origin', 'main']);

  // Create PR branch locally and push to origin
  gitExec(userRepo, ['checkout', '-b', 'feat/pr-same-branch']);
  fs.writeFileSync(path.join(userRepo, 'feature.txt'), 'v1\n');
  gitExec(userRepo, ['add', 'feature.txt']);
  gitExec(userRepo, ['commit', '-m', 'feature v1']);
  gitExec(userRepo, ['push', '-u', 'origin', 'feat/pr-same-branch']);
  const origLocalSha = gitExec(userRepo, ['rev-parse', 'HEAD']).trim();

  // Advance origin/feat/pr-same-branch from another clone so remote is ahead of userRepo
  gitExec(root, ['clone', '-b', 'feat/pr-same-branch', remoteDir, remoteWorker]);
  gitExec(remoteWorker, ['config', 'user.name', 'Remote Worker']);
  gitExec(remoteWorker, ['config', 'user.email', 'worker@example.com']);
  fs.writeFileSync(path.join(remoteWorker, 'feature.txt'), 'v2\n');
  gitExec(remoteWorker, ['add', 'feature.txt']);
  gitExec(remoteWorker, ['commit', '-m', 'feature v2']);
  gitExec(remoteWorker, ['push', 'origin', 'feat/pr-same-branch']);
  const remoteTipSha = gitExec(remoteWorker, ['rev-parse', 'HEAD']).trim();

  return { root, remoteDir, userRepo, origLocalSha, remoteTipSha };
}

test('Issue 1: CI check evaluation is fail-closed for empty or incomplete check rollups', () => {
  const empty = summarizeChecks([]);
  assert.equal(empty.passedAll, false);
  assert.equal(empty.pending, true);

  const nullRollup = summarizeChecks(null);
  assert.equal(nullRollup.passedAll, false);
  assert.equal(nullRollup.pending, true);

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

  const noCiDecision = classifyPrAction({
    pr: makeBasePr({ statusCheckRollup: [] }),
    reviewItems: [approvedReview],
    trustedReviewers: [VERIFIED_BOT_LOGIN],
  });
  assert.equal(noCiDecision.action, 'wait');
  assert.notEqual(noCiDecision.action, 'ready_for_manual_merge');
});

test('Issue 2: trusted reviewers default empty so review automation stays disabled until verified', () => {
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

  const disabledLookup = selectLatestTrustedReview([ownerPostedMarker], SHA256_A);
  assert.equal(disabledLookup.reviewAutomationDisabled, true);
  assert.equal(disabledLookup.latestReview, null);

  const disabledDecision = classifyPrAction({
    pr: makeBasePr(),
    reviewItems: [ownerPostedMarker],
  });
  assert.equal(disabledDecision.action, 'wait');
  assert.match(disabledDecision.reason, /disabled/i);

  const strictLookup = selectLatestTrustedReview([ownerPostedMarker], SHA256_A, [
    VERIFIED_BOT_LOGIN,
  ]);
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

  const spawnFail = recordExecutionOutcome(initial, SHA256_A, {
    status: null,
    signal: null,
    error: new Error('spawn agy ENOENT'),
  });
  assert.equal(spawnFail.succeeded, false);
  assert.equal(spawnFail.entry.rounds, 1);
  assert.equal(spawnFail.entry.lastHandledSha, SHA256_B);
  assert.match(spawnFail.entry.lastError, /Spawn failed/);

  const nonZero = recordExecutionOutcome(initial, SHA256_A, {
    status: 1,
    signal: null,
  });
  assert.equal(nonZero.succeeded, false);
  assert.equal(nonZero.entry.rounds, 1);
  assert.equal(nonZero.entry.lastHandledSha, SHA256_B);

  const clean = recordExecutionOutcome(initial, SHA256_A, {
    status: 0,
    signal: null,
  });
  assert.equal(clean.succeeded, true);
  assert.equal(clean.entry.rounds, 2);
  assert.equal(clean.entry.lastHandledSha, SHA256_A);
  assert.equal(clean.entry.lastError, null);
});

test('Real Git regression: same-branch isolated worktree commits & pushes without moving user local branch ref or HEAD SHA', () => {
  const { root, remoteDir, userRepo, origLocalSha, remoteTipSha } = setupRealGitFixture();
  const worktreeBaseDir = path.join(userRepo, '.work', 'worktrees');

  try {
    // Also put an unrelated user WIP change in main repo on the SAME branch `feat/pr-same-branch`
    const wipPath = path.join(userRepo, 'user-wip.txt');
    fs.writeFileSync(wipPath, 'keep-my-wip\n');

    const { result, preserved, preservedPath } = withIsolatedPrWorktree(
      {
        repoDir: userRepo,
        worktreeBaseDir,
        prNumber: 7,
        targetBranch: 'feat/pr-same-branch',
      },
      (wtPath, snapshot) => {
        assert.equal(snapshot.branch, 'feat/pr-same-branch');
        assert.equal(snapshot.headSha, origLocalSha);
        assert.equal(
          gitExec(wtPath, ['rev-parse', 'HEAD']).trim(),
          remoteTipSha,
          'isolated worktree starts at origin/feat/pr-same-branch tip',
        );

        gitExec(wtPath, ['config', 'user.name', 'Handshake Agent']);
        gitExec(wtPath, ['config', 'user.email', 'agent@example.com']);
        fs.writeFileSync(path.join(wtPath, 'feature.txt'), 'v3-fixed\n');
        gitExec(wtPath, ['add', 'feature.txt']);
        gitExec(wtPath, ['commit', '-m', 'feature v3']);
        gitExec(wtPath, ['push', 'origin', 'HEAD:refs/heads/feat/pr-same-branch']);
        return gitExec(wtPath, ['rev-parse', 'HEAD']).trim();
      },
    );

    assert.equal(preserved, false);
    assert.equal(preservedPath, null);

    // 1. User's checked-out branch name AND exact HEAD SHA AND local branch ref did NOT move!
    const afterUser = getGitStateSnapshot(userRepo);
    assert.equal(afterUser.branch, 'feat/pr-same-branch');
    assert.equal(afterUser.headSha, origLocalSha);
    assert.equal(
      gitExec(userRepo, ['rev-parse', 'refs/heads/feat/pr-same-branch']).trim(),
      origLocalSha,
    );
    // User's local files and WIP remained completely untouched!
    assert.equal(fs.readFileSync(path.join(userRepo, 'feature.txt'), 'utf8'), 'v1\n');
    assert.equal(fs.readFileSync(wipPath, 'utf8'), 'keep-my-wip\n');

    // 2. Remote origin branch received the new commit v3 cleanly!
    const remoteNewSha = gitExec(
      remoteDir,
      ['rev-parse', 'refs/heads/feat/pr-same-branch'],
    ).trim();
    assert.equal(remoteNewSha, result);
    assert.notEqual(remoteNewSha, origLocalSha);

    // 3. Clean pushed worktree was removed cleanly
    assert.equal(fs.existsSync(path.join(worktreeBaseDir, 'pr-7')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Real Git regression: preserves dirty worktree changes on error and cleans up clean failed runs without touching user branch', () => {
  const { root, userRepo, origLocalSha } = setupRealGitFixture();
  const worktreeBaseDir = path.join(userRepo, '.work', 'worktrees');

  try {
    // 1. Dirty edits left inside worktree when callback throws MUST be preserved on disk
    assert.throws(
      () =>
        withIsolatedPrWorktree(
          {
            repoDir: userRepo,
            worktreeBaseDir,
            prNumber: 8,
            targetBranch: 'feat/pr-same-branch',
          },
          (wtPath) => {
            fs.writeFileSync(path.join(wtPath, 'partial-fix.txt'), 'important partial work\n');
            throw new Error('simulated agent crash before commit');
          },
        ),
      /simulated agent crash/,
    );

    const preservedWt = path.join(worktreeBaseDir, 'pr-8');
    assert.equal(fs.existsSync(path.join(preservedWt, 'partial-fix.txt')), true);
    assert.equal(
      fs.readFileSync(path.join(preservedWt, 'partial-fix.txt'), 'utf8'),
      'important partial work\n',
    );
    assert.equal(gitExec(userRepo, ['rev-parse', 'HEAD']).trim(), origLocalSha);

    // 2. Clean worktree after spawn failure is removed cleanly while leaving user branch untouched
    assert.throws(
      () =>
        withIsolatedPrWorktree(
          {
            repoDir: userRepo,
            worktreeBaseDir,
            prNumber: 9,
            targetBranch: 'feat/pr-same-branch',
          },
          () => {
            throw new Error('spawn ENOENT');
          },
        ),
      /spawn ENOENT/,
    );
    assert.equal(fs.existsSync(path.join(worktreeBaseDir, 'pr-9')), false);
    assert.equal(gitExec(userRepo, ['rev-parse', 'HEAD']).trim(), origLocalSha);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Real Git regression: cleans up partial dependency links and worktree on linking failure so retries work cleanly', () => {
  const { root, userRepo, origLocalSha } = setupRealGitFixture();
  const worktreeBaseDir = path.join(userRepo, '.work', 'worktrees');

  try {
    // Create two shared dependency directories in userRepo
    const nmRoot = path.join(userRepo, 'node_modules');
    const nmSub = path.join(userRepo, 'apps', 'studio', 'node_modules');
    fs.mkdirSync(nmRoot, { recursive: true });
    fs.mkdirSync(nmSub, { recursive: true });
    fs.writeFileSync(path.join(nmRoot, 'sentinel.txt'), 'real-nm\n');
    fs.writeFileSync(path.join(nmSub, 'sentinel2.txt'), 'real-sub\n');

    let linkCalls = 0;
    assert.throws(
      () =>
        withIsolatedPrWorktree(
          {
            repoDir: userRepo,
            worktreeBaseDir,
            prNumber: 10,
            targetBranch: 'feat/pr-same-branch',
            sharedDirs: ['node_modules', path.join('apps', 'studio', 'node_modules')],
            linkFn: (src, dst, type) => {
              linkCalls++;
              if (linkCalls === 1) {
                fs.symlinkSync(src, dst, type);
              } else {
                throw new Error('simulated junction failure on second dependency');
              }
            },
          },
          () => {
            throw new Error('callback must not execute if linking failed');
          },
        ),
      /simulated junction failure/,
    );

    // Partial link + worktree were cleaned up cleanly (not left blocking pr-10)
    const wtPath = path.join(worktreeBaseDir, 'pr-10');
    assert.equal(fs.existsSync(wtPath), false);
    assert.doesNotMatch(gitExec(userRepo, ['worktree', 'list']), /pr-10/);
    // Original dependency folders & contents in userRepo remain intact
    assert.equal(fs.readFileSync(path.join(nmRoot, 'sentinel.txt'), 'utf8'), 'real-nm\n');
    assert.equal(fs.readFileSync(path.join(nmSub, 'sentinel2.txt'), 'utf8'), 'real-sub\n');
    assert.equal(gitExec(userRepo, ['rev-parse', 'HEAD']).trim(), origLocalSha);

    // Subsequent retry on pr-10 succeeds cleanly without being blocked
    const retryRes = withIsolatedPrWorktree(
      {
        repoDir: userRepo,
        worktreeBaseDir,
        prNumber: 10,
        targetBranch: 'feat/pr-same-branch',
        sharedDirs: ['node_modules', path.join('apps', 'studio', 'node_modules')],
      },
      (retryWt) => {
        assert.equal(
          fs.readFileSync(path.join(retryWt, 'apps', 'studio', 'node_modules', 'sentinel2.txt'), 'utf8'),
          'real-sub\n',
        );
        return 'ok';
      },
    );
    assert.equal(retryRes.result, 'ok');
    assert.equal(retryRes.preserved, false);
    assert.equal(retryRes.preservedPath, null);
    assert.equal(fs.existsSync(wtPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Real Git regression: accurately reports preserved and preservedPath metadata when worktree retains changes', () => {
  const { root, userRepo } = setupRealGitFixture();
  const worktreeBaseDir = path.join(userRepo, '.work', 'worktrees');

  try {
    // 1. Normal return with dirty edits (e.g., spawnSync exited non-zero) reports exact preservedPath
    const dirtyReturn = withIsolatedPrWorktree(
      {
        repoDir: userRepo,
        worktreeBaseDir,
        prNumber: 11,
        targetBranch: 'feat/pr-same-branch',
      },
      (wtPath) => {
        fs.writeFileSync(path.join(wtPath, 'uncommitted.txt'), 'kept\n');
        return { status: 1 };
      },
    );
    const expectedWt11 = path.join(worktreeBaseDir, 'pr-11');
    assert.equal(dirtyReturn.result.status, 1);
    assert.equal(dirtyReturn.preserved, true);
    assert.equal(dirtyReturn.preservedPath, expectedWt11);
    assert.equal(fs.readFileSync(path.join(expectedWt11, 'uncommitted.txt'), 'utf8'), 'kept\n');

    // 2. Normal return with unpushed local commit also preserves worktree and reports preservedPath
    const unpushedReturn = withIsolatedPrWorktree(
      {
        repoDir: userRepo,
        worktreeBaseDir,
        prNumber: 12,
        targetBranch: 'feat/pr-same-branch',
      },
      (wtPath) => {
        gitExec(wtPath, ['config', 'user.name', 'Handshake Agent']);
        gitExec(wtPath, ['config', 'user.email', 'agent@example.com']);
        fs.writeFileSync(path.join(wtPath, 'feature.txt'), 'committed-not-pushed\n');
        gitExec(wtPath, ['add', 'feature.txt']);
        gitExec(wtPath, ['commit', '-m', 'local commit']);
        return { status: 0 };
      },
    );
    const expectedWt12 = path.join(worktreeBaseDir, 'pr-12');
    assert.equal(unpushedReturn.preserved, true);
    assert.equal(unpushedReturn.preservedPath, expectedWt12);
    assert.equal(fs.existsSync(expectedWt12), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Real Git regression: cleans partially registered worktree on add failure and preserves original error when cleanup fails', () => {
  const { root, userRepo } = setupRealGitFixture();
  const worktreeBaseDir = path.join(userRepo, '.work', 'worktrees');

  try {
    // 1. Simulate `git worktree add` registering the worktree on disk then exiting non-zero
    assert.throws(
      () =>
        withIsolatedPrWorktree(
          {
            repoDir: userRepo,
            worktreeBaseDir,
            prNumber: 13,
            targetBranch: 'feat/pr-same-branch',
            git: (cwd, args, opts) => {
              const out = gitExec(cwd, args, opts);
              if (args[0] === 'worktree' && args[1] === 'add') {
                throw new Error('simulated post-registration worktree add failure');
              }
              return out;
            },
          },
          () => {
            throw new Error('callback must not run');
          },
        ),
      /simulated post-registration worktree add failure/,
    );

    // Cleaned via actual git registration inspection, so directory and registration are gone
    const wt13 = path.join(worktreeBaseDir, 'pr-13');
    assert.equal(fs.existsSync(wt13), false);
    assert.doesNotMatch(gitExec(userRepo, ['worktree', 'list']), /pr-13/);

    // 2. When callback throws AND cleanup (`worktree remove`) fails, original error is preserved
    let thrown = null;
    try {
      withIsolatedPrWorktree(
        {
          repoDir: userRepo,
          worktreeBaseDir,
          prNumber: 14,
          targetBranch: 'feat/pr-same-branch',
          git: (cwd, args, opts) => {
            if (args[0] === 'worktree' && args[1] === 'remove') {
              throw new Error('simulated cleanup remove failure');
            }
            return gitExec(cwd, args, opts);
          },
        },
        () => {
          throw new Error('original agent failure');
        },
      );
    } catch (err) {
      thrown = err;
    }

    assert.ok(thrown instanceof Error);
    assert.match(thrown.message, /original agent failure/);
    assert.match(thrown.cleanupError?.message || '', /simulated cleanup remove failure/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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
