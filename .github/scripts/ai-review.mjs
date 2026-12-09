import fs from 'node:fs';
import { PROTECTED_PATH_PATTERNS } from '../../tools/handshake/lib.mjs';

const GITHUB_API = 'https://api.github.com';
const REVIEW_MARKER_PREFIX = '<!-- synpler-chatgpt-review:v1 ';
const CHECK_NAME = 'chatgpt-review';

const {
  GITHUB_TOKEN,
  OPENAI_API_KEY,
  OPENAI_REVIEW_MODEL = 'gpt-4.1',
  PR_NUMBER,
  HEAD_SHA,
  REPOSITORY,
} = process.env;

if (!GITHUB_TOKEN || !PR_NUMBER || !HEAD_SHA || !REPOSITORY) {
  console.error('Missing required GitHub environment variables.');
  process.exit(1);
}

const ghHeaders = {
  Authorization: `Bearer ${GITHUB_TOKEN}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'Content-Type': 'application/json',
};

async function ghApi(path, init = {}) {
  const res = await fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: { ...ghHeaders, ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GitHub API ${init.method || 'GET'} ${path} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

async function upsertCheckRun(conclusion, title, summary) {
  await ghApi(`/repos/${REPOSITORY}/check-runs`, {
    method: 'POST',
    body: JSON.stringify({
      name: CHECK_NAME,
      head_sha: HEAD_SHA,
      status: 'completed',
      conclusion,
      output: { title, summary },
    }),
  });
}

function readSafe(filePath, maxChars = 16000) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n... [truncated]` : text;
  } catch {
    return '';
  }
}

function isBinaryOrLock(filePath) {
  return (
    filePath === 'pnpm-lock.yaml' ||
    filePath === 'spikes/pnpm-lock.yaml' ||
    /\.(wav|mp3|flac|ogg|bin|png|jpg|zip|ico)$/i.test(filePath)
  );
}

async function syncOwnerLabel(needsOwner) {
  const labelName = 'needs-owner-approval';
  if (needsOwner) {
    try {
      await ghApi(`/repos/${REPOSITORY}/labels`, {
        method: 'POST',
        body: JSON.stringify({
          name: labelName,
          color: 'd97706',
          description: 'Blocked until owner approves product decision, trade-off, or workflow change',
        }),
      });
    } catch {
      // Label may already exist
    }
    await ghApi(`/repos/${REPOSITORY}/issues/${PR_NUMBER}/labels`, {
      method: 'POST',
      body: JSON.stringify({ labels: [labelName] }),
    });
  } else {
    try {
      await ghApi(
        `/repos/${REPOSITORY}/issues/${PR_NUMBER}/labels/${encodeURIComponent(labelName)}`,
        { method: 'DELETE' },
      );
    } catch {
      // Label may not exist on PR
    }
  }
}

async function main() {
  if (!OPENAI_API_KEY) {
    await upsertCheckRun(
      'action_required',
      'OpenAI API key missing',
      'Set the `OPENAI_API_KEY` repository secret under Settings -> Secrets and variables -> Actions so ChatGPT PR reviews can run.',
    );
    console.error('OPENAI_API_KEY secret is not configured.');
    process.exit(1);
  }

  const pr = await ghApi(`/repos/${REPOSITORY}/pulls/${PR_NUMBER}`);
  const files = await ghApi(`/repos/${REPOSITORY}/pulls/${PR_NUMBER}/files?per_page=100`);

  const protectedFiles = files
    .map((f) => f.filename)
    .filter((name) => PROTECTED_PATH_PATTERNS.some((re) => re.test(name)));

  let diffBudget = 85000;
  const diffSections = [];
  for (const f of files) {
    if (isBinaryOrLock(f.filename) || !f.patch) {
      diffSections.push(`### ${f.filename} (${f.status}, +${f.additions}/-${f.deletions}) [patch omitted]`);
      continue;
    }
    const entry = `### ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n\`\`\`diff\n${f.patch}\n\`\`\``;
    if (diffBudget - entry.length < 0) {
      diffSections.push(`### ${f.filename} (${f.status}) [truncated for token budget]`);
    } else {
      diffBudget -= entry.length;
      diffSections.push(entry);
    }
  }

  const startHere = readSafe('docs/00-START-HERE.md', 8000);
  const decisions = readSafe('docs/05-DECISIONS.md', 14000);
  const status = readSafe('docs/06-STATUS.md', 12000);

  const systemPrompt = `You are the independent senior reviewer (ChatGPT) for the Synpler project.
Review this Pull Request strictly against the repository's rules, architecture, decisions, and status tracker.
Check specifically:
1. Code correctness, edge cases, security (no secrets, fork/input safety, SHA-256 64-char hash compatibility), and clean module boundaries.
2. Documentation sync: are docs/05-DECISIONS.md and docs/06-STATUS.md updated if meaningful implementation/architecture/decision/milestone/status changes occurred? Set docs_in_sync=false if docs are stale.
3. PR description evidence: does the PR describe test results and changes clearly?
4. Owner decision gate: set requires_owner_approval=true if the PR alters product specs in docs/01-PRODUCT.md, changes licenses/heavy dependencies, alters CI/security workflows, or makes significant product trade-offs.`;

  const userPrompt = `## PR #${PR_NUMBER}: ${pr.title}
Author: ${pr.user?.login}
Head SHA: ${HEAD_SHA}
Protected files touched: ${protectedFiles.length ? protectedFiles.join(', ') : 'none'}

### PR Description
${pr.body || '(empty)'}

### docs/00-START-HERE.md
${startHere}

### docs/05-DECISIONS.md
${decisions}

### docs/06-STATUS.md
${status}

### Changed Files & Diff
${diffSections.join('\n\n')}`;

  const schema = {
    type: 'object',
    additionalProperties: false,
    required: [
      'verdict',
      'requires_owner_approval',
      'owner_approval_reason',
      'docs_in_sync',
      'summary',
      'findings',
    ],
    properties: {
      verdict: { type: 'string', enum: ['approve', 'request_changes'] },
      requires_owner_approval: { type: 'boolean' },
      owner_approval_reason: { type: ['string', 'null'] },
      docs_in_sync: { type: 'boolean' },
      summary: { type: 'string' },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['path', 'line', 'severity', 'comment'],
          properties: {
            path: { type: 'string' },
            line: { type: ['integer', 'null'] },
            severity: { type: 'string', enum: ['blocking', 'suggestion'] },
            comment: { type: 'string' },
          },
        },
      },
    },
  };

  const oaiRes = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: OPENAI_REVIEW_MODEL,
      input: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'synpler_pr_review',
          strict: true,
          schema,
        },
      },
    }),
  });

  const oaiRaw = await oaiRes.text();
  if (!oaiRes.ok) {
    await upsertCheckRun('failure', 'OpenAI review request failed', oaiRaw.slice(0, 2000));
    throw new Error(`OpenAI API failed (${oaiRes.status}): ${oaiRaw}`);
  }

  const oaiJson = JSON.parse(oaiRaw);
  const outputText =
    oaiJson.output_text ||
    oaiJson.output?.flatMap((o) => o.content || []).find((c) => c.type === 'output_text')?.text;
  if (!outputText) {
    throw new Error('OpenAI Responses API returned empty output_text.');
  }

  const review = JSON.parse(outputText);
  const needsOwner = Boolean(review.requires_owner_approval || protectedFiles.length > 0);
  const passed = review.verdict === 'approve' && review.docs_in_sync;

  await syncOwnerLabel(needsOwner);

  const markerPayload = JSON.stringify({
    headSha: HEAD_SHA,
    verdict: passed ? 'approve' : 'request_changes',
    requires_owner_approval: needsOwner,
    docs_in_sync: review.docs_in_sync,
    blocking_count: review.findings.filter((f) => f.severity === 'blocking').length,
  });

  const findingsMarkdown =
    review.findings.length === 0
      ? 'No findings.'
      : review.findings
          .map(
            (f) =>
              `- **[${f.severity.toUpperCase()}]** \`${f.path}${f.line ? `:${f.line}` : ''}\`: ${f.comment}`,
          )
          .join('\n');

  const reviewBody = [
    `${REVIEW_MARKER_PREFIX}${markerPayload} -->`,
    `### ChatGPT Independent Review (\`${OPENAI_REVIEW_MODEL}\`)`,
    `- **Verdict:** \`${passed ? 'APPROVE' : 'REQUEST_CHANGES'}\``,
    `- **Docs in sync:** \`${review.docs_in_sync}\``,
    `- **Owner approval required:** \`${needsOwner}\`${needsOwner && review.owner_approval_reason ? ` (${review.owner_approval_reason})` : ''}`,
    '',
    review.summary,
    '',
    '#### Findings',
    findingsMarkdown,
  ].join('\n');

  const reviewEvent = passed ? 'APPROVE' : 'REQUEST_CHANGES';
  try {
    await ghApi(`/repos/${REPOSITORY}/pulls/${PR_NUMBER}/reviews`, {
      method: 'POST',
      body: JSON.stringify({ commit_id: HEAD_SHA, event: reviewEvent, body: reviewBody }),
    });
  } catch (err) {
    // Fallback to COMMENT review if repository settings forbid Actions from approving PRs
    if (reviewEvent === 'APPROVE') {
      await ghApi(`/repos/${REPOSITORY}/pulls/${PR_NUMBER}/reviews`, {
        method: 'POST',
        body: JSON.stringify({ commit_id: HEAD_SHA, event: 'COMMENT', body: reviewBody }),
      });
    } else {
      throw err;
    }
  }

  await upsertCheckRun(
    passed ? 'success' : 'failure',
    passed ? 'ChatGPT Review Passed' : 'ChatGPT Review Requested Changes',
    `${review.summary}\n\n${findingsMarkdown}`.slice(0, 65000),
  );

  if (!passed) {
    console.log('Review requested changes; check run marked failure cleanly.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
