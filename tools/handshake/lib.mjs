export const REPO_SLUG = 'SynshAmi/Synpler';
export const TRUSTED_AUTHOR = 'SynshAmi';
export const DEFAULT_MAX_ROUNDS = 5;

export const PROTECTED_PATH_PATTERNS = [
  /^docs\/01-PRODUCT\.md$/,
  /^\.github\/workflows\//,
  /(^|\/)package\.json$/,
  /^services\/ml\/pyproject\.toml$/,
];

/**
 * Accepts both legacy 40-char SHA-1 and GitHub SHA-256 64-char commit/tree/blob hashes.
 */
export function isValidGitSha(sha) {
  return typeof sha === 'string' && /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(sha.trim());
}

export function extractReviewMarker(body) {
  if (typeof body !== 'string') return null;
  const match = body.match(/<!--\s*synpler-chatgpt-review:v1\s+(\{.*?\})\s*-->/);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

export function summarizeChecks(statusCheckRollup) {
  const checks = Array.isArray(statusCheckRollup) ? statusCheckRollup : [];
  if (checks.length === 0) {
    return { pending: true, failed: [], passedAll: false, aiReviewPassed: false };
  }

  let pending = false;
  const failed = [];
  let aiReviewPassed = false;

  for (const c of checks) {
    const name = c.name || c.context || 'check';
    const status = (c.status || c.state || '').toUpperCase();
    const conclusion = (c.conclusion || '').toUpperCase();

    if (status === 'IN_PROGRESS' || status === 'QUEUED' || status === 'PENDING') {
      pending = true;
      continue;
    }

    const ok = conclusion === 'SUCCESS' || conclusion === 'NEUTRAL' || status === 'SUCCESS';
    if (!ok) {
      failed.push({ name, conclusion: conclusion || status });
    } else if (name === 'chatgpt-review') {
      aiReviewPassed = true;
    }
  }

  return {
    pending,
    failed,
    passedAll: !pending && failed.length === 0,
    aiReviewPassed,
  };
}

export function classifyPrAction(pr, reviews, stateEntry, maxRounds = DEFAULT_MAX_ROUNDS) {
  if (!pr || pr.isDraft) {
    return { action: 'wait', reason: 'PR is draft or empty' };
  }
  if (pr.author?.login !== TRUSTED_AUTHOR || pr.isCrossRepository) {
    return { action: 'wait', reason: 'Untrusted author or external fork' };
  }

  const labels = new Set((pr.labels || []).map((l) => l.name));
  if (labels.has('needs-owner-approval')) {
    return { action: 'pause_owner', reason: 'Labeled needs-owner-approval' };
  }

  const checkSummary = summarizeChecks(pr.statusCheckRollup);
  if (checkSummary.pending) {
    return { action: 'wait', reason: 'Checks are still running' };
  }

  let latestMarker = null;
  for (let i = reviews.length - 1; i >= 0; i--) {
    const marker = extractReviewMarker(reviews[i]?.body);
    if (marker && marker.headSha === pr.headRefOid) {
      latestMarker = { marker, body: reviews[i].body };
      break;
    }
  }

  if (latestMarker?.marker?.requires_owner_approval) {
    return { action: 'pause_owner', reason: 'Reviewer flagged requires_owner_approval' };
  }

  const needsFix =
    checkSummary.failed.length > 0 ||
    (latestMarker !== null && latestMarker.marker.verdict === 'request_changes');

  if (needsFix) {
    if (stateEntry?.lastHandledSha === pr.headRefOid) {
      return { action: 'wait', reason: `Already attempted fix for SHA ${pr.headRefOid.slice(0, 12)}` };
    }
    const rounds = stateEntry?.rounds ?? 0;
    if (rounds >= maxRounds) {
      return { action: 'pause_cap', reason: `Reached max automated rounds (${maxRounds})` };
    }
    return {
      action: 'fix',
      reason:
        checkSummary.failed.length > 0
          ? `Failing checks: ${checkSummary.failed.map((f) => f.name).join(', ')}`
          : 'ChatGPT reviewer requested changes',
      failingChecks: checkSummary.failed,
      reviewBody: latestMarker?.body || '',
    };
  }

  if (
    checkSummary.passedAll &&
    checkSummary.aiReviewPassed &&
    latestMarker?.marker?.verdict === 'approve'
  ) {
    return { action: 'merge', reason: 'CI and ChatGPT review passed' };
  }

  return { action: 'wait', reason: 'Waiting for ChatGPT review on current SHA' };
}

export function buildFixPrompt(pr, decision) {
  return `You are resuming Synpler work on PR #${pr.number} (branch \`${pr.headRefName}\`, SHA \`${pr.headRefOid}\`).

Reason triggered: ${decision.reason}

### Latest Review / Findings
${decision.reviewBody || '(Check CI failure logs via `gh pr checks`.)'}

### Instructions
1. Read the findings and inspect the relevant source files + tests + \`docs/\`.
2. Fix all valid issues cleanly without weakening tests or product guarantees.
3. Update \`docs/05-DECISIONS.md\` and \`docs/06-STATUS.md\` in the same work cycle if any implementation, decision, or status changed.
4. Run \`pnpm check\` and \`pnpm build\` locally (plus any relevant Playwright spec if browser code changed).
5. Commit and push your fixes to \`${pr.headRefName}\` ONLY (never push directly to \`main\`), and update the PR description if test results changed.
6. If resolving an issue requires a product decision or credentials you do not have, stop and explain clearly without pushing.`;
}
