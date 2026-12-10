#!/usr/bin/env node
// Applies the Port side of the Port × Release Autopilot demo.
// Node 20+, no dependencies.
//
//   node apply.mjs --dry-run
//   node apply.mjs [--repo owner/name] [--approver you@co.com] [--repo2 owner/other]
//
// Reads PORT_CLIENT_ID, PORT_CLIENT_SECRET, PORT_API_URL, BRIDGE_URL, BRIDGE_TOKEN,
// GITHUB_INTEGRATION_ID, DEMO_REPO, DEMO_APPROVER_EMAIL, DEMO_REPO_2 from the
// environment or ../.env (environment wins).

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

// --- config -----------------------------------------------------------------
function loadDotEnv(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}
const env = { ...loadDotEnv(join(here, "..", ".env")), ...process.env };
const cfg = {
  api: (env.PORT_API_URL || "https://api.port.io").replace(/\/$/, ""),
  clientId: env.PORT_CLIENT_ID,
  clientSecret: env.PORT_CLIENT_SECRET,
  bridgeUrl: env.BRIDGE_URL,
  bridgeToken: env.BRIDGE_TOKEN,
  githubIntegrationId: env.GITHUB_INTEGRATION_ID,
  repo: arg("--repo") || env.DEMO_REPO,
  approver: arg("--approver") || env.DEMO_APPROVER_EMAIL,
  repo2: arg("--repo2") || env.DEMO_REPO_2,
};

if (!DRY) {
  const missing = ["clientId", "clientSecret"].filter((k) => !cfg[k]);
  if (missing.length) {
    console.error("Missing PORT_CLIENT_ID / PORT_CLIENT_SECRET (set them in ../.env or the environment).");
    process.exit(1);
  }
}

// --- http -------------------------------------------------------------------
let token = null;
async function call(method, path, body, { quiet = false } = {}) {
  const url = cfg.api + path;
  if (DRY) {
    const preview = body ? JSON.stringify(body).slice(0, 110) : "";
    console.log(`  [dry-run] ${method} ${url} ${preview}${preview.length >= 110 ? "…" : ""}`);
    return { status: 200, ok: true, data: {} };
  }
  const res = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok && !quiet) {
    console.error(`  ${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
  }
  return { status: res.status, ok: res.ok, data };
}

async function getToken() {
  if (DRY) { console.log("  [dry-run] POST /v1/auth/access_token"); return; }
  const r = await call("POST", "/v1/auth/access_token", {
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
  });
  if (!r.ok || !r.data?.accessToken) throw new Error("Could not get a Port access token");
  token = r.data.accessToken;
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const jsonFiles = (dir) =>
  readdirSync(join(here, dir)).filter((f) => f.endsWith(".json")).sort().map((f) => join(here, dir, f));

// --- steps ------------------------------------------------------------------
async function upsertSecret(name, value) {
  if (!value) { console.log(`  skip secret ${name}: not set`); return; }
  // Port's organization secrets API. If it is not available on this org/plan,
  // fall back to telling the user to add the secret in the UI.
  const create = await call("POST", "/v1/organization/secrets",
    { secretName: name, secretValue: value, description: "Port × Release Autopilot demo bridge" }, { quiet: true });
  if (create.ok) { console.log(`  secret ${name}: created`); return; }
  if (create.status === 409) {
    const upd = await call("PATCH", `/v1/organization/secrets/${encodeURIComponent(name)}`,
      { secretValue: value }, { quiet: true });
    if (upd.ok) { console.log(`  secret ${name}: updated`); return; }
  }
  console.log(`  secret ${name}: could not set via API (${create.status}). Add it in Port: Builder > Organization settings > Secrets.`);
}

async function upsertBlueprint(bp) {
  const c = await call("POST", "/v1/blueprints", bp, { quiet: true });
  if (c.ok) return console.log(`  blueprint ${bp.identifier}: created`);
  if (c.status === 409 || c.status === 422) {
    // Blueprint already exists (Port orgs often ship a default `service`).
    // Merge our properties and relations into it instead of replacing it.
    const g = await call("GET", `/v1/blueprints/${bp.identifier}`);
    const cur = g.data?.blueprint || {};
    const merged = {
      ...cur,
      ...bp,
      schema: {
        properties: { ...(cur.schema?.properties || {}), ...bp.schema.properties },
        // Keep the existing required list so current entities stay valid.
        required: cur.schema?.required || [],
      },
      mirrorProperties: { ...(cur.mirrorProperties || {}), ...(bp.mirrorProperties || {}) },
      calculationProperties: { ...(cur.calculationProperties || {}), ...(bp.calculationProperties || {}) },
      relations: { ...(cur.relations || {}), ...(bp.relations || {}) },
    };
    for (const k of ["createdAt", "createdBy", "updatedAt", "updatedBy"]) delete merged[k];
    const u = await call("PUT", `/v1/blueprints/${bp.identifier}`, merged);
    if (u.ok) return console.log(`  blueprint ${bp.identifier}: merged into existing`);
  }
  throw new Error(`blueprint ${bp.identifier} failed (${c.status}): ${JSON.stringify(c.data)}`);
}

async function upsertWorkflow(wf) {
  const u = await call("PUT", `/v1/workflows/${wf.identifier}`, wf, { quiet: true });
  if (u.ok) return console.log(`  workflow ${wf.identifier}: applied`);
  if (u.status === 404) {
    const c = await call("POST", "/v1/workflows", wf);
    if (c.ok) return console.log(`  workflow ${wf.identifier}: created`);
  }
  throw new Error(`workflow ${wf.identifier} failed (${u.status}): ${JSON.stringify(u.data)}`);
}

async function upsertEntity(blueprint, entity) {
  const r = await call("POST", `/v1/blueprints/${blueprint}/entities?upsert=true&merge=true`, entity);
  if (!r.ok) throw new Error(`entity ${blueprint}/${entity.identifier} failed (${r.status})`);
  console.log(`  ${blueprint} ${entity.identifier}: upserted`);
}

function serviceEntity(repo, tier, approver) {
  const name = repo.split("/")[1];
  return {
    identifier: name.replace(/[^A-Za-z0-9@_.:\\/=-]/g, "-"),
    title: name,
    properties: {
      repo,
      tier,
      autonomy: tier === "tier1" ? "approval" : "auto",
      ...(approver ? { approverEmail: approver } : {}),
    },
  };
}

// --- main -------------------------------------------------------------------
async function main() {
  console.log(`Port API: ${cfg.api}${DRY ? "  (dry run, nothing is sent)" : ""}`);

  console.log("1. Auth");
  await getToken();

  console.log("2. Secrets");
  await upsertSecret("BRIDGE_URL", cfg.bridgeUrl?.replace(/\/$/, ""));
  await upsertSecret("BRIDGE_TOKEN", cfg.bridgeToken);

  console.log("3. Blueprints");
  for (const f of jsonFiles("blueprints")) await upsertBlueprint(readJson(f));

  // Catalog pages, so plans and releases can be watched as lists.
  for (const [identifier, blueprint, title, icon] of [
    ["autopilotPlans", "autopilotPlan", "Autopilot Plans", "GitPullRequest"],
    ["ldReleases", "ldRelease", "LaunchDarkly Releases", "Rocket"],
  ]) {
    const r = await call("POST", "/v1/pages", { identifier, blueprint, title, icon, type: "blueprint-entities",
      widgets: [{ id: `${identifier}Table`, type: "table-entities-explorer", dataset: { combinator: "and", rules: [{ operator: "=", property: "$blueprint", value: "{{blueprint}}" }] } }] }, { quiet: true });
    if (!r.ok && r.status !== 409) throw new Error(`page ${identifier} failed (${r.status}): ${JSON.stringify(r.data)}`);
    console.log(`  page ${identifier}: ${r.ok ? "created" : "exists"}`);
  }

  console.log("4. Workflows");
  for (const f of jsonFiles("workflows")) {
    let text = readFileSync(f, "utf8");
    if (text.includes("__GITHUB_INTEGRATION_ID__")) {
      if (!cfg.githubIntegrationId) {
        // No Port GitHub integration: drop the GitHub deploy node and go straight to the next step.
        const wf = JSON.parse(text);
        const drop = new Set(wf.nodes.filter((n) => n.config.type === "INTEGRATION_ACTION").map((n) => n.identifier));
        wf.nodes = wf.nodes.filter((n) => !drop.has(n.identifier));
        const next = (id) => wf.connections.find((c) => c.sourceIdentifier === id)?.targetIdentifier;
        wf.connections = wf.connections
          .filter((c) => !drop.has(c.sourceIdentifier))
          .map((c) => (drop.has(c.targetIdentifier) ? { ...c, targetIdentifier: next(c.targetIdentifier) } : c));
        console.log(`  ${wf.identifier}: no GITHUB_INTEGRATION_ID, so it signals LaunchDarkly without running deploy.yml`);
        await upsertWorkflow(wf);
        continue;
      }
      text = text.replaceAll("__GITHUB_INTEGRATION_ID__", cfg.githubIntegrationId);
    }
    await upsertWorkflow(JSON.parse(text));
  }

  console.log("5. Scorecard");
  for (const f of jsonFiles("scorecards")) await upsertEntity("_scorecard", readJson(f));

  console.log("6. Demo services");
  if (cfg.repo) await upsertEntity("service", serviceEntity(cfg.repo, "tier1", cfg.approver));
  else console.log("  skip: set DEMO_REPO (owner/name) or pass --repo");
  if (cfg.repo2) await upsertEntity("service", serviceEntity(cfg.repo2, "tier3", cfg.approver));

  console.log("Done.");
}

main().catch((e) => { console.error(e.message); process.exit(1); });
