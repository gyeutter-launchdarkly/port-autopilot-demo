// Parses comments posted by the Release Autopilot GitHub app (launchdarkly[bot]).
// Formats are taken from real Autopilot PRs (Dec 2026). Autopilot has no API for
// its proposals, so the PR comment is the only source. Keep this parser forgiving.

export const AUTOPILOT_LOGIN = 'launchdarkly[bot]';

const firstMatch = (text, re) => {
  const m = text.match(re);
  return m ? m[1].trim() : undefined;
};

// Rows of the first markdown table that follows a "### <heading>" line.
function tableAfter(body, heading) {
  const idx = body.indexOf(`### ${heading}`);
  if (idx === -1) return [];
  const lines = body.slice(idx).split('\n').slice(1);
  const rows = [];
  let started = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('|')) {
      started = true;
      rows.push(t.slice(1, -1).split('|').map((c) => c.trim()));
    } else if (started) break;
  }
  return rows.slice(2); // drop the header and the |---| separator
}

const stripCode = (s) => s.replace(/^\[?`?|`?\]?(\(.*\))?$/g, '').replace(/`/g, '');

/**
 * Returns null for comments that are not plan state (help text, refine prompts),
 * otherwise { kind, flagKey, rationale, ... } where kind is one of:
 *   proposed        a flag and release plan were recommended
 *   no_flag_needed  "LaunchDarkly suggests no changes"
 *   applied         "Plan applied." with the created flag and rollout config ID
 *   rejected        the plan was declined
 *   question        Autopilot asked a question and waits for an answer
 *   failed          Autopilot could not finish the work (it suggests a replan)
 */
export function parseAutopilotComment(body) {
  if (!body) return null;
  const reviewUrl = firstMatch(body, /\((https:\/\/app\.launchdarkly\.com\/review\/[^)\s]+)\)/);
  const commitSha = firstMatch(body, /Last updated for commit \[`([0-9a-f]+)`\]/);

  if (/\*\*Plan applied\.\*\*/.test(body)) {
    const flagKey = firstMatch(body, /LaunchDarkly created `([^`]+)`/);
    const configRows = tableAfter(body, 'Created Release Configurations');
    const summary = body.split('\n').slice(2).join('\n').split('### ')[0].trim();
    return {
      kind: 'applied',
      flagKey,
      rolloutConfigId: configRows[0] ? stripCode(configRows[0][1]) : undefined,
      flagReleasePlan: configRows[0] ? firstMatch(configRows[0][0], /\[([^\]]+)\]/) ?? configRows[0][0] : undefined,
      summary,
      reviewUrl,
      commitSha,
    };
  }

  const lead = (text) => text.split(/\n\s*\n/).slice(0, 2).join('\n\n').replace(/\*\*/g, '').trim();
  if (/^❓ \*\*LaunchDarkly\*\* has a question/.test(body)) {
    return { kind: 'question', rationale: lead(body.split('\n').slice(1).join('\n').split('Reply `@launchdarkly')[0]), reviewUrl, commitSha };
  }
  if (/^⚠️ \*\*LaunchDarkly .*could not finish/.test(body)) {
    return { kind: 'failed', rationale: lead(body.split('[Continue in LaunchDarkly]')[0]), reviewUrl, commitSha };
  }

  if (/\*\*LaunchDarkly suggests no changes\*\*/.test(body)) {
    const rationale = body
      .split('\n')
      .slice(1)
      .join('\n')
      .split('[Continue in LaunchDarkly]')[0]
      .trim();
    return { kind: 'no_flag_needed', rationale, reviewUrl, commitSha };
  }

  if (/rejected|declined/i.test(firstMatch(body, /^\*\*([^*]+)\*\*/) ?? '')) {
    return { kind: 'rejected', reviewUrl, commitSha };
  }

  const flagKey = firstMatch(body, /\*\*Feature flag recommended:\*\*\s*`([^`]+)`/);
  if (flagKey) {
    const flagRow = tableAfter(body, 'Proposed Feature Flag')[0];
    const envRows = tableAfter(body, 'Proposed Release Plan');
    return {
      kind: 'proposed',
      flagKey,
      flagType: flagRow?.[1],
      flagDescription: flagRow?.[2],
      suggestedRelease: firstMatch(body, /\*\*Suggested release:\*\*\s*(.+)/),
      rationale: firstMatch(body, /\*\*Rationale:\*\*\s*(.+)/),
      flagReleasePlan: firstMatch(body, /Flag release plan:\s*`([^`]+)`/),
      environments: envRows.map((r) => stripCode(r[1])).filter(Boolean),
      environmentReleasePlans: Object.fromEntries(envRows.map((r) => [stripCode(r[1]), stripCode(r[2])])),
      reviewUrl,
      commitSha,
    };
  }
  return null;
}

/** Port identifiers: keep letters, digits, - and _. */
export const portId = (...parts) => parts.join('_').replace(/[^A-Za-z0-9_-]/g, '_');

export const planId = (repoFullName, prNumber) => portId(repoFullName.replace('/', '_'), String(prNumber));
