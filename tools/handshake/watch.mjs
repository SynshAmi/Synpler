import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_ROUNDS,
  REPO_SLUG,
  buildFixPrompt,
  classifyPrAction,
  isValidGitSha,
} from './lib.mjs';

const STATE_PATH = path.resolve(process.cwd(), '.work/handshake-state.json');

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
    autoMerge: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--once') opts.once = true;
    else if (a === '--auto-merge') opts.autoMerge = true;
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

function ensureCleanGitTree() {
  const status = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (status.length > 0) {
    throw new Error('Local git working tree is dirty; refusing to switch PR branches.');
  }
}

async function pollOnce(opts) {
  const state = loadState();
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

  for (const pr of prs) {
    if (!isValidGitSha(pr.headRefOid)) {
      console.warn(`[handshake] Skipping PR #${pr.number}: invalid head SHA "${pr.headRefOid}"`);
      continue;
    }

    const detail = ghJson([
      'api',
      `repos/${REPO_SLUG}/pulls/${pr.number}/reviews`,
    ]);
    const prKey = String(pr.number);
    const entry = state.prs[prKey] || { rounds: 0, lastHandledSha: null };
    const decision = classifyPrAction(pr, Array.isArray(detail) ? detail : [], entry, opts.maxRounds);

    console.log(`[handshake] PR #${pr.number} (${pr.headRefName}): ${decision.action} — ${decision.reason}`);

    if (decision.action === 'fix') {
      if (opts.dryRun) {
        console.log(`[dry-run] Would invoke ${AGY_EXE} on PR #${pr.number}`);
        continue;
      }

      ensureCleanGitTree();
      execFileSync('git', ['fetch', 'origin', pr.headRefName], { stdio: 'inherit' });
      execFileSync('git', ['checkout', pr.headRefName], { stdio: 'inherit' });
      execFileSync('git', ['pull', '--ff-only', 'origin', pr.headRefName], { stdio: 'inherit' });

      const prompt = buildFixPrompt(pr, decision);
      const res = spawnSync(
        AGY_EXE,
        ['--print', '--mode', 'accept-edits', '--output-format', 'text', prompt],
        { stdio: 'inherit' },
      );

      entry.lastHandledSha = pr.headRefOid;
      entry.rounds += 1;
      entry.lastRunAt = new Date().toISOString();
      entry.lastExitCode = res.status;
      state.prs[prKey] = entry;
      saveState(state);
    } else if (decision.action === 'merge' && opts.autoMerge) {
      if (opts.dryRun) {
        console.log(`[dry-run] Would merge PR #${pr.number} cleanly via squash`);
        continue;
      }
      execFileSync(
        GH_EXE,
        ['pr', 'merge', String(pr.number), '--repo', REPO_SLUG, '--squash', '--delete-branch'],
        { stdio: 'inherit' },
      );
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
