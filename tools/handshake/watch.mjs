import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_ROUNDS,
  REPO_SLUG,
  acquirePrLock,
  buildFixPrompt,
  classifyPrAction,
  getTrustedReviewers,
  isValidGitSha,
  recordExecutionOutcome,
  releasePrLock,
  withIsolatedPrWorktree,
} from './lib.mjs';

const STATE_PATH = path.resolve(process.cwd(), '.work/handshake-state.json');
const LOCK_DIR = path.resolve(process.cwd(), '.work/locks');
const WORKTREE_BASE_DIR = path.resolve(process.cwd(), '.work/worktrees');

function resolveExe(candidates, fallbackName) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return fallbackName;
}

const GH_EXE = resolveExe(['C:\\Program Files\\GitHub CLI\\gh.exe'], 'gh');
const AGY_EXE = resolveExe(
  [
    process.env.ANTIGRAVITY_AGENTAPI_EXE,
    path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
    path.join(process.env.USERPROFILE || '', '.gemini', 'bin', 'agy.exe'),
  ],
  'agy',
);

function parseArgs(argv) {
  const opts = {
    once: false,
    intervalSec: 60,
    maxRounds: DEFAULT_MAX_ROUNDS,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--once') opts.once = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--interval' && argv[i + 1]) opts.intervalSec = Math.max(15, Number(argv[++i]) || 60);
    else if (a === '--max-rounds' && argv[i + 1]) opts.maxRounds = Math.max(1, Number(argv[++i]) || 5);
  }
  return opts;
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { prs: {} };
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function ghJson(args) {
  const out = execFileSync(GH_EXE, args, { encoding: 'utf8' });
  return JSON.parse(out || 'null');
}

async function pollOnce(opts) {
  const state = loadState();
  const trustedReviewers = getTrustedReviewers();
  if (trustedReviewers.length === 0) {
    console.warn(
      '[handshake] SYNPLER_TRUSTED_REVIEWERS is unset: automated review reactions are disabled until the ChatGPT GitHub reviewer identity is explicitly verified and configured.',
    );
  }

  const prs = ghJson([
    'pr',
    'list',
    '--repo',
    REPO_SLUG,
    '--state',
    'open',
    '--json',
    'number,title,isDraft,isCrossRepository,author,headRefName,headRefOid,labels,statusCheckRollup',
  ]);

  if (!Array.isArray(prs) || prs.length === 0) {
    console.log('[handshake] No open PRs.');
    return;
  }

  const repoDir = process.cwd();

  for (const pr of prs) {
    if (!isValidGitSha(pr.headRefOid)) {
      console.warn(`[handshake] Skipping PR #${pr.number}: invalid head SHA "${pr.headRefOid}"`);
      continue;
    }

    const [reviews, comments, files] = [
      ghJson(['api', `repos/${REPO_SLUG}/pulls/${pr.number}/reviews`]),
      ghJson(['api', `repos/${REPO_SLUG}/issues/${pr.number}/comments`]),
      ghJson(['api', `repos/${REPO_SLUG}/pulls/${pr.number}/files?per_page=100`]),
    ];

    const reviewItems = [
      ...(Array.isArray(reviews) ? reviews : []),
      ...(Array.isArray(comments) ? comments : []),
    ];
    const changedFiles = Array.isArray(files) ? files.map((f) => f.filename) : [];

    const prKey = String(pr.number);
    const entry = state.prs[prKey] || { rounds: 0, lastHandledSha: null };
    const decision = classifyPrAction({
      pr,
      reviewItems,
      changedFiles,
      stateEntry: entry,
      maxRounds: opts.maxRounds,
      trustedReviewers,
    });

    console.log(
      `[handshake] PR #${pr.number} (${pr.headRefName}): ${decision.action} — ${decision.reason}`,
    );

    if (decision.action !== 'fix') {
      continue;
    }

    if (opts.dryRun) {
      console.log(
        `[dry-run] Would lock PR #${pr.number} and invoke ${AGY_EXE} in isolated worktree`,
      );
      continue;
    }

    let lockPath = null;
    try {
      lockPath = acquirePrLock(LOCK_DIR, pr.number, pr.headRefOid);
      const { result: execResult, preserved, preservedPath } = withIsolatedPrWorktree(
        {
          repoDir,
          worktreeBaseDir: WORKTREE_BASE_DIR,
          prNumber: pr.number,
          targetBranch: pr.headRefName,
        },
        (worktreePath) => {
          const prompt = buildFixPrompt(pr, decision, worktreePath);
          return spawnSync(
            AGY_EXE,
            ['--print', '--mode', 'accept-edits', '--output-format', 'text', prompt],
            { cwd: worktreePath, stdio: 'inherit', shell: false },
          );
        },
      );

      const outcome = recordExecutionOutcome(entry, pr.headRefOid, execResult);
      outcome.entry.preservedWorktreePath = preserved ? preservedPath : null;
      state.prs[prKey] = outcome.entry;
      saveState(state);

      if (!outcome.succeeded) {
        console.error(
          `[handshake] PR #${pr.number} Antigravity run did not succeed (${outcome.entry.lastError}); round count unchanged to allow retry.`,
        );
      } else if (preserved) {
        console.warn(
          `[handshake] PR #${pr.number} finished with preserved worktree at ${preservedPath}.`,
        );
      }
    } finally {
      releasePrLock(lockPath);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  do {
    try {
      await pollOnce(opts);
    } catch (err) {
      console.error('[handshake] Poll error:', err.message);
    }
    if (!opts.once) {
      await new Promise((r) => setTimeout(r, opts.intervalSec * 1000));
    }
  } while (!opts.once);
}

main();
