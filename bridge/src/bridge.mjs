// The bridge's logic, kept free of HTTP plumbing so it can be tested directly.
//
//   GitHub webhooks  ──► autopilotPlan entities in Port   (Autopilot proposal, checks, merge)
//   LD webhooks/poll ──► ldRelease entities in Port       (guarded rollout status)
//   Port workflows   ──► /actions/*                       (approve, signal deploy, stop, comment)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { AUTOPILOT_LOGIN, parseAutopilotComment, planId, portId } from './parse.mjs';
import { CHANGES } from './changes.mjs';

const COMMAND_RE = /^(approve( flag| release)?|reject( flag| release only)?|revert|replan( .+)?|refine .+)$/s;
const now = () => new Date().toISOString();

export class Bridge {
  constructor({ port, ld, gh, stateFile, log = console.log, retryDelayMs = 15_000 }) {
    Object.assign(this, { port, ld, gh, stateFile, log, retryDelayMs });
    // Flags we are watching for release status, keyed by plan identifier.
    this.tracked = stateFile && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
    this.lastRelease = {};
  }

  save() {
    if (this.stateFile) writeFileSync(this.stateFile, JSON.stringify(this.tracked, null, 2));
  }

  // ---------- GitHub ----------

  async onGitHubEvent(event, payload) {
    const repo = payload.repository?.full_name;
    const service = payload.repository?.name;
    if (!repo) return { ignored: 'no repository' };

    if (event === 'issue_comment' && payload.action !== 'deleted') {
      if (!payload.issue?.pull_request || payload.comment?.user?.login !== AUTOPILOT_LOGIN) {
        return { ignored: 'not an Autopilot PR comment' };
      }
      return this.onAutopilotComment(repo, service, payload.issue, payload.comment);
    }

    if (event === 'check_run') {
      const run = payload.check_run;
      if (run?.app?.slug !== 'launchdarkly') return { ignored: 'not a LaunchDarkly check' };
      const results = [];
      for (const pr of run.pull_requests ?? []) {
        const id = planId(repo, pr.number);
        const existing = await this.port.get('autopilotPlan', id);
        const checks = { ...(existing?.properties?.checks ?? {}) };
        checks[run.name.replace(/^LaunchDarkly \/ /, '')] = {
          status: run.status,
          conclusion: run.conclusion,
          title: run.output?.title ?? null,
        };
        results.push(await this.upsertPlan(id, repo, service, pr.number, { checks }));
      }
      return { updated: results.length };
    }

    if (event === 'pull_request') {
      const pr = payload.pull_request;
      const id = planId(repo, pr.number);
      if (payload.action === 'opened' || payload.action === 'reopened' || payload.action === 'ready_for_review') {
        // Placeholder so the PR shows in Port while Autopilot is still analyzing.
        const existing = await this.port.get('autopilotPlan', id);
        if (existing) return { ignored: 'plan exists' };
        return this.upsertPlan(id, repo, service, pr.number, { prUrl: pr.html_url, merged: false }, pr.title);
      }
      if (payload.action === 'closed' && pr.merged) {
        const plan = this.tracked[id];
        const result = await this.upsertPlan(id, repo, service, pr.number, {
          merged: true,
          mergeSha: pr.merge_commit_sha,
        });
        if (plan) {
          plan.merged = true;
          this.save();
        }
        return result;
      }
    }
    return { ignored: `${event}.${payload.action ?? ''}` };
  }

  async onAutopilotComment(repo, service, issue, comment) {
    const parsed = parseAutopilotComment(comment.body);
    if (!parsed) return { ignored: 'comment is not plan state' };
    const id = planId(repo, issue.number);
    const props = {
      prUrl: issue.pull_request.html_url ?? issue.html_url,
      lastCommentUrl: comment.html_url,
      reviewUrl: parsed.reviewUrl,
      headSha: parsed.commitSha,
    };

    if (parsed.kind === 'proposed') {
      Object.assign(props, {
        status: 'proposed',
        flagKey: parsed.flagKey,
        rationale: parsed.rationale,
        environments: parsed.environments,
        releasePlan: [
          ...(parsed.suggestedRelease ? [parsed.suggestedRelease, ''] : []),
          '| Order | Environment | Environment release plan |',
          '|---|---|---|',
          ...parsed.environments.map((e, i) => `| ${i + 1} | \`${e}\` | \`${parsed.environmentReleasePlans[e] ?? ''}\` |`),
        ].join('\n'),
      });
      this.tracked[id] = { ...(this.tracked[id] ?? {}), repo, service, prNumber: issue.number, flagKey: parsed.flagKey, environments: parsed.environments };
      this.save();
    } else if (parsed.kind === 'applied') {
      Object.assign(props, { status: 'applied', flagKey: parsed.flagKey, rolloutConfigId: parsed.rolloutConfigId });
      const t = (this.tracked[id] = { ...(this.tracked[id] ?? {}), repo, service, prNumber: issue.number, flagKey: parsed.flagKey });
      t.rolloutConfigId = parsed.rolloutConfigId;
      t.applied = true;
      this.save();
    } else if (parsed.kind === 'no_flag_needed') {
      Object.assign(props, { status: 'no_flag_needed', rationale: parsed.rationale });
    } else if (parsed.kind === 'question' || parsed.kind === 'failed') {
      // Needs a person on the PR: answer the question, or reply `@launchdarkly replan`.
      Object.assign(props, { status: parsed.kind, rationale: parsed.rationale });
    } else if (parsed.kind === 'rejected') {
      props.status = 'rejected';
      delete this.tracked[id];
      this.save();
    }
    for (const k of Object.keys(props)) if (props[k] === undefined) delete props[k];
    return this.upsertPlan(id, repo, service, issue.number, props, issue.title);
  }

  upsertPlan(id, repo, service, prNumber, properties, title) {
    const entity = {
      identifier: id,
      properties: { repo, prNumber, ...properties, updatedAt: now() },
      relations: { service },
    };
    if (title) entity.title = `#${prNumber} ${title}`;
    return this.port.upsert('autopilotPlan', entity);
  }

  // ---------- LaunchDarkly ----------

  /** LD webhook payloads are change-history entries. Poll any tracked flag they mention. */
  async onLdWebhook(payload) {
    const resources = [
      ...(payload.target?.resources ?? []),
      ...(payload.accesses ?? []).map((a) => a.resource ?? ''),
    ].join(' ');
    const keys = new Set([...resources.matchAll(/:flag\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]));
    const hits = Object.entries(this.tracked).filter(([, t]) => keys.has(t.flagKey));
    for (const [id, t] of hits) await this.pollPlan(id, t);
    return { flags: [...keys], polled: hits.length };
  }

  /**
   * Webhooks can be missed (a tunnel blip returns 530 and GitHub does not retry), so compare
   * each open PR's latest Autopilot comment with what Port has, and replay it if Port is behind.
   */
  async reconcile(repo) {
    const service = repo.split('/')[1];
    for (const pr of await this.gh.api('GET', `/repos/${repo}/pulls?state=open&per_page=50`)) {
      const comments = await this.gh.api('GET', `/repos/${repo}/issues/${pr.number}/comments?per_page=100`);
      // Autopilot edits its proposal comment on a replan, so order by last update, not creation.
      const latest = comments
        .filter((c) => c.user?.login === AUTOPILOT_LOGIN && parseAutopilotComment(c.body))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
        .at(-1);
      const id = planId(repo, pr.number);
      const plan = await this.port.get('autopilotPlan', id);
      if (!plan) await this.upsertPlan(id, repo, service, pr.number, { prUrl: pr.html_url, merged: false }, pr.title);
      const seen = plan?.properties?.updatedAt ?? '';
      if (latest && (plan?.properties?.lastCommentUrl !== latest.html_url || latest.updated_at > seen)) {
        this.log(`${repo}#${pr.number}: Port missed an Autopilot comment; replaying it`);
        await this.onAutopilotComment(repo, service, { number: pr.number, title: pr.title, html_url: pr.html_url, pull_request: { html_url: pr.html_url } }, latest);
      }
    }
  }

  async pollAll() {
    for (const [id, t] of Object.entries(this.tracked)) {
      if (!t.applied || t.done) continue;
      try {
        await this.pollPlan(id, t);
      } catch (e) {
        this.log(`poll ${id} failed: ${e.message}`);
      }
    }
  }

  async pollPlan(id, t) {
    for (const env of t.environments ?? []) {
      const rel = await this.ld.latestRelease(t.flagKey, env);
      if (!rel) continue;
      const phases = rel.phases ?? [];
      const phase = phases[rel.currentPhaseIndex ?? -1] ?? phases.findLast?.((p) => p.metricStatuses) ?? null;
      const metricStatuses = phase?.metricStatuses ?? {};
      const props = {
        flagKey: t.flagKey,
        environment: env,
        releaseId: rel.id,
        status: rel.status,
        statusReason: rel.statusReason ?? '',
        currentPhase:
          rel.currentPhaseIndex == null ? (rel.status === 'completed' ? 'done' : '—') : `${rel.currentPhaseIndex + 1} of ${phases.length}`,
        rollout: describeRollout(rel, phase),
        guardrails: Object.entries(metricStatuses).map(([m, st]) => `${m}: ${st}`).join(', '),
        regressedMetrics: Object.entries(metricStatuses).filter(([, st]) => st !== 'ok').map(([m]) => m).join(', '),
        ldUrl: this.ld.flagUrl(t.flagKey, env),
      };
      const key = portId(t.flagKey, env);
      const fingerprint = JSON.stringify(props);
      if (this.lastRelease[key] === fingerprint) continue;
      this.lastRelease[key] = fingerprint;
      await this.port.upsert('ldRelease', {
        identifier: key,
        title: `${t.flagKey} · ${env}`,
        properties: { ...props, updatedAt: now() },
        relations: { plan: id, service: t.service },
      });
      this.log(`ldRelease ${key}: ${rel.status} ${rel.statusReason ?? ''}`);
    }
    // Stop polling once every environment's release has finished (completed or reverted).
    const finished = (t.environments ?? []).every((env) => /"status":"(completed|reverted)"/.test(this.lastRelease[portId(t.flagKey, env)] ?? ''));
    if (finished && !t.done) {
      t.done = true;
      this.save();
    }
  }

  // ---------- Actions called by Port workflows ----------

  async approve({ repo, prNumber, command = 'approve', approver }) {
    prNumber = Number(prNumber);
    const cmd = String(command).trim();
    if (!repo || !prNumber) throw httpError(400, 'repo and prNumber are required');
    if (!COMMAND_RE.test(cmd)) throw httpError(400, `unsupported command: ${cmd}`);
    // The command must be the whole comment: Autopilot treats any extra words as a
    // free-form request instead of running the command. Port's audit log records the approver.
    const c = await this.gh.comment(repo, prNumber, `@launchdarkly ${cmd}`);
    this.log(`${repo}#${prNumber}: @launchdarkly ${cmd}${approver ? ` (by ${approver} in Port)` : ''}`);
    return { commentUrl: c.html_url };
  }

  async signalDeploy({ repo, environment = 'production', sha, applicationKey }) {
    if (!repo || !sha) throw httpError(400, 'repo and sha are required');
    const r = await this.ld.signalDeploy({ repo, environment, sha, applicationKey });
    if (r.outcome === 'pending') {
      // LD hasn't recorded the merge yet. Port's webhook node times out in 10s, so retry in the background.
      this.retrySignal({ repo, environment, sha, applicationKey }, 8);
    }
    return { outcome: r.outcome };
  }

  retrySignal(args, attemptsLeft) {
    if (attemptsLeft <= 0) return this.log(`signal-deploy for ${args.sha} never recorded`);
    setTimeout(async () => {
      try {
        const r = await this.ld.signalDeploy(args);
        this.log(`signal-deploy retry ${args.sha}: ${r.outcome}`);
        if (r.outcome === 'pending') this.retrySignal(args, attemptsLeft - 1);
      } catch (e) {
        this.log(`signal-deploy retry failed: ${e.message}`);
        this.retrySignal(args, attemptsLeft - 1);
      }
    }, this.retryDelayMs).unref?.();
  }

  async stopRelease({ flagKey, environment, releaseId, resolution }) {
    if (!flagKey || !environment || !releaseId) throw httpError(400, 'flagKey, environment and releaseId are required');
    await this.ld.stopRelease({ flagKey, environment, releaseId, resolution, comment: 'Stopped from Port' });
    const hit = Object.entries(this.tracked).find(([, t]) => t.flagKey === flagKey);
    if (hit) await this.pollPlan(...hit);
    return { stopped: releaseId };
  }

  /** Opens one of the prepared demo changes as a PR, the way a coding agent would. */
  async openPr({ repo, change = 'dynamic-service-fee', requestedBy }) {
    const c = CHANGES[change];
    if (!repo) throw httpError(400, 'repo is required');
    if (!c) throw httpError(400, `unknown change: ${change} (known: ${Object.keys(CHANGES).join(', ')})`);
    // Port sometimes fires a self-serve run twice. Reuse an open PR for the same change.
    const open = await this.gh.api('GET', `/repos/${repo}/pulls?state=open&per_page=100`);
    const existing = open.find((p) => p.head.ref.startsWith(`${change}-`));
    if (existing) {
      this.log(`${repo}#${existing.number}: "${c.title}" is already open; not opening another`);
      return { prUrl: existing.html_url, prNumber: existing.number, existing: true };
    }
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(4, 12);
    const pr = await this.gh.openPr({
      repo,
      branch: `${change}-${stamp}`,
      files: c.files,
      message: c.commit,
      title: c.title,
      body: `${c.body}\n\n_Opened from Port${requestedBy ? ` by ${requestedBy}` : ''}._`,
    });
    this.log(`${repo}#${pr.number}: opened "${c.title}" from Port`);
    return { prUrl: pr.html_url, prNumber: pr.number };
  }

  /**
   * Merges a PR once Autopilot is done with it: the plan is applied (or no flag was needed)
   * and every LaunchDarkly check passed. Lets the whole factory run from Port.
   */
  async mergePr({ repo, prNumber }) {
    prNumber = Number(prNumber);
    if (!repo || !prNumber) throw httpError(400, 'repo and prNumber are required');
    const plan = await this.port.get('autopilotPlan', planId(repo, prNumber));
    const status = plan?.properties?.status;
    if (!['applied', 'no_flag_needed'].includes(status)) {
      throw httpError(409, `Autopilot has not finished with #${prNumber} (plan status: ${status ?? 'none'})`);
    }
    const pr = await this.gh.api('GET', `/repos/${repo}/pulls/${prNumber}`);
    const { check_runs: runs } = await this.gh.api('GET', `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`);
    const ld = runs.filter((r) => r.app?.slug === 'launchdarkly');
    const failing = ld.filter((r) => r.status !== 'completed' || !['success', 'neutral', 'skipped'].includes(r.conclusion));
    if (!ld.length || failing.length) {
      throw httpError(409, `LaunchDarkly checks not passing on ${pr.head.sha.slice(0, 7)}: ${failing.map((r) => `${r.name}=${r.conclusion ?? r.status}`).join(', ') || 'none reported'}`);
    }
    const m = await this.gh.api('PUT', `/repos/${repo}/pulls/${prNumber}/merge`, { merge_method: 'merge' });
    this.log(`${repo}#${prNumber}: merged from Port (${m.sha.slice(0, 7)})`);
    return { merged: true, sha: m.sha };
  }

  /** Forget tracked plans (used by scripts/reset-demo.mjs). */
  reset() {
    const forgot = Object.keys(this.tracked).length;
    this.tracked = {};
    this.lastRelease = {};
    this.save();
    return { forgot };
  }

  async prComment({ repo, prNumber, body }) {
    prNumber = Number(prNumber);
    if (!repo || !prNumber || !body) throw httpError(400, 'repo, prNumber and body are required');
    const c = await this.gh.comment(repo, prNumber, body);
    return { commentUrl: c.html_url };
  }
}

/** "step 2 of 3 · 25%" for an in-flight guarded rollout; "100%" or "rolled back" once it ends. */
export function describeRollout(rel, phase) {
  if (rel.status === 'completed') return '100% · complete';
  if (rel.status === 'reverted') return 'rolled back to 0%';
  const steps = phase?.steps ?? [];
  const i = phase?.currentStepIndex;
  if (i == null || !steps[i]) return rel.status;
  return `step ${i + 1} of ${steps.length} · ${steps[i].allocation / 1000}%`;
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
