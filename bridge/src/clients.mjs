// Thin HTTP clients for Port, LaunchDarkly and GitHub. No dependencies (Node 20+ fetch).
import { createHmac, timingSafeEqual } from 'node:crypto';

async function call(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : undefined; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(`${method} ${url} -> ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function verifyHmac(secret, rawBody, signature, { prefix = '' } = {}) {
  if (!secret) return true; // verification disabled (local testing only)
  if (!signature) return false;
  const expected = prefix + createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class PortClient {
  constructor({ clientId, clientSecret, apiUrl = 'https://api.port.io', dryRun = false, log = console.log }) {
    Object.assign(this, { clientId, clientSecret, apiUrl: apiUrl.replace(/\/$/, ''), dryRun, log });
    this.token = null;
    this.tokenExpires = 0;
  }

  async auth() {
    if (this.token && Date.now() < this.tokenExpires - 60_000) return this.token;
    const r = await call(`${this.apiUrl}/v1/auth/access_token`, {
      method: 'POST',
      body: { clientId: this.clientId, clientSecret: this.clientSecret },
    });
    this.token = r.accessToken;
    this.tokenExpires = Date.now() + (r.expiresIn ?? 3600) * 1000;
    return this.token;
  }

  /** Create or merge-update an entity. Only the properties given are changed. */
  async upsert(blueprint, entity) {
    if (this.dryRun) {
      this.log(`[port dry-run] upsert ${blueprint}/${entity.identifier}`, JSON.stringify(entity));
      return entity;
    }
    const token = await this.auth();
    return call(`${this.apiUrl}/v1/blueprints/${blueprint}/entities?upsert=true&merge=true`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: entity,
    });
  }

  async get(blueprint, identifier) {
    if (this.dryRun) return null;
    const token = await this.auth();
    try {
      const r = await call(`${this.apiUrl}/v1/blueprints/${blueprint}/entities/${encodeURIComponent(identifier)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return r.entity;
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
}

export class LdClient {
  constructor({ apiToken, baseUrl = 'https://app.launchdarkly.com', projectKey, dryRun = false, log = console.log }) {
    Object.assign(this, { apiToken, baseUrl: baseUrl.replace(/\/$/, ''), projectKey, dryRun, log });
  }

  req(path, opts = {}) {
    return call(`${this.baseUrl}/api/v2${path}`, {
      ...opts,
      headers: { Authorization: this.apiToken, 'LD-API-Version': 'beta', ...(opts.headers ?? {}) },
    });
  }

  /** Release Autopilot deploy signal. Returns { outcome: 'recorded' | 'pending' }. */
  async signalDeploy({ repo, environment, sha, applicationKey }) {
    const body = { repoFullName: repo, environmentKey: environment, deploymentTrigger: sha };
    if (applicationKey) body.applicationKey = applicationKey;
    if (this.dryRun) {
      this.log('[ld dry-run] signal-deploy', JSON.stringify(body));
      return { outcome: 'recorded', dryRun: true };
    }
    return this.req(`/projects/${this.projectKey}/automated-rollout-configs/signal-deploy`, { method: 'POST', body });
  }

  /** Most recent environment release for a flag, or null. */
  async latestRelease(flagKey, environment) {
    if (this.dryRun) return null;
    const r = await this.req(
      `/projects/${this.projectKey}/flags/${flagKey}/environments/${environment}/releases?limit=1`,
    );
    return r.items?.[0] ?? null;
  }

  async stopRelease({ flagKey, environment, releaseId, resolution, comment }) {
    const body = { resolution: resolution ?? 'roll_back_all_phases_and_remove_pending_phases' };
    if (comment) body.comment = comment;
    if (this.dryRun) {
      this.log('[ld dry-run] stop release', flagKey, environment, releaseId, JSON.stringify(body));
      return { dryRun: true };
    }
    return this.req(
      `/projects/${this.projectKey}/flags/${flagKey}/environments/${environment}/releases/${releaseId}/stop`,
      { method: 'PUT', body },
    );
  }

  flagUrl(flagKey, environment) {
    return `${this.baseUrl}/projects/${this.projectKey}/flags/${flagKey}/targeting?env=${environment}`;
  }
}

export class GitHubClient {
  constructor({ token, dryRun = false, log = console.log }) {
    Object.assign(this, { token, dryRun, log });
  }

  /**
   * Posts a PR comment. Autopilot only acts on @launchdarkly commands from a GitHub user
   * whose account is connected to a LaunchDarkly member, so this token must belong to one.
   */
  async comment(repo, prNumber, body) {
    if (this.dryRun) {
      this.log(`[github dry-run] comment on ${repo}#${prNumber}:`, body);
      return { html_url: 'dry-run' };
    }
    return call(`https://api.github.com/repos/${repo}/issues/${prNumber}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json' },
      body: { body },
    });
  }

  api(method, path, body) {
    return call(`https://api.github.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json' },
      body,
    });
  }

  /** Branches from the default branch, commits the given files and opens a PR. */
  async openPr({ repo, branch, files, message, title, body }) {
    if (this.dryRun) {
      this.log(`[github dry-run] open PR on ${repo} from ${branch}: ${title}`);
      return { html_url: 'dry-run', number: 0 };
    }
    const { default_branch: base } = await this.api('GET', `/repos/${repo}`);
    const head = await this.api('GET', `/repos/${repo}/git/ref/heads/${base}`);
    await this.api('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: head.object.sha });
    for (const [path, content] of Object.entries(files)) {
      let sha;
      try {
        sha = (await this.api('GET', `/repos/${repo}/contents/${path}?ref=${branch}`)).sha;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      await this.api('PUT', `/repos/${repo}/contents/${path}`, {
        message, branch, sha, content: Buffer.from(content).toString('base64'),
      });
    }
    return this.api('POST', `/repos/${repo}/pulls`, { title, body, head: branch, base });
  }
}
