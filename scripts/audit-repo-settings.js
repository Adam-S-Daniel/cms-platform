#!/usr/bin/env node
"use strict";
/*
 * audit-repo-settings.js — repo settings as code (#109): audit the LIVE
 * GitHub repo settings + rulesets of every repo declared in repo-settings.yml
 * against the manifest, and make drift LOUD.
 *
 * THE PROBLEM (the v0.1.40 incident): repo settings live only in GitHub's
 * API/UI — a change leaves no commit, PR, or review trail. When the #80
 * host-loop work needed to know WHY `delete_branch_on_merge` was false on
 * both consumers, there was no record anywhere; the platform's own
 * cleanup-stale-fixture-branches.yml header even assumed it was true. And
 * the two consumers' `main` rulesets had silently skewed (jodidaniel lost
 * required_status_checks + non_fast_forward) with no guard analogous to the
 * platform-pin-consistency check.
 *
 * THE FIX (audit-first, human apply — Design A of the #109 spike):
 *   - repo-settings.yml (repo root) declares the desired state, every leaf
 *     with a `# why:` comment. Five surfaces, each documented at its MANAGED_*
 *     constant below: repo flags and Actions permissions and security analysis
 *     (shallow merge of `<surface>_defaults` and `repos.<r>.<surface>`),
 *     rulesets (bodies mirror the REST PUT payload, shared via
 *     ruleset_library) and environments (per repo only, no defaults).
 *   - default mode: READ-ONLY drift scan. Exit 0 clean / 2 drift / 1
 *     operational failure. Drift is a finding, not a breakage.
 *   - --issue: the audit-scheduled-runs.js tracking-issue lifecycle on the
 *     platform repo — a single `ci`-labelled issue found via a hidden
 *     marker, opened on first drift, commented ONLY when the drift
 *     FINGERPRINT changes (sha256 of the canonical sorted findings, stored
 *     in a hidden <!-- drift-fingerprint: … --> block), auto-closed with a
 *     clean-run comment when drift clears. Exits 0 when drift was found AND
 *     the issue was filed — a red run means the ALERTING LAYER broke, not
 *     "settings drifted" (the audit-scheduled-runs.js exit contract).
 *   - --fix [--yes]: HUMAN-run apply. Prints the exact plan; without --yes it
 *     is plan-only (exit 2 if changes are pending). With --yes it writes only
 *     what drifted (flags PATCHed, rulesets PUT by NAME with the full library
 *     body or POSTed when absent, environments PUT whole, security keys in
 *     dependency order), then re-audits and exits non-zero if drift persists.
 *     It NEVER: deletes a live-only ruleset (no --prune in v1); PATCHes
 *     `default_branch` (FIX_FORBIDDEN_KEYS); writes an ENV_FIX_FORBIDDEN
 *     environment that exists (create-only, see buildFixPlan); or PUTs a
 *     ruleset whose live body carries an unknown field (the lossy-PUT guard).
 *
 * AUTH: reads resolve a per-owner env token REPO_SETTINGS_READ_<OWNER_SLUG>
 * (owner uppercased, non-alnum -> "_": ADAM_S_DANIEL, JODIDANIEL) — the
 * read-only fine-grained PATs the repo-settings-audit workflow injects —
 * falling back to ambient GH_TOKEN / gh auth. --fix ALWAYS uses the ambient
 * gh auth and ignores those env vars (they are read-only and would 403 — a
 * designed tripwire; the operator's own admin auth is the intended write
 * path). Issue writes always use ambient auth (GH_TOKEN in the workflow).
 *
 * ANTI-FLAP NORMALIZATION (the pure helpers, unit-tested by
 * e2e/repo-settings-audit.test.js against live-captured fixtures): only
 * manifest-declared keys are compared; server-assigned and default-valued
 * noise is stripped and every list is sorted before compare (see
 * normalizeRuleset / normalizeEnvironment); an omitted or malformed live
 * bypass_actors field is UNVERIFIABLE information, not an invented empty list.
 *
 * Usage:
 *   node scripts/audit-repo-settings.js [--manifest repo-settings.yml]
 *     [--repo OWNER/REPO]... [--issue] [--label ci] [--fix [--yes]]
 *     [--dry-run] [--json]
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const {
  classifyPlan,
  planUnfixables,
} = require("./repo-settings-write-risk.js");

// Hidden marker that identifies THE tracking issue among the label's issues —
// stable across releases; never change it or the audit will open a duplicate.
const MARKER = "<!-- repo-settings-drift-audit -->";
const ISSUE_TITLE =
  "Live GitHub repo settings have drifted from repo-settings.yml (automated audit)";
// The tracking issue lives on the platform repo (where the manifest lives),
// regardless of which repo drifted.
const ISSUE_REPO = "Adam-S-Daniel/cms-platform";

// The SSOT of repo-flag keys the manifest may declare and --fix may PATCH.
// e2e/repo-settings-manifest.test.js asserts every manifest settings key is
// in this list, and loadManifest() hard-fails on any other key — so --fix
// can never PATCH an arbitrary field.
const MANAGED_REPO_KEYS = [
  "default_branch", "delete_branch_on_merge",
  "allow_squash_merge", "allow_merge_commit", "allow_rebase_merge",
  "allow_auto_merge", "allow_update_branch",
  "squash_merge_commit_title", "squash_merge_commit_message",
  "merge_commit_title", "merge_commit_message", "use_squash_pr_title_as_default",
  "has_issues", "has_wiki", "has_projects", "has_discussions",
  "web_commit_signoff_required",
];

// Identity keys: audited for drift, but --fix REFUSES to PATCH them — a
// default-branch change is a human-paced migration, never an automated
// revert. Drift on one prints "manual-only key" and stays a finding.
const FIX_FORBIDDEN_KEYS = ["default_branch"];

// The SSOT of Actions-permissions keys the manifest may declare and --fix may
// PUT. These are NOT part of repos/{owner}/{repo} — each is its OWN GET/PUT
// endpoint, so they are a surface SEPARATE from MANAGED_REPO_KEYS (audited via
// diffActionsPermissions, applied via actionsPuts, never mixed into the
// flag-PATCH body). loadManifest() hard-fails on any other actions key.
//   - sha_pinning_required -> GET/PUT ACTIONS_PERMISSIONS_ENDPOINT. The PUT
//     ECHOES the live `enabled` + `allowed_actions` back alongside the desired
//     sha_pinning_required, so enforcing it can never disable Actions or narrow
//     the allowed-actions policy as a side effect.
//   - approval_policy -> GET/PUT FORK_PR_APPROVAL_ENDPOINT. This endpoint
//     returns HTTP 422 ("not allowed for private repositories") on a PRIVATE
//     repo; fetchLive marks it {skipped:true} and diffActionsPermissions turns
//     that into an operational SKIP (informational, never drift) — matching the
//     read/exit contract. The correct value for "all outside collaborators" is
//     the SHORT form `all_external_contributors` (verified against the live
//     API — NOT `require_approval_for_all_outside_collaborators`).
//   - default_workflow_permissions + can_approve_pull_request_reviews ->
//     GET/PUT WORKFLOW_PERMISSIONS_ENDPOINT (#868). ONE endpoint carries both
//     fields, so drift on either emits ONE PUT whose body holds BOTH: the
//     desired value for a drifted key, the LIVE value echoed for the other —
//     the same echo rule as the sha_pinning_required PUT, so fixing one can
//     never silently rewrite the other.
const MANAGED_ACTIONS_PERMISSION_KEYS = [
  "sha_pinning_required",
  "approval_policy",
  "default_workflow_permissions",
  "can_approve_pull_request_reviews",
];
const ACTIONS_PERMISSIONS_ENDPOINT = "actions/permissions";
const FORK_PR_APPROVAL_ENDPOINT =
  "actions/permissions/fork-pr-contributor-approval";
// GET/PUT repos/{owner}/{repo}/actions/permissions/workflow. Body (both fields
// optional on the PUT; both present on the 200 GET; the PUT answers 204):
//   { default_workflow_permissions: "read" | "write",
//     can_approve_pull_request_reviews: boolean }
// https://docs.github.com/en/rest/actions/permissions?apiVersion=2022-11-28#set-default-workflow-permissions-for-a-repository
const WORKFLOW_PERMISSIONS_ENDPOINT = "actions/permissions/workflow";
const WORKFLOW_PERMISSION_KEYS = [
  "default_workflow_permissions",
  "can_approve_pull_request_reviews",
];

// The SSOT of security-analysis keys the manifest may declare and --fix may
// enable/disable — a FIFTH surface, shallow-merged from
// security_analysis_defaults. `vulnerability_alerts` and
// `automated_security_fixes` are each their OWN GET/PUT/DELETE endpoint whose
// desired VALUE is carried by the HTTP METHOD (PUT enables, DELETE disables),
// with NO request body (applyWrite's bodyless call).
// Grouped security updates has NO repo-level REST endpoint at all, so it is
// deliberately OUT OF SCOPE and stays a manual settings-UI toggle. Do not go
// looking for a way to manage it here; there isn't one.
//
// The ORDER of this list is the --fix ENABLE order, and its reverse the
// DISABLE order (buildFixPlan): a dependent key is enabled after, and disabled
// before, what it depends on.
//
// `codeql_default_setup` (2026-10-26) is the one key on this surface that is
// NOT method-carries-the-value: GET/PATCH repos/{owner}/{repo}/code-scanning/
// default-setup, read as `state === "configured"` and written as a PATCH with
// a JSON body `{state: "configured" | "not-configured"}`. `languages` is
// never sent, so GitHub keeps detecting them. It has no ordering dependency
// on the two Dependabot keys.
//
// `secret_scanning` and `secret_scanning_push_protection` (2026-10-26, kept
// in step with Adam-S-Daniel/repo-settings, which manages the same two keys
// for the rest of the fleet) live in `security_and_analysis` on GET
// repos/{owner}/{repo} (`{status: "enabled" | "disabled"}`) and are written
// as a PATCH of repos/{owner}/{repo} with
// `{security_and_analysis: {<key>: {status}}}`. A key missing from
// `security_and_analysis` is a skip, never drift. Push protection needs
// secret scanning on, so it is enabled after it and disabled before it.
const MANAGED_SECURITY_ANALYSIS_KEYS = [
  "vulnerability_alerts",
  "automated_security_fixes",
  "codeql_default_setup",
  "secret_scanning",
  "secret_scanning_push_protection",
];
const SECRET_SCANNING_KEYS = ["secret_scanning", "secret_scanning_push_protection"];
const VULNERABILITY_ALERTS_ENDPOINT = "vulnerability-alerts";
const AUTOMATED_SECURITY_FIXES_ENDPOINT = "automated-security-fixes";
const CODEQL_DEFAULT_SETUP_ENDPOINT = "code-scanning/default-setup";

// The SSOT of Environment keys the manifest may declare and --fix may PUT.
// A FOURTH surface — GET/PUT repos/{owner}/{repo}/environments/{name}, one
// endpoint PER DECLARED ENVIRONMENT NAME — declared under repos.<repo>.
// environments.<name> with NO shared defaults block (an environment is
// repo-specific; there is no sane cross-repo default for "who reviews this
// gate"). loadManifest() hard-fails on any other environment key, and on a
// reviewer entry missing `type` or carrying a non-numeric `id`. A 404 GET is
// DRIFT (desired-but-absent), never an operational skip.
//
// `deployment_branches` (#1331) is the environment's deployment branch
// policy as a list of branch names: `[main]` means custom branch policies
// with exactly one policy, branch `main`. It is not a field of the
// environment body: the PUT carries `deployment_branch_policy`
// ({protected_branches:false, custom_branch_policies:true}) and each name is
// a separate POST/DELETE on .../deployment-branch-policies, applied after the
// PUT (applyEnvironmentBranches). An `environment:` OIDC subject names no
// branch, so this is what keeps a protected environment's jobs on `main`.
const MANAGED_ENVIRONMENT_KEYS = ["reviewers", "wait_timer", "prevent_self_review", "deployment_branches"];

// A branch-policy name the manifest may declare: a plain branch name, no
// wildcard (a pattern would widen who can deploy) and nothing that needs
// URL-encoding.
const DEPLOYMENT_BRANCH_RE = /^[A-Za-z0-9._/-]+$/;

// Environments --fix must AUDIT (drift is still a finding, still reaches the
// tracking issue) but never UPDATE once they exist (create-only; buildFixPlan
// has the reasoning). `repo-settings` gates repo-settings-apply.yml's own
// apply job; an approved apply run holds administration:write, so if --fix
// could rewrite its own gating environment it could remove the required
// reviewer and leave every future apply ungated. The environment-level
// analogue of FIX_FORBIDDEN_KEYS. Its first creation is a human action: an
// operator running `--fix --yes` with their own admin `gh` auth (see
// repo-settings.yml's `environments.repo-settings` comment), never the
// apply-in-CI workflow (referencing `environment: repo-settings` before it
// exists auto-creates an UNPROTECTED one, and the workflow's verification
// step then refuses to proceed without a required_reviewers rule).
const ENV_FIX_FORBIDDEN = ["repo-settings"];

// GitHub's branch/tag ruleset rule types (REST "rules" enum) — the manifest
// lint rejects a typo'd rule type before it ever reaches a PUT.
const KNOWN_RULE_TYPES = [
  "creation", "update", "deletion", "required_linear_history", "merge_queue",
  "required_deployments", "required_signatures", "pull_request",
  "required_status_checks", "non_fast_forward", "commit_message_pattern",
  "commit_author_email_pattern", "committer_email_pattern", "branch_name_pattern",
  "tag_name_pattern", "file_path_restriction", "max_file_path_length",
  "file_extension_restriction", "max_file_size", "workflows", "code_scanning",
];

// Server-assigned ruleset keys stripped before compare (they can never be
// declared, so they can never be drift).
const RULESET_SERVER_KEYS = [
  "id", "node_id", "source", "source_type", "created_at", "updated_at",
  "_links", "current_user_can_bypass",
];
// The PUT-payload keys a ruleset body may carry. Anything else live is an
// UNKNOWN field: tolerated on audit (informational `ruleset-unknown-field`),
// but --fix skips the ruleset (a manifest-built PUT would drop the field).
const RULESET_BODY_KEYS = [
  "name", "target", "enforcement", "conditions", "rules", "bypass_actors",
];
// jodidaniel (org repo) decorates pull_request parameters with a
// dismissal_restriction the user-owned repos never see. The DEFAULT value is
// pure noise and is stripped; any NON-default value is a real policy and
// therefore drift (DRIFT_ON_EXTRA_PARAM_KEYS).
const DEFAULT_DISMISSAL_RESTRICTION = { enabled: false, allowed_actors: [] };
const DRIFT_ON_EXTRA_PARAM_KEYS = ["dismissal_restriction"];

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function argAll(name) {
  const out = [];
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] === `--${name}` && process.argv[i + 1])
      out.push(process.argv[i + 1]);
  }
  return out;
}

function flag(name) {
  return process.argv.includes(`--${name}`);
}

// ── Resolve the `yaml` parser robustly (check-platform-pin-consistency.js
// pattern) — lazily, so importing the pure helpers never needs it. ──────────
let YAML = null;
function loadYaml() {
  if (YAML) return YAML;
  const candidates = [
    undefined, // standard node resolution (script's own node_modules chain)
    path.resolve(__dirname, "..", "e2e", "node_modules"),
    path.resolve(__dirname, "..", "node_modules"),
    path.resolve(process.cwd(), "e2e", "node_modules"),
    path.resolve(process.cwd(), "node_modules"),
  ];
  for (const base of candidates) {
    try {
      const resolved = base
        ? require.resolve("yaml", { paths: [base] })
        : require.resolve("yaml");
      YAML = require(resolved);
      return YAML;
    } catch {
      /* try next */
    }
  }
  throw new Error(
    "Cannot resolve the `yaml` parser. Install it (e.g. `cd e2e && npm ci`) " +
      "before running this audit.",
  );
}

// ── pure helpers (unit-tested) ──────────────────────────────────────────────

// Per-owner read-token env name: owner uppercased, non-alnum -> "_".
// "Adam-S-Daniel" -> REPO_SETTINGS_READ_ADAM_S_DANIEL; "jodidaniel" ->
// REPO_SETTINGS_READ_JODIDANIEL.
function ownerSlug(owner) {
  return String(owner)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "_");
}

function tokenEnvName(owner) {
  return `REPO_SETTINGS_READ_${ownerSlug(owner)}`;
}

// Canonical JSON: object keys sorted recursively, so deep equality and the
// drift fingerprint are independent of API/manifest key order.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  }
  return v === undefined ? "null" : JSON.stringify(v);
}

function deepEqual(a, b) {
  return canonical(a) === canonical(b);
}

function repoEntry(manifest, repo) {
  return (manifest.repos || {})[repo] || {};
}

// Effective settings for one surface: shallow merge of the shared
// `<section>_defaults` and the repo's own `<section>` — only manifest-declared
// keys are ever compared or written.
function mergedSection(manifest, repo, section) {
  return {
    ...(manifest[`${section}_defaults`] || {}),
    ...(repoEntry(manifest, repo)[section] || {}),
  };
}
const effectiveSettings = (manifest, repo) => mergedSection(manifest, repo, "settings");
const effectiveActionsPermissions = (manifest, repo) =>
  mergedSection(manifest, repo, "actions_permissions");
const effectiveSecurityAnalysis = (manifest, repo) =>
  mergedSection(manifest, repo, "security_analysis");

// Desired rulesets for a repo: { liveName -> library body } (the map key is
// the ruleset's NAME on the live repo; the value names a ruleset_library
// entry). loadManifest() already validated every reference resolves.
function desiredRulesets(manifest, repo) {
  const out = {};
  for (const [name, libName] of Object.entries(repoEntry(manifest, repo).rulesets || {})) {
    out[name] = (manifest.ruleset_library || {})[libName];
  }
  return out;
}

// Desired environments for a repo: { name -> declared body }. Deliberately NO
// defaults merge — environments are repo-specific by nature.
function desiredEnvironments(manifest, repo) {
  return repoEntry(manifest, repo).environments || {};
}

// Order-normalize a ruleset body: rules by type, required_status_checks by
// context, bypass_actors by (actor_type, actor_id), ref_name include/exclude
// lexically. Applied to BOTH sides so ordering can never flap the audit.
function sortRuleset(body) {
  const out = JSON.parse(JSON.stringify(body || {}));
  if (Array.isArray(out.rules)) {
    out.rules.sort((a, b) => String(a.type).localeCompare(String(b.type)));
    for (const rule of out.rules) {
      const p = rule.parameters;
      if (p && Array.isArray(p.required_status_checks)) {
        p.required_status_checks.sort((a, b) =>
          String(a.context).localeCompare(String(b.context)),
        );
      }
    }
  }
  if (Array.isArray(out.bypass_actors)) {
    out.bypass_actors.sort(
      (a, b) =>
        String(a.actor_type).localeCompare(String(b.actor_type)) ||
        (a.actor_id || 0) - (b.actor_id || 0),
    );
  }
  const rn = out.conditions && out.conditions.ref_name;
  if (rn) {
    if (Array.isArray(rn.include)) rn.include.sort();
    if (Array.isArray(rn.exclude)) rn.exclude.sort();
  }
  return out;
}

// Project a LIVE ruleset onto the comparable PUT-payload shape:
//   - strip server-assigned keys (never declarable);
//   - collect unknown top-level keys (tolerated on audit, fix-skipped);
//   - strip a DEFAULT-valued dismissal_restriction (org-repo noise) and
//     every required_status_checks[].integration_id (server-assigned);
//   - sort everything (sortRuleset).
function normalizeRuleset(live) {
  const copy = JSON.parse(JSON.stringify(live || {}));
  const unknownKeys = [];
  const projected = {};
  for (const [k, v] of Object.entries(copy)) {
    if (RULESET_SERVER_KEYS.includes(k)) continue;
    if (!RULESET_BODY_KEYS.includes(k)) {
      unknownKeys.push(k);
      continue;
    }
    projected[k] = v;
  }
  for (const rule of projected.rules || []) {
    const p = rule.parameters;
    if (!p) continue;
    if (
      p.dismissal_restriction &&
      deepEqual(p.dismissal_restriction, DEFAULT_DISMISSAL_RESTRICTION)
    ) {
      delete p.dismissal_restriction;
    }
    for (const check of p.required_status_checks || [])
      delete check.integration_id;
  }
  return { projected: sortRuleset(projected), unknownKeys };
}

// Per-facet ruleset diff. Compared exhaustively (these WERE the observed
// consumer skew): target, enforcement, conditions, bypass_actors, the SET of
// rule types in both directions, and — for rule types present on both sides —
// every manifest-declared parameter key. Live-only parameter keys are
// informational (fixSkip: a manifest-built PUT would drop them), EXCEPT the
// DRIFT_ON_EXTRA_PARAM_KEYS (a surviving non-default dismissal_restriction is
// a real policy difference).
function diffRuleset(repo, name, live, desired, findings, informational) {
  const drift = (facet, l, d) =>
    findings.push({ repo, kind: "ruleset-drift", ruleset: name, facet, live: l, desired: d });
  for (const facet of ["target", "enforcement", "conditions", "bypass_actors"]) {
    if (facet === "bypass_actors" && !Array.isArray(live[facet])) {
      informational.push({
        repo,
        kind: "ruleset-field-not-visible",
        ruleset: name,
        field: facet,
        reason: Object.prototype.hasOwnProperty.call(live, facet)
          ? `malformed live value ${JSON.stringify(live[facet])}`
          : "omitted from the live ruleset response",
      });
      continue;
    }
    const l = live[facet];
    const d = facet === "bypass_actors" ? desired[facet] || [] : desired[facet];
    if (!deepEqual(l, d)) drift(facet, l, d);
  }
  const liveRules = live.rules || [];
  const desiredRules = desired.rules || [];
  const liveTypes = liveRules.map((r) => r.type);
  const desiredTypes = desiredRules.map((r) => r.type);
  for (const t of desiredTypes) if (!liveTypes.includes(t)) drift(`rule:${t}`, null, "present");
  for (const t of liveTypes) if (!desiredTypes.includes(t)) drift(`rule:${t}`, "present", null);
  for (const dRule of desiredRules) {
    const lRule = liveRules.find((r) => r.type === dRule.type);
    if (!lRule) continue;
    const dp = dRule.parameters || {};
    const lp = lRule.parameters || {};
    for (const key of Object.keys(dp)) {
      if (!deepEqual(dp[key], lp[key]))
        drift(`rule:${dRule.type}.${key}`, lp[key] === undefined ? null : lp[key], dp[key]);
    }
    for (const key of Object.keys(lp)) {
      if (key in dp) continue;
      if (DRIFT_ON_EXTRA_PARAM_KEYS.includes(key)) {
        drift(`rule:${dRule.type}.${key}`, lp[key], null);
      } else {
        informational.push({
          repo,
          kind: "rule-param-extra",
          ruleset: name,
          rule: dRule.type,
          key,
          // The VALUE, not just the key. #313: this line named
          // `require_extra_approval_for_unattributed_changes` on both consumers
          // and stopped there, so "is the live value a real protection or
          // GitHub's inert default?" — the one question that decides whether the
          // fix is `declare it` or `declare it as false` — could only be answered
          // by reading the live ruleset by hand. It was `true`, a genuine
          // protection a manifest-built PUT would have silently turned off.
          value: lp[key],
          fixSkip: true,
        });
      }
    }
  }
}

// Full-repo diff: flags (manifest-declared keys only) + every managed
// ruleset (matched BY NAME) + the ruleset SET in both directions. Returns
// { findings, informational } — findings are drift (exit 2 / issue-worthy),
// informational lines never gate.
function diffRepo({
  repo,
  desiredSettings,
  desiredRulesets: desired,
  liveRepo,
  liveRulesets,
}) {
  const findings = [];
  const informational = [];
  const live = liveRepo || {};
  for (const key of Object.keys(desiredSettings || {})) {
    // A managed merge-setting key ABSENT from the live repo object is NOT drift.
    // GitHub gates the merge-setting keys (delete_branch_on_merge, allow_*,
    // use_squash_pr_title_as_default, *merge_commit_*) behind the CONTENTS
    // permission (read+WRITE), so a correct read-only Administration:Read CI
    // token gets a repo object with those keys ENTIRELY ABSENT. Comparing
    // against undefined manufactured the "17 bogus drifts" this audit used to
    // abort over. Informational instead; --fix runs under admin gh auth (which
    // HAS Contents), so it sees every key and reconciles it.
    if (!(key in live)) {
      informational.push({
        repo,
        kind: "flag-not-visible",
        key,
        reason:
          "not visible to this token — merge-settings need Contents; reconciled via `--fix` with admin gh auth",
        fixSkip: true,
      });
      continue;
    }
    const liveVal = live[key];
    if (!deepEqual(liveVal, desiredSettings[key])) {
      findings.push({
        repo,
        kind: "flag-drift",
        key,
        live: liveVal === undefined ? null : liveVal,
        desired: desiredSettings[key],
        manualOnly: FIX_FORBIDDEN_KEYS.includes(key),
      });
    }
  }
  const liveByName = new Map((liveRulesets || []).map((r) => [r.name, r]));
  for (const [name, body] of Object.entries(desired || {})) {
    const live = liveByName.get(name);
    if (!live) {
      findings.push({ repo, kind: "ruleset-missing", ruleset: name });
      continue;
    }
    const { projected, unknownKeys } = normalizeRuleset(live);
    for (const key of unknownKeys) {
      informational.push({ repo, kind: "ruleset-unknown-field", ruleset: name, key, fixSkip: true });
    }
    diffRuleset(repo, name, projected, sortRuleset({ name, ...body }), findings, informational);
  }
  for (const live of liveRulesets || []) {
    // NEVER deleted by --fix (no --prune in v1) — but an undeclared live
    // ruleset is exactly the invisible-settings class #109 exists for.
    if (!(live.name in (desired || {})))
      findings.push({ repo, kind: "ruleset-unmanaged", ruleset: live.name, id: live.id });
  }
  return { findings, informational };
}

// Actions-permissions diff — a surface SEPARATE from the repo-flag keys (own
// GET/PUT endpoints, not repos/{owner}/{repo}). Only the declared
// MANAGED_ACTIONS_PERMISSION_KEYS are compared, as plain scalars. When
// fetchLive marked the fork-approval endpoint {skipped:true} (HTTP 422 on a
// PRIVATE repo), approval_policy is an operational SKIP — informational,
// NEVER drift. `live` is fetchLive's { permissions, forkApproval, workflow }.
function diffActionsPermissions(repo, desired, live, findings, informational) {
  const sources = {
    sha_pinning_required: ["permissions", ACTIONS_PERMISSIONS_ENDPOINT],
    approval_policy: ["forkApproval", FORK_PR_APPROVAL_ENDPOINT],
    default_workflow_permissions: ["workflow", WORKFLOW_PERMISSIONS_ENDPOINT],
    can_approve_pull_request_reviews: ["workflow", WORKFLOW_PERMISSIONS_ENDPOINT],
  };
  for (const [key, [field, endpoint]] of Object.entries(sources)) {
    if (!(key in (desired || {}))) continue;
    const src = (live && live[field]) || {};
    if (key === "approval_policy" && src.skipped) {
      informational.push({
        repo,
        kind: "actions-permission-skipped",
        key,
        endpoint,
        reason: src.reason || "endpoint unavailable",
        fixSkip: true,
      });
      continue;
    }
    const liveVal = src[key];
    if (!deepEqual(liveVal, desired[key])) {
      findings.push({
        repo,
        kind: "actions-permission-drift",
        key,
        endpoint,
        live: liveVal === undefined ? null : liveVal,
        desired: desired[key],
      });
    }
  }
}

// Maps a MANAGED_SECURITY_ANALYSIS_KEYS entry to the fetchSecurityAnalysis()
// bundle field that carries it and the endpoint constant used for both the
// GET (fetchSecurityAnalysis) and the enable/disable write (buildFixPlan).
// One place to keep the key <-> field <-> endpoint triple in step, since
// diffSecurityAnalysis and buildFixPlan both need all three.
const SECURITY_ANALYSIS_FIELDS = {
  vulnerability_alerts: { liveKey: "vulnerabilityAlerts", endpoint: VULNERABILITY_ALERTS_ENDPOINT },
  automated_security_fixes: {
    liveKey: "automatedSecurityFixes",
    endpoint: AUTOMATED_SECURITY_FIXES_ENDPOINT,
  },
  codeql_default_setup: { liveKey: "codeqlDefaultSetup", endpoint: CODEQL_DEFAULT_SETUP_ENDPOINT },
  // Both read from and written to repos/{owner}/{repo} itself (buildFixPlan
  // builds that path); `endpoint` here only names the field in reports.
  secret_scanning: { liveKey: "secretScanning", endpoint: "security_and_analysis" },
  secret_scanning_push_protection: {
    liveKey: "secretScanningPushProtection",
    endpoint: "security_and_analysis",
  },
};

// Security-analysis diff. `live` is fetchSecurityAnalysis()'s bundle — each
// entry either { enabled } or the operational-skip shape { skipped, reason }.
// A live entry missing entirely (never fetched — see fetchLive's gating) is
// treated like {skipped:true}: informational, never drift.
function diffSecurityAnalysis(repo, desired, live, findings, informational) {
  for (const key of MANAGED_SECURITY_ANALYSIS_KEYS) {
    if (!(key in (desired || {}))) continue;
    const { liveKey, endpoint } = SECURITY_ANALYSIS_FIELDS[key];
    const entry = (live || {})[liveKey];
    if (!entry || entry.skipped) {
      informational.push({
        repo,
        kind: "security-analysis-skipped",
        key,
        endpoint,
        reason: (entry && entry.reason) || "endpoint not read",
        fixSkip: true,
      });
      continue;
    }
    if (!deepEqual(entry.enabled, desired[key])) {
      findings.push({
        repo,
        kind: "security-analysis-drift",
        key,
        endpoint,
        live: entry.enabled === undefined ? null : entry.enabled,
        desired: desired[key],
      });
    }
  }
}

// Order-normalize a reviewers list to [{type,id}] sorted by (type, id), on
// BOTH sides so reviewer order can never flap the audit.
function sortReviewers(list) {
  return (list || [])
    .map((r) => ({ type: r && r.type, id: r && r.id }))
    .sort(
      (a, b) =>
        String(a.type).localeCompare(String(b.type)) ||
        (a.id || 0) - (b.id || 0),
    );
}

// Project a LIVE environment (GET repos/{owner}/{repo}/environments/{name})
// onto the manifest-comparable shape {reviewers, wait_timer,
// prevent_self_review}. The live API buries all three inside
// `protection_rules`, one entry per rule TYPE:
//   {type:"required_reviewers", reviewers:[{type:"User", reviewer:{id,...}}], prevent_self_review}
//   {type:"wait_timer", wait_timer:N}
// A rule that is simply ABSENT from `protection_rules` means GitHub's own
// default for that leaf (wait_timer 0, prevent_self_review false, reviewers
// []) — never drift against nothing.
function normalizeEnvironment(live) {
  const rules = (live && live.protection_rules) || [];
  // deployment_branches: null = any branch (no policy), "protected" =
  // protected branches only, otherwise the sorted custom policy names
  // (a tag policy as "tag:<name>", so it never matches a branch name).
  const dbp = live && live.deployment_branch_policy;
  let deploymentBranches = null;
  if (dbp && dbp.protected_branches) deploymentBranches = "protected";
  else if (dbp && dbp.custom_branch_policies) {
    deploymentBranches = ((live && live.branch_policies) || [])
      .map((b) => (b.type === "tag" ? `tag:${b.name}` : b.name))
      .sort();
  }
  const reviewersRule = rules.find((r) => r.type === "required_reviewers");
  const waitRule = rules.find((r) => r.type === "wait_timer");
  const reviewers = ((reviewersRule && reviewersRule.reviewers) || []).map((r) => ({
    type: r.type,
    id: r.reviewer && r.reviewer.id,
  }));
  return {
    reviewers: sortReviewers(reviewers),
    wait_timer: (waitRule && waitRule.wait_timer) || 0,
    prevent_self_review:
      (reviewersRule && reviewersRule.prevent_self_review) || false,
    deployment_branches: deploymentBranches,
  };
}

// Environments diff. `live` is fetchEnvironments()'s
// { name -> body | {absent:true} } bundle. A 404-absent environment is DRIFT
// (`environment-absent`), never an operational skip; an existing-but-different
// one is `environment-drift`. Every finding carries `fixForbidden` for
// describeFinding/buildFixPlan. `informational` keeps the shared diff*
// signature; this surface has no operational-skip case.
function diffEnvironments(repo, desired, live, findings, informational) {
  for (const [name, body] of Object.entries(desired || {})) {
    const liveEnv = (live || {})[name];
    const absent = !liveEnv || liveEnv.absent;
    const normalized = absent ? null : normalizeEnvironment(liveEnv);
    const fixForbidden = ENV_FIX_FORBIDDEN.includes(name);
    for (const key of Object.keys(body || {})) {
      const desiredVal =
        key === "reviewers"
          ? sortReviewers(body.reviewers)
          : key === "deployment_branches"
            ? [...body.deployment_branches].sort()
            : body[key];
      const liveVal = absent ? null : normalized[key];
      if (absent || !deepEqual(liveVal, desiredVal)) {
        findings.push({
          repo,
          kind: absent ? "environment-absent" : "environment-drift",
          environment: name,
          key,
          live: liveVal,
          desired: desiredVal,
          fixForbidden,
        });
      }
    }
  }
  void informational;
}

// A stable identity for one finding, so two scans can be compared without
// re-deriving the finding text. Deliberately coarse — it names the SURFACE
// (which flag, which ruleset, which environment), not the values — because it
// is used to answer "is this the same unreconciled thing as before?", and a
// value change on the same surface is still the same thing.
function findingKey(f) {
  if (!f) return "|";
  switch (f.kind) {
    case "flag-drift":
      return `${f.repo}|flag|${f.key}`;
    case "actions-permission-drift":
      return `${f.repo}|actions|${f.key}`;
    case "ruleset-drift":
    case "ruleset-missing":
    case "ruleset-unmanaged":
      return `${f.repo}|ruleset|${f.ruleset}`;
    case "environment-drift":
    case "environment-absent":
      return `${f.repo}|environment|${f.environment}`;
    default:
      return `${f.repo}|${f.kind}|${f.key || f.ruleset || f.environment || ""}`;
  }
}

// Order-stable drift fingerprint: sha256 over the SORTED canonical findings.
// Stored in the tracking issue so persistent, unchanged drift is commented
// exactly once (the run-ids dedupe analog).
function fingerprint(findings) {
  const canon = (findings || []).map(canonical).sort();
  return crypto.createHash("sha256").update(canon.join("\n")).digest("hex");
}

function fingerprintBlock(fp) {
  return `<!-- drift-fingerprint: ${fp} -->`;
}

// Every fingerprint already reported on the issue (body + comments) — the
// hidden blocks are authoritative.
function extractReportedFingerprints(texts) {
  const out = new Set();
  for (const t of texts || []) {
    if (typeof t !== "string") continue;
    for (const m of t.matchAll(
      /<!--\s*drift-fingerprint:\s*([0-9a-f]{64})\s*-->/g,
    ))
      out.add(m[1]);
  }
  return out;
}

function describeFinding(f) {
  if (f.kind === "flag-drift") {
    return (
      `flag \`${f.key}\`: live \`${JSON.stringify(f.live)}\` -> manifest ` +
      `\`${JSON.stringify(f.desired)}\`${f.manualOnly ? " (manual-only key — --fix will not touch it)" : ""}`
    );
  }
  if (f.kind === "actions-permission-drift" || f.kind === "security-analysis-drift") {
    const what = f.kind === "actions-permission-drift" ? "actions permission" : "security setting";
    return (
      `${what} \`${f.key}\` (${f.endpoint}): live ` +
      `\`${JSON.stringify(f.live)}\` -> manifest \`${JSON.stringify(f.desired)}\``
    );
  }
  if (f.kind === "ruleset-missing")
    return `ruleset \`${f.ruleset}\`: declared in the manifest, absent live`;
  if (f.kind === "ruleset-unmanaged") {
    return `ruleset \`${f.ruleset}\`: live but NOT in the manifest (unmanaged — declare it or delete it by hand; --fix never deletes)`;
  }
  if (f.kind === "environment-absent" || f.kind === "environment-drift") {
    const live =
      f.kind === "environment-absent"
        ? "absent live"
        : `live \`${JSON.stringify(f.live)}\``;
    // ENV_FIX_FORBIDDEN is CREATE-ONLY, so the suffix MUST distinguish the two
    // states or it actively misinforms. It previously said "--fix will not create
    // or write it" for both — describing the superseded strict rule — while
    // `--fix --yes` went on to create an absent one, which is correct behaviour
    // and the opposite of what the operator was told.
    const suffix = !f.fixForbidden
      ? ""
      : f.kind === "environment-absent"
        ? " (fix-forbidden environment, but ABSENT — `--fix --yes` WILL create it from the " +
          "manifest; creating cannot weaken it)"
        : " (fix-forbidden environment that already EXISTS — `--fix` will NOT write it, because " +
          "an approved apply could strip its own required reviewer; reconcile by hand)";
    return (
      `environment \`${f.environment}\` / \`${f.key}\`: ${live} -> ` +
      `manifest \`${JSON.stringify(f.desired)}\`${suffix}`
    );
  }
  // ruleset-drift
  return (
    `ruleset \`${f.ruleset}\` / ${f.facet}: live \`${JSON.stringify(f.live)}\` -> ` +
    `manifest \`${JSON.stringify(f.desired)}\``
  );
}

function describeInformational(f) {
  if (f.kind === "flag-not-visible") {
    return (
      `flag \`${f.key}\`: ${f.reason} ` +
      `(informational, not drift; the read-only audit cannot see Contents-gated merge settings)`
    );
  }
  if (f.kind === "actions-permission-skipped") {
    return (
      `actions permission \`${f.key}\` (${f.endpoint}): SKIPPED — ${f.reason} ` +
      `(operational skip on a private repo, not drift; --fix leaves it untouched)`
    );
  }
  if (f.kind === "ruleset-unknown-field") {
    return (
      `ruleset \`${f.ruleset}\`: live body carries unknown field \`${f.key}\` ` +
      `(tolerated; --fix SKIPS this ruleset — a manifest-built PUT would drop it)`
    );
  }
  if (f.kind === "ruleset-field-not-visible") {
    return (
      `ruleset \`${f.ruleset}\` / \`${f.field}\`: UNVERIFIABLE — ${f.reason}; ` +
      `GitHub returns this field only with repository ruleset write access ` +
      `(informational, not drift; an admin-scoped \`--fix\` replans before writing)`
    );
  }
  if (f.kind === "security-analysis-skipped") {
    return (
      `security setting \`${f.key}\` (${f.endpoint}): SKIPPED — ${f.reason} ` +
      `(this is an OPERATIONAL skip — the token cannot read this surface — NOT drift; ` +
      `--fix leaves it untouched)`
    );
  }
  return (
    `ruleset \`${f.ruleset}\` / rule ${f.rule}: live-only parameter \`${f.key}\` = ` +
    `${JSON.stringify(f.value)} — undeclared, so --fix SKIPS this ruleset (a ` +
    `manifest-built PUT would drop it). Declare it in the manifest to converge.`
  );
}

// The flag keys this scan could NOT verify: `flag-not-visible` means the
// read-only PAT never SAW the live value, so an unqualified "OK" would claim a
// match that was never checked. Surfacing them is ALL this does — unverifiable
// is NOT drift: it never enters `findings`, never files/updates an issue, and
// never changes an exit code (see runIssueLifecycle + main).
function unverifiableKeys(informational) {
  return (informational || [])
    .filter((f) => f.kind === "flag-not-visible")
    .map((f) => f.key);
}

// Ruleset fields omitted or malformed in the live response. Unlike an unknown
// field, these are managed fields whose actual value was not observable.
function unverifiableRulesetFields(informational) {
  return (informational || [])
    .filter((f) => f.kind === "ruleset-field-not-visible")
    .map((f) => ({ repo: f.repo, ruleset: f.ruleset, field: f.field }));
}

function rulesetFieldList(fields, includeRepo = false) {
  return fields
    .map((f) => `${includeRepo ? `${f.repo}/` : ""}${f.ruleset}.${f.field}`)
    .join(", ");
}

// Per-repo OK line. Fully verified and flag-only wording stays unchanged;
// hidden ruleset fields use an explicitly visible-only summary and name them.
function repoOkLine(repo, rulesetCount, informational) {
  const line = `== ${repo}: OK (flags + ${rulesetCount} ruleset(s) + actions permissions match)`;
  const keys = unverifiableKeys(informational);
  const fields = unverifiableRulesetFields(informational);
  if (!fields.length)
    return keys.length
      ? `${line} — ${keys.length} flag(s) UNVERIFIABLE (need Contents)`
      : line;
  const flagPart = keys.length
    ? `${keys.length} flag(s) UNVERIFIABLE (need Contents); `
    : "";
  return (
    `== ${repo}: OK (all visible settings match) — ${flagPart}` +
    `${fields.length} ruleset field(s) UNVERIFIABLE (need ruleset write access): ` +
    rulesetFieldList(fields)
  );
}

// ONE collapsed notice per repo naming every unverifiable key (it used to be a
// notice per key, which drowned the report on the 11 Contents-gated flags).
function describeUnverifiable(keys) {
  return (
    `${keys.length} flag(s) UNVERIFIABLE — \`${keys.join("`, `")}\` not visible to this ` +
    `token (merge settings need Contents; reconciled via \`--fix\` with admin gh auth). ` +
    `Informational, not drift.`
  );
}

// The clean-scan summary. "match … on every scanned repo" would OVERSTATE the
// scan whenever flags or ruleset fields were never visible, so qualify it then;
// with nothing unverifiable the sentence stays byte-identical.
function cleanScanSummary(informational) {
  const keys = unverifiableKeys(informational);
  const fields = unverifiableRulesetFields(informational);
  if (!keys.length && !fields.length)
    return "OK — live settings match repo-settings.yml on every scanned repo.";
  if (fields.length) {
    const parts = [];
    if (keys.length)
      parts.push(
        `${keys.length} flag(s) the read-only PAT cannot see (Contents-gated merge settings)`,
      );
    parts.push(
      `${fields.length} ruleset field(s) needing ruleset write access: ` +
        rulesetFieldList(fields, true),
    );
    return (
      `OK — all visible live settings match repo-settings.yml; ${parts.join("; ")} ` +
      `— UNVERIFIABLE, not drift.`
    );
  }
  return (
    `OK — live settings match repo-settings.yml on every scanned repo, EXCEPT ` +
    `${keys.length} flag(s) the read-only PAT cannot see (Contents-gated merge settings) ` +
    `— UNVERIFIABLE, not drift.`
  );
}

// Grouped markdown findings: one section per repo.
function renderFindings(findings, informational) {
  const byRepo = new Map();
  for (const [bucket, list] of [["findings", findings], ["informational", informational]]) {
    for (const f of list || []) {
      if (!byRepo.has(f.repo)) byRepo.set(f.repo, { findings: [], informational: [] });
      byRepo.get(f.repo)[bucket].push(f);
    }
  }
  const lines = [];
  for (const [repo, group] of byRepo) {
    lines.push(`**${repo}**`);
    for (const f of group.findings) lines.push(`- ${describeFinding(f)}`);
    for (const f of group.informational)
      lines.push(`- _${describeInformational(f)}_`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function buildIssueBody({ findings, informational, nowIso }) {
  return [
    MARKER,
    fingerprintBlock(fingerprint(findings)),
    "",
    "The daily **repo-settings drift audit** found live GitHub repo settings /",
    "rulesets that no longer match `repo-settings.yml` (scanned at " +
      nowIso +
      ").",
    "",
    "Settings drift has no PR to go red on — this issue is the alert.",
    "",
    renderFindings(findings, informational),
    "",
    "**What to do — RATIFY or REVERT, same day:**",
    "- **RATIFY**: PR the live value into `repo-settings.yml` with a `# why:` comment, or",
    "- **REVERT**: `node scripts/audit-repo-settings.js --fix --repo <owner/repo>` (review the plan), then re-run with `--yes`.",
    "",
    "Never leave live != manifest. The audit comments here when the drift",
    "fingerprint CHANGES (never a new issue) and closes this automatically",
    "once a scan comes back clean.",
    "",
    "_Filed automatically by the `repo-settings-audit` workflow (cms-platform)._",
  ].join("\n");
}

function buildComment({ findings, informational, nowIso }) {
  return [
    fingerprintBlock(fingerprint(findings)),
    "",
    `The drift fingerprint changed (scanned at ${nowIso}) — current findings:`,
    "",
    renderFindings(findings, informational),
  ].join("\n");
}

function buildCloseComment({ nowIso, runUrl }) {
  return (
    `Live settings match repo-settings.yml again (scanned at ${nowIso}` +
    (runUrl ? `, clean run: ${runUrl}` : "") +
    ") — closing. " +
    "The audit will reopen a fresh tracking issue if they drift apart again."
  );
}

// The URL of THIS audit run, for the close comment. Empty outside Actions.
function runUrlFromEnv(env) {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } =
    env || {};
  return server && repo && id ? `${server}/${repo}/actions/runs/${id}` : "";
}

// ── manifest loading / validation ───────────────────────────────────────────

function loadManifest(manifestPath) {
  const raw = fs.readFileSync(manifestPath, "utf8");
  const doc = loadYaml().parse(raw);
  if (!doc || typeof doc !== "object")
    throw new Error(`${manifestPath}: empty/unparseable manifest`);
  if (doc.version !== 1)
    throw new Error(
      `${manifestPath}: unsupported version ${doc.version} (expected 1)`,
    );
  if (
    !doc.repos ||
    typeof doc.repos !== "object" ||
    Object.keys(doc.repos).length === 0
  ) {
    throw new Error(`${manifestPath}: no repos declared`);
  }
  const lib = doc.ruleset_library || {};
  // Every key of a flat section must be in its MANAGED_* list, and every
  // security-analysis value a boolean: those surfaces are enable/disable only,
  // so fail loudly rather than let buildFixPlan's `f.desired ? "PUT" :
  // "DELETE"` truthiness check coerce a typo'd `"true"` (a non-empty string,
  // hence truthy) into the SAME outcome as the real boolean and mask it.
  const checkSection = (where, obj, allowed, constName, booleans = false) => {
    for (const [key, value] of Object.entries(obj || {})) {
      if (!allowed.includes(key))
        throw new Error(`${manifestPath}: ${where}.${key} is not a ${constName}`);
      if (booleans && typeof value !== "boolean") {
        throw new Error(
          `${manifestPath}: ${where}.${key} must be a boolean ` +
            `(enable/disable only), got ${JSON.stringify(value)}`,
        );
      }
    }
  };
  const SECTIONS = [
    ["settings", MANAGED_REPO_KEYS, "MANAGED_REPO_KEY"],
    ["actions_permissions", MANAGED_ACTIONS_PERMISSION_KEYS, "MANAGED_ACTIONS_PERMISSION_KEY"],
    ["security_analysis", MANAGED_SECURITY_ANALYSIS_KEYS, "MANAGED_SECURITY_ANALYSIS_KEY", true],
  ];
  for (const [repo, entry] of Object.entries(doc.repos)) {
    for (const [section, allowed, constName, booleans] of SECTIONS)
      checkSection(`repos.${repo}.${section}`, entry && entry[section], allowed, constName, booleans);
    for (const [name, libName] of Object.entries(
      (entry && entry.rulesets) || {},
    )) {
      if (!lib[libName]) {
        throw new Error(
          `${manifestPath}: repos.${repo}.rulesets.${name} references unknown ruleset_library entry "${libName}"`,
        );
      }
    }
    for (const [envName, envBody] of Object.entries(
      (entry && entry.environments) || {},
    )) {
      const envPrefix = `${manifestPath}: repos.${repo}.environments.${envName}`;
      for (const key of Object.keys(envBody || {})) {
        if (!MANAGED_ENVIRONMENT_KEYS.includes(key)) {
          throw new Error(
            `${envPrefix}.${key} is not a MANAGED_ENVIRONMENT_KEY`,
          );
        }
      }
      if (envBody && Object.prototype.hasOwnProperty.call(envBody, "deployment_branches")) {
        const branches = envBody.deployment_branches;
        if (
          !Array.isArray(branches) ||
          branches.length === 0 ||
          !branches.every((b) => typeof b === "string" && DEPLOYMENT_BRANCH_RE.test(b)) ||
          new Set(branches).size !== branches.length
        ) {
          throw new Error(
            `${envPrefix}.deployment_branches must be a non-empty list of distinct plain branch names (no wildcards)`,
          );
        }
      }
      for (const reviewer of (envBody && envBody.reviewers) || []) {
        if (
          !reviewer ||
          typeof reviewer.type !== "string" ||
          reviewer.type.length === 0
        ) {
          throw new Error(`${envPrefix}.reviewers entry is missing "type"`);
        }
        if (typeof reviewer.id !== "number" || !Number.isFinite(reviewer.id)) {
          throw new Error(
            `${envPrefix}.reviewers entry has a non-numeric "id"`,
          );
        }
      }
    }
  }
  for (const [section, allowed, constName, booleans] of SECTIONS)
    checkSection(`${section}_defaults`, doc[`${section}_defaults`], allowed, constName, booleans);
  return doc;
}

// ── gh-backed plumbing ──────────────────────────────────────────────────────

function ghApi(endpoint, { method, fields, input, token } = {}) {
  const args = ["api", endpoint];
  if (method) args.push("-X", method);
  for (const f of fields || []) args.push("-f", f);
  if (input !== undefined) args.push("--input", "-");
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    input,
  });
}

// The read token for a repo's owner: the per-owner read-only PAT when set
// (the workflow path), ambient gh auth otherwise (the operator path).
// fixMode always returns null (ambient) — the read-only PATs would 403 the
// writes, and locally the operator's own admin auth is the intended path.
function readToken(owner, fixMode) {
  if (fixMode) return null;
  return process.env[tokenEnvName(owner)] || null;
}

// Fetch the live repo + FULL ruleset bodies. Fails LOUD-and-DISTINCT on a
// 403/404 or any unexpected gh error (an OPERATIONAL failure — exit 1, "the
// alerting layer is broken", never drift).
//
// NO merge-flag canary here (removed): a CORRECT read-only Administration:Read
// PAT gets a repo object with the Contents-gated merge-setting keys ENTIRELY
// ABSENT (see diffRepo), so asserting `delete_branch_on_merge` here
// false-negatived and aborted every CI run. THE reliable Administration:Read
// gate is fetchActionsPermissions, which fetchLive always calls.
//
// `api` is injectable so the fetch path is unit-testable without a network /
// gh auth. The environment and security surfaces are fetched only when the
// repo declares them: every existing e2e/repo-settings-audit.test.js
// `fakeApi` has a closed route map that throws on an unrouted endpoint, and a
// repo managing nothing there needs no calls. Do NOT make these fetches
// unconditional.
function fetchLive(repo, token, api = ghApi, declaredEnvNames = [], desiredSecurityKeys = []) {
  const get = (endpoint) => JSON.parse(api(endpoint, { token }));
  const liveRepo = get(`repos/${repo}`);
  const list = get(`repos/${repo}/rulesets?per_page=100`);
  const liveRulesets = [];
  for (const r of Array.isArray(list) ? list : []) {
    // Org-level rulesets can surface on an org repo's list; they are not this
    // repo's to manage (or PUT) — scope to Repository-sourced ones.
    if (r.source_type && r.source_type !== "Repository") continue;
    liveRulesets.push(get(`repos/${repo}/rulesets/${r.id}`));
  }
  // fetchActionsPermissions runs BEFORE fetchSecurityAnalysis — load-bearing:
  // it is THE Administration:Read gate for the whole scan, and only once it
  // has succeeded is a 404 on the security-analysis endpoints safe to read as
  // "genuinely disabled". Do not reorder these two calls.
  const liveActionsPermissions = fetchActionsPermissions(repo, token, api);
  const liveEnvironments = declaredEnvNames.length
    ? fetchEnvironments(repo, declaredEnvNames, token, api)
    : {};
  const liveSecurityAnalysis = desiredSecurityKeys.length
    ? fetchSecurityAnalysis(repo, token, api, desiredSecurityKeys)
    : {};
  return { liveRepo, liveRulesets, liveActionsPermissions, liveEnvironments, liveSecurityAnalysis };
}

// gh reports an HTTP status on stderr and/or in the message; match both.
function errText(e) {
  return `${(e && e.stderr) || ""}${(e && e.message) || ""}`;
}

// The Actions-permissions surface (three standalone endpoints), and THE
// Administration:Read gate for the whole scan: GET actions/permissions has NO
// public exemption, so a response missing the admin-visible `enabled` boolean
// means the token lacks that surface — an OPERATIONAL failure (exit 1), never
// silent drift against undefined. The fork-PR endpoint's HTTP 422 on a PRIVATE
// repo is the ONE operational SKIP; any other error re-throws. The workflow
// endpoint (#868) has no skip case, and a 200 lacking either field's expected
// type is an OPERATIONAL failure too.
function fetchActionsPermissions(repo, token, api = ghApi) {
  const permissions = JSON.parse(
    api(`repos/${repo}/${ACTIONS_PERMISSIONS_ENDPOINT}`, { token }),
  );
  if (typeof permissions.enabled !== "boolean") {
    throw new Error(
      `repos/${repo}/${ACTIONS_PERMISSIONS_ENDPOINT} response has no 'enabled' boolean — ` +
        `the token lacks "Administration: Read" (Actions permissions) on ${repo}`,
    );
  }
  let forkApproval;
  try {
    forkApproval = JSON.parse(api(`repos/${repo}/${FORK_PR_APPROVAL_ENDPOINT}`, { token }));
  } catch (e) {
    if (!/HTTP 422|not allowed for private repositor/i.test(errText(e))) throw e;
    forkApproval = {
      skipped: true,
      reason: "fork-pr-contributor-approval endpoint returns HTTP 422 on a private repo",
    };
  }
  const workflow = JSON.parse(
    api(`repos/${repo}/${WORKFLOW_PERMISSIONS_ENDPOINT}`, { token }),
  );
  if (
    !workflow ||
    typeof workflow.default_workflow_permissions !== "string" ||
    typeof workflow.can_approve_pull_request_reviews !== "boolean"
  ) {
    throw new Error(
      `repos/${repo}/${WORKFLOW_PERMISSIONS_ENDPOINT} response lacks a string ` +
        `'default_workflow_permissions' or a boolean 'can_approve_pull_request_reviews' ` +
        `— cannot audit the GITHUB_TOKEN workflow defaults on ${repo}`,
    );
  }
  return { permissions, forkApproval, workflow };
}

// The Dependabot security-analysis surface: two standalone endpoints,
// GET/PUT/DELETE repos/{owner}/{repo}/vulnerability-alerts and
// .../automated-security-fixes, where the enable/disable VALUE is carried by
// the HTTP METHOD rather than a request body — `PUT` = on, `DELETE` = off,
// both bodiless. GET on `vulnerability-alerts` returns HTTP 204 (empty body)
// when enabled and 404 when disabled, with no JSON either way; GET on
// `automated-security-fixes` returns 200 JSON `{enabled, paused}` on current
// GitHub, but tolerates the older/edge 204-empty/404 shape too, because we
// have not verified every account/repo vintage returns the newer shape.
//
// (a) A 404 here is read as "the feature is genuinely OFF" — backwards from
// the standing rule that "a GitHub 404 means NOT AUTHORIZED, not NOT THERE",
// and sound ONLY because fetchLive calls fetchActionsPermissions first, which
// has already proven Administration:Read for this exact token on this exact
// repo. Do not read a 404 here as "disabled" in any code path that has not
// first cleared that gate.
//
// (b) HTTP 403 is an operational SKIP (informational — never drift), a
// DELIBERATE departure from every other unexpected status (which rethrow):
// the read-only PATs (REPO_SETTINGS_READ_*) predate this surface, and
// throwing would take the WHOLE fleet scan down over one repo's missing
// grant. The skip still reports LOUDLY as a `::notice` (printReport), the
// same contract as the fork-approval 422 skip.
//
// (c) `automated-security-fixes`'s `paused` field is deliberately NOT
// managed. GitHub pauses security fixes on its own (e.g. after a burst of
// failed CI runs on the auto-opened PRs) as rate limiting; asserting
// `paused: false` would turn GitHub's own backoff into permanent drift.
//
// A shape failure this module raises ITSELF (as opposed to a gh transport
// error), tagged so the catch below can tell the two apart.
function shapeError(message) {
  const err = new Error(message);
  err.shapeError = true;
  return err;
}

function fetchSecurityAnalysisKey(repo, endpoint, token, api) {
  try {
    const raw = api(`repos/${repo}/${endpoint}`, { token });
    const trimmed = typeof raw === "string" ? raw.trim() : raw;
    if (!trimmed) return { enabled: true }; // HTTP 204, empty body
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw shapeError(
        `repos/${repo}/${endpoint} returned a non-empty, non-JSON body — ` +
          `cannot determine enabled state`,
      );
    }
    if (parsed && typeof parsed.enabled === "boolean") {
      return { enabled: parsed.enabled };
    }
    // JSON without a boolean `enabled` is an operational failure, never a
    // silent default.
    throw shapeError(
      `repos/${repo}/${endpoint} returned an unexpected JSON shape (no ` +
        `boolean 'enabled'): ${trimmed}`,
    );
  } catch (e) {
    // A shape error raised by THIS function must never be re-classified by the
    // transport regexes below: its message interpolates the raw response body,
    // so a body merely CONTAINING "Not Found" would be silently downgraded to
    // `{enabled:false}`. Rethrow ours first.
    if (e && e.shapeError) throw e;
    const text = errText(e);
    if (/HTTP 404|Not Found/i.test(text)) return { enabled: false };
    if (/HTTP 403/.test(text)) {
      return {
        skipped: true,
        reason: `${endpoint} returned HTTP 403 — the read token lacks this surface`,
      };
    }
    throw e;
  }
}

// CodeQL default setup: GET returns 200 JSON `{state, languages,
// query_suite, ...}`. Unlike the two Dependabot endpoints, a 404 here is NOT
// read as "off" — "off" is `state: "not-configured"` in a 200 — so a 403 or
// 404 is an operational skip (a token without the grant, or a repo where
// code scanning is unavailable), never drift.
function fetchCodeqlDefaultSetup(repo, token, api) {
  const endpoint = CODEQL_DEFAULT_SETUP_ENDPOINT;
  let raw;
  try {
    raw = api(`repos/${repo}/${endpoint}`, { token });
  } catch (e) {
    const text = errText(e);
    if (/HTTP 40[34]/.test(text)) {
      return {
        skipped: true,
        reason: `${endpoint} returned ${text.match(/HTTP 40[34]/)[0]} — the read token lacks this surface, or code scanning is unavailable`,
      };
    }
    throw e;
  }
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed.state !== "string") {
    throw shapeError(
      `repos/${repo}/${endpoint} returned an unexpected shape (no string 'state')`,
    );
  }
  return { enabled: parsed.state === "configured" };
}

// `keys` is the manifest's declared security keys; the CodeQL endpoint is
// read only when it is declared, so a manifest that never asks for it never
// makes the call.
function fetchSecurityAnalysis(repo, token, api = ghApi, keys = []) {
  const live = {
    vulnerabilityAlerts: fetchSecurityAnalysisKey(repo, VULNERABILITY_ALERTS_ENDPOINT, token, api),
    automatedSecurityFixes: fetchSecurityAnalysisKey(
      repo,
      AUTOMATED_SECURITY_FIXES_ENDPOINT,
      token,
      api,
    ),
  };
  if (keys.includes("codeql_default_setup")) {
    live.codeqlDefaultSetup = fetchCodeqlDefaultSetup(repo, token, api);
  }
  if (SECRET_SCANNING_KEYS.some((k) => keys.includes(k))) {
    Object.assign(live, fetchSecretScanning(repo, token, api));
  }
  return live;
}

// Secret scanning + push protection: `security_and_analysis.<key>.status` on
// GET repos/{owner}/{repo}. GitHub leaves a key out when the token cannot see
// it or the plan does not offer it, so an absent key is a skip.
function fetchSecretScanning(repo, token, api) {
  const parsed = JSON.parse(api(`repos/${repo}`, { token }));
  const saa = (parsed && parsed.security_and_analysis) || {};
  const out = {};
  for (const key of SECRET_SCANNING_KEYS) {
    const status = saa[key] && saa[key].status;
    out[SECURITY_ANALYSIS_FIELDS[key].liveKey] =
      typeof status === "string"
        ? { enabled: status === "enabled" }
        : {
            skipped: true,
            reason: `security_and_analysis.${key} not reported (token scope or plan)`,
          };
  }
  return out;
}

// The Environments surface: one GET per DECLARED name. A 404 means the
// environment does not exist yet — DRIFT, never an operational failure — so it
// is represented as `{absent: true}`. Any OTHER error (403/500/network)
// propagates unchanged, loud-and-distinct like every other fetch* here.
function fetchEnvironments(repo, declaredNames, token, api = ghApi) {
  const out = {};
  for (const name of declaredNames || []) {
    const endpoint = `repos/${repo}/environments/${encodeURIComponent(name)}`;
    try {
      out[name] = JSON.parse(api(endpoint, { token }));
    } catch (e) {
      if (/HTTP 404|Not Found/i.test(errText(e))) {
        out[name] = { absent: true };
        continue;
      }
      throw e;
    }
    // Custom branch policies live on their own endpoint (#1331); fetched only
    // when the environment uses them, so other environments cost no call.
    const dbp = out[name].deployment_branch_policy;
    if (dbp && dbp.custom_branch_policies) {
      const policies = JSON.parse(
        api(`${endpoint}/deployment-branch-policies?per_page=100`, { token }),
      );
      out[name].branch_policies = (policies && policies.branch_policies) || [];
    }
  }
  return out;
}

// The environment PUT body for a manifest declaration: the managed keys
// GitHub's PUT takes as they are, and `deployment_branches` as the custom
// branch-policy mode (its names are separate writes, applyEnvironmentBranches).
function environmentPutBody(declared) {
  const body = {};
  for (const [key, value] of Object.entries(declared || {})) {
    if (key === "deployment_branches") {
      body.deployment_branch_policy = { protected_branches: false, custom_branch_policies: true };
    } else {
      body[key] = value;
    }
  }
  return body;
}

function findTrackingIssue(label, api = ghApi) {
  const res = JSON.parse(
    api(
      `repos/${ISSUE_REPO}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`,
    ),
  );
  return (
    (Array.isArray(res) ? res : []).find(
      (i) =>
        !i.pull_request &&
        typeof i.body === "string" &&
        i.body.includes(MARKER),
    ) || null
  );
}

function listIssueComments(number, api = ghApi) {
  const comments = [];
  for (let page = 1; page <= 10; page++) {
    const batch = JSON.parse(
      api(
        `repos/${ISSUE_REPO}/issues/${number}/comments?per_page=100&page=${page}`,
      ),
    );
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  return comments;
}

// Best-effort label creation (422 already-exists is the normal case).
function ensureLabel(label, api = ghApi) {
  try {
    api(`repos/${ISSUE_REPO}/labels`, {
      fields: [
        `name=${label}`,
        "color=d93f0b",
        "description=Automated CI health tracking (repo-settings drift audit)",
      ],
    });
  } catch {
    /* already exists / races are fine */
  }
}

// ── scan / report / issue / fix drivers ─────────────────────────────────────

function scanRepos(manifest, repos, fixMode) {
  const results = [];
  for (const repo of repos) {
    const owner = repo.split("/")[0];
    const token = readToken(owner, fixMode);
    const envNames = Object.keys(desiredEnvironments(manifest, repo));
    const desiredSecurity = effectiveSecurityAnalysis(manifest, repo);
    let live;
    try {
      live = fetchLive(repo, token, ghApi, envNames, Object.keys(desiredSecurity));
    } catch (e) {
      const envName = tokenEnvName(owner);
      console.error(`repo-settings-audit: FAILED to read ${repo}: ${e.message}`);
      console.error(
        `  This is an OPERATIONAL failure (exit 1), not drift — the audit's read path is broken.\n` +
          `  Check the ${envName} secret/env var (expired? unminted? missing "Administration: Read-only"?)\n` +
          `  or the ambient gh auth. See docs/CONSUMER-PROVISIONING.md "Platform-repo secrets".`,
      );
      const err = new Error(`read failure on ${repo}`);
      err.operational = true;
      throw err;
    }
    const diff = diffRepo({
      repo,
      desiredSettings: effectiveSettings(manifest, repo),
      desiredRulesets: desiredRulesets(manifest, repo),
      liveRepo: live.liveRepo,
      liveRulesets: live.liveRulesets,
    });
    // The other surfaces are diffed SEPARATELY (own endpoints) into the same
    // result buckets.
    const { findings, informational } = diff;
    const actions = effectiveActionsPermissions(manifest, repo);
    diffActionsPermissions(repo, actions, live.liveActionsPermissions, findings, informational);
    const envs = desiredEnvironments(manifest, repo);
    diffEnvironments(repo, envs, live.liveEnvironments, findings, informational);
    diffSecurityAnalysis(repo, desiredSecurity, live.liveSecurityAnalysis, findings, informational);
    results.push({ repo, ...diff, ...live });
  }
  return results;
}

function printReport(results) {
  for (const r of results) {
    // Every kind not named here counts as a ruleset finding.
    const count = (...kinds) => r.findings.filter((f) => kinds.includes(f.kind)).length;
    const flags = count("flag-drift");
    const actions = count("actions-permission-drift");
    const environments = count("environment-drift", "environment-absent");
    const security = count("security-analysis-drift");
    const rulesets = r.findings.length - flags - actions - environments - security;
    if (r.findings.length === 0) {
      console.log(repoOkLine(r.repo, r.liveRulesets.length, r.informational));
    } else {
      console.log(
        `== ${r.repo}: DRIFT — ${flags} flag(s), ` +
          `${actions} actions-permission(s), ${environments} environment(s), ` +
          `${security} security-analysis setting(s), ${rulesets} ruleset finding(s)`,
      );
      for (const f of r.findings)
        console.log(
          `::error title=repo-settings drift::${r.repo}: ${describeFinding(f)}`,
        );
    }
    const notVisible = unverifiableKeys(r.informational);
    if (notVisible.length) {
      console.log(
        `::notice title=repo-settings::${r.repo}: ${describeUnverifiable(notVisible)}`,
      );
    }
    for (const f of r.informational) {
      if (f.kind === "flag-not-visible") continue; // collapsed into the one notice above
      console.log(
        `::notice title=repo-settings::${r.repo}: ${describeInformational(f)}`,
      );
    }
  }
}

// The apply workflow (repo-settings-apply.yml) converges the same drift this
// audit reports, and both fire on the same manifest push. An audit that scans
// while an apply is mid-flight reads the not-yet-converged state and files an
// alert the apply is about to make false (#949, filed a minute before the
// apply fixed it). `queued` and `in_progress` only: a run parked at the
// reviewer gate has status `waiting` and may sit for days, and drift must
// still be reported then. Returns the in-flight run URLs. A lookup failure
// THROWS; the caller treats that as "not applying" (file the alert), because
// a missed alert costs more than a premature one.
const APPLY_WORKFLOW_FILE = "repo-settings-apply.yml";
const APPLY_IN_FLIGHT_STATUSES = ["in_progress", "queued"];

function findApplyRunsInFlight(api = ghApi) {
  const urls = [];
  for (const status of APPLY_IN_FLIGHT_STATUSES) {
    const res = JSON.parse(
      api(
        `repos/${ISSUE_REPO}/actions/workflows/${APPLY_WORKFLOW_FILE}/runs?status=${status}&per_page=100`,
      ),
    );
    for (const run of (res && res.workflow_runs) || []) {
      if (run && typeof run.html_url === "string") urls.push(run.html_url);
    }
  }
  return urls;
}

function runIssueLifecycle({
  findings,
  informational,
  label,
  dryRun,
  nowIso,
  api = ghApi,
  env = process.env,
}) {
  // Every issue read or write failure is an operational failure (exit 1).
  const attempt = (what, fn) => {
    try {
      fn();
      return true;
    } catch (e) {
      console.error(`repo-settings-audit: failed to ${what}: ${e.message}`);
      return false;
    }
  };
  const comment = (number, body) =>
    api(`repos/${ISSUE_REPO}/issues/${number}/comments`, { fields: [`body=${body}`] });
  let issue;
  if (!attempt("look up the tracking issue", () => (issue = findTrackingIssue(label, api))))
    return 1;
  if (findings.length === 0) {
    if (issue) {
      console.log(
        `::notice title=Repo settings::Clean scan — closing tracking issue #${issue.number}.`,
      );
      const closed =
        dryRun ||
        attempt(`close issue #${issue.number}`, () => {
          comment(issue.number, buildCloseComment({ nowIso, runUrl: runUrlFromEnv(env) }));
          api(`repos/${ISSUE_REPO}/issues/${issue.number}`, {
            method: "PATCH",
            fields: ["state=closed", "state_reason=completed"],
          });
        });
      if (!closed) return 1;
    }
    // Exit 0 even when flags were UNVERIFIABLE — a key this token cannot see is
    // not drift, so it never fails the run and never keeps the issue open.
    console.log(cleanScanSummary(informational));
    return 0;
  }

  // Drift: the ISSUE is the alert; this run stays green once it is filed.
  const summary = `${findings.length} drift finding(s) across ${new Set(findings.map((f) => f.repo)).size} repo(s)`;
  let applying = [];
  try {
    applying = findApplyRunsInFlight(api);
  } catch (e) {
    console.error(
      `::warning title=Repo settings::could not check for an apply run in progress (${e && e.message ? e.message.split("\n")[0] : "error"}); reporting drift anyway.`,
    );
  }
  if (applying.length) {
    // Nothing is filed or commented; the next audit (daily, or the next
    // manifest push) re-checks, and closes the issue if the apply converged.
    console.log(
      `::notice title=Repo settings::${summary}, but a ${APPLY_WORKFLOW_FILE} run is in progress ` +
        `(${applying.join(", ")}); deferring the alert to the next audit.`,
    );
    return 0;
  }
  if (!issue) {
    console.log(`::notice title=Repo settings::${summary} — opening the tracking issue.`);
    if (!dryRun) {
      ensureLabel(label, api);
      const opened = attempt("open the tracking issue", () => {
        const created = JSON.parse(
          api(`repos/${ISSUE_REPO}/issues`, {
            fields: [
              `title=${ISSUE_TITLE}`,
              `body=${buildIssueBody({ findings, informational, nowIso })}`,
              `labels[]=${label}`,
            ],
          }),
        );
        console.log(`Opened tracking issue #${created.number}: ${created.html_url}`);
      });
      if (!opened) return 1;
    } else {
      console.log(
        `(dry-run) would open "${ISSUE_TITLE}" [${label}] with:\n${renderFindings(findings, informational)}`,
      );
    }
    console.log(`ALERT FILED — ${summary}.`);
    return 0;
  }

  let reported;
  const read = attempt(`read issue #${issue.number}`, () => {
    reported = extractReportedFingerprints([
      issue.body,
      ...listIssueComments(issue.number, api).map((c) => c.body),
    ]);
  });
  if (!read) return 1;
  if (reported.has(fingerprint(findings))) {
    console.log(
      `OK — ${summary}; fingerprint already reported on tracking issue #${issue.number}. Nothing new.`,
    );
    return 0;
  }
  console.log(
    `::notice title=Repo settings::${summary} — fingerprint changed; commenting on issue #${issue.number}.`,
  );
  if (!dryRun) {
    const commented = attempt(`comment on issue #${issue.number}`, () =>
      comment(issue.number, buildComment({ findings, informational, nowIso })),
    );
    if (!commented) return 1;
  } else {
    console.log(`(dry-run) would comment:\n${renderFindings(findings, informational)}`);
  }
  console.log(`ALERT UPDATED — ${summary}.`);
  return 0;
}

// Build the fix plan from a scan: per repo, the flag PATCH body (drifted,
// non-forbidden keys only), the ruleset PUTs (drifted, matched by name, full
// library body, skipping lossy-PUT-guarded ones), the ruleset POSTs
// (manifest-only), and everything --fix deliberately will NOT touch.
function rulesetContext(repo, live) {
  const id = live.id;
  const html = live._links && live._links.html && live._links.html.href;
  const rn = (live.conditions && live.conditions.ref_name) || {};
  return {
    id,
    url: html || `https://github.com/${repo}/rules/${id}`,
    target: live.target,
    refs: [...(rn.include || [])].sort(),
  };
}

function buildFixPlan(manifest, results) {
  const plan = [];
  for (const r of results) {
    const desired = desiredRulesets(manifest, r.repo);
    const settings = effectiveSettings(manifest, r.repo);
    const patchBody = {};
    const manualOnly = [];
    // `flagLive` mirrors patchBody's keys with the LIVE value. The write-risk
    // classifier asks "can this write remove a capability the repo has now?",
    // which is unanswerable from the desired value alone.
    const flagLive = {};
    for (const f of r.findings) {
      if (f.kind !== "flag-drift") continue;
      if (f.manualOnly) manualOnly.push(f.key);
      else {
        patchBody[f.key] = settings[f.key];
        flagLive[f.key] = f.live;
      }
    }
    const skipNames = new Set(
      r.informational.filter((i) => i.fixSkip).map((i) => i.ruleset),
    );
    const driftedNames = new Set(
      r.findings
        .filter((f) => f.kind === "ruleset-drift")
        .map((f) => f.ruleset),
    );
    const liveByName = new Map(r.liveRulesets.map((l) => [l.name, l]));
    const puts = [];
    const skipped = [];
    for (const name of driftedNames) {
      if (skipNames.has(name)) {
        skipped.push(name);
        continue;
      }
      puts.push({
        name,
        id: liveByName.get(name).id,
        body: { name, ...desired[name] },
        // The PROJECTED live body — the same shape diffRuleset compares
        // against, so the classifier's delta is the audit's delta and not a
        // second, subtly different one.
        live: normalizeRuleset(liveByName.get(name)).projected,
        // …and the SAME normalization on the desired side, for the classifier
        // only (`body` stays the raw manifest body, which is what gets PUT).
        // Comparing sorted against unsorted made array ORDER read as a
        // difference: measured 2026-08-31 on run 33437449511, where
        // `cms-feature-branches` reported "`conditions` differs" on both
        // consumers whose conditions were identical. Fail-closed, but a
        // classifier that gates ordinary tightenings is the daily-approval
        // habit this whole mechanism exists to end.
        desiredSorted: sortRuleset({ name, ...desired[name] }),
        // The per-facet delta a reviewer is asked to approve, so the issue and
        // the log can show "bypass_actors: [] -> [...]" instead of two full
        // bodies to diff by eye (#396).
        changes: r.findings
          .filter((f) => f.kind === "ruleset-drift" && f.ruleset === name)
          .map((f) => ({ facet: f.facet, live: f.live, desired: f.desired })),
        // WHAT this ruleset is, for the reviewer: its settings page and the
        // refs it governs (#397 review).
        context: rulesetContext(r.repo, liveByName.get(name)),
      });
    }
    const posts = r.findings
      .filter((f) => f.kind === "ruleset-missing")
      .map((f) => ({
        name: f.ruleset,
        body: { name: f.ruleset, ...desired[f.ruleset] },
      }));
    const unmanaged = r.findings
      .filter((f) => f.kind === "ruleset-unmanaged")
      .map((f) => f.ruleset);
    // Actions-permissions PUTs — a surface SEPARATE from the flag PATCH body.
    // sha_pinning_required ECHOES the live enabled/allowed_actions so the PUT
    // can never disable Actions or narrow the allowed-actions policy;
    // approval_policy PUTs only its own field. The two workflow-permission keys
    // share ONE endpoint, so they become ONE PUT (pushed after this loop).
    const livePerms =
      (r.liveActionsPermissions && r.liveActionsPermissions.permissions) || {};
    const liveWorkflow =
      (r.liveActionsPermissions && r.liveActionsPermissions.workflow) || {};
    const actionsPuts = [];
    const workflowDrift = [];
    for (const f of r.findings) {
      if (f.kind !== "actions-permission-drift") continue;
      if (f.key === "sha_pinning_required") {
        actionsPuts.push({
          endpoint: `repos/${r.repo}/${ACTIONS_PERMISSIONS_ENDPOINT}`,
          key: f.key,
          live: f.live,
          body: {
            enabled: livePerms.enabled,
            allowed_actions: livePerms.allowed_actions,
            sha_pinning_required: f.desired,
          },
        });
      } else if (f.key === "approval_policy") {
        actionsPuts.push({
          endpoint: `repos/${r.repo}/${FORK_PR_APPROVAL_ENDPOINT}`,
          key: f.key,
          live: f.live,
          body: { approval_policy: f.desired },
        });
      } else if (WORKFLOW_PERMISSION_KEYS.includes(f.key)) {
        workflowDrift.push(f);
      }
    }
    if (workflowDrift.length) {
      // Desired value for each drifted key, the LIVE value echoed for the
      // other, so a PUT that fixes one can never rewrite the other.
      const body = {};
      for (const key of WORKFLOW_PERMISSION_KEYS) body[key] = liveWorkflow[key];
      const liveByKey = {};
      for (const f of workflowDrift) {
        body[f.key] = f.desired;
        liveByKey[f.key] = f.live;
      }
      actionsPuts.push({
        endpoint: `repos/${r.repo}/${WORKFLOW_PERMISSIONS_ENDPOINT}`,
        keys: workflowDrift.map((f) => f.key),
        liveByKey,
        body,
      });
    }
    // Environments — one PUT per DRIFTED-OR-ABSENT name with the full
    // manifest body (one endpoint per environment, not per key).
    //
    // ENV_FIX_FORBIDDEN is CREATE-ONLY, and the asymmetry is the security
    // property — not a convenience:
    //   - ABSENT  -> may be created. The body comes from the manifest, so the
    //     only reachable outcome is the DECLARED (protected) state.
    //   - EXISTS BUT DRIFTED -> never written. An approved apply-in-CI run holds
    //     administration:write, so if it could UPDATE its own gating environment
    //     it could strip the required reviewer and make EVERY future apply
    //     unattended. A human reconciles that; the drift still reaches the issue.
    const envDesired = desiredEnvironments(manifest, r.repo);
    const envState = new Map(); // name -> { forbidden, absent, drifted }
    for (const f of r.findings) {
      if (f.kind !== "environment-drift" && f.kind !== "environment-absent") continue;
      const s = envState.get(f.environment) || { forbidden: false, absent: false, drifted: false };
      s.forbidden = s.forbidden || !!f.fixForbidden;
      if (f.kind === "environment-absent") s.absent = true;
      else s.drifted = true;
      envState.set(f.environment, s);
    }
    const envNamesToFix = [];
    const envManualOnly = [];
    for (const [name, s] of envState) {
      // A forbidden name is fixable ONLY when it is purely absent.
      if (!s.forbidden || (s.absent && !s.drifted)) envNamesToFix.push(name);
      else envManualOnly.push(name);
    }
    const envPuts = envNamesToFix.map((name) => {
      const s = envState.get(name);
      const put = {
        environment: name,
        endpoint: `repos/${r.repo}/environments/${name}`,
        body: environmentPutBody(envDesired[name]),
        // Absent and nothing else: the write-risk classifier lets only a
        // CREATE through unattended (an update could remove a reviewer).
        create: s.absent && !s.drifted,
      };
      if (envDesired[name] && envDesired[name].deployment_branches) {
        put.deployment_branches = [...envDesired[name].deployment_branches].sort();
      }
      return put;
    });
    // Security-analysis writes. The ORDER is a real dependency, not cosmetics:
    // `automated_security_fixes` REQUIRES `vulnerability_alerts` (Dependabot
    // cannot open a PR resolving an alert that doesn't exist), and push
    // protection requires secret scanning. So prerequisites are enabled FIRST
    // and disabled LAST (MANAGED_SECURITY_ANALYSIS_KEYS order and its
    // reverse; codeql_default_setup depends on neither), and every enable is
    // emitted before every disable, so a repo drifting in BOTH directions on
    // one run still orders correctly.
    const securityFindings = r.findings.filter((f) => f.kind === "security-analysis-drift");
    const inOrder = (keys, on) =>
      keys.map((key) => securityFindings.find((f) => f.key === key && !f.desired === !on));
    const securityWrites = [
      ...inOrder(MANAGED_SECURITY_ANALYSIS_KEYS, true),
      ...inOrder([...MANAGED_SECURITY_ANALYSIS_KEYS].reverse(), false),
    ]
      .filter(Boolean)
      .map((f) => {
        const write = { endpoint: `repos/${r.repo}/${SECURITY_ANALYSIS_FIELDS[f.key].endpoint}` };
        if (f.key === "codeql_default_setup") {
          const state = f.desired ? "configured" : "not-configured";
          return { ...write, method: "PATCH", key: f.key, desired: f.desired, body: { state } };
        }
        if (SECRET_SCANNING_KEYS.includes(f.key)) {
          const status = f.desired ? "enabled" : "disabled";
          return {
            endpoint: `repos/${r.repo}`,
            method: "PATCH",
            key: f.key,
            desired: f.desired,
            body: { security_and_analysis: { [f.key]: { status } } },
          };
        }
        return { ...write, method: f.desired ? "PUT" : "DELETE", key: f.key, desired: f.desired };
      });
    const anyListed = [
      manualOnly, puts, posts, skipped, unmanaged,
      actionsPuts, envPuts, envManualOnly, securityWrites,
    ].some((l) => l.length);
    if (Object.keys(patchBody).length || anyListed) {
      plan.push({
        repo: r.repo,
        patchBody,
        flagLive,
        manualOnly,
        puts,
        posts,
        skipped,
        unmanaged,
        actionsPuts,
        envPuts,
        envManualOnly,
        securityWrites,
      });
    }
  }
  return plan;
}

function printFixPlan(plan, informational = []) {
  if (plan.length === 0) {
    const unverifiableCount =
      unverifiableKeys(informational).length +
      unverifiableRulesetFields(informational).length;
    console.log(
      unverifiableCount
        ? `Fix plan: EMPTY — no verifiable drift found; ${unverifiableCount} field(s) UNVERIFIABLE. Nothing to apply.`
        : "Fix plan: EMPTY — live settings already match the manifest. Nothing to apply.",
    );
    return;
  }
  console.log("Fix plan (nothing applied without --yes):");
  for (const p of plan) {
    console.log(`== ${p.repo}`);
    for (const [key, value] of Object.entries(p.patchBody)) {
      console.log(
        `   PATCH repos/${p.repo}  ${key} -> ${JSON.stringify(value)}`,
      );
    }
    for (const key of p.manualOnly) {
      console.log(
        `   MANUAL-ONLY key \`${key}\` drifted — --fix refuses to PATCH it; reconcile by hand.`,
      );
    }
    for (const put of p.puts) {
      console.log(
        `   PUT repos/${p.repo}/rulesets/${put.id} ("${put.name}"):`,
      );
      for (const c of put.changes || []) {
        console.log(
          `     ${c.facet}: ${JSON.stringify(c.live)} -> ${JSON.stringify(c.desired)}`,
        );
      }
      console.log(`     full body: ${JSON.stringify(sortRuleset(put.body))}`);
    }
    for (const put of p.actionsPuts || []) {
      const keys = Array.isArray(put.keys) ? put.keys : [put.key];
      console.log(
        `   PUT ${put.endpoint}  ` +
          keys.map((k) => `${k} -> ${JSON.stringify(put.body[k])}`).join(", ") +
          ` (full body: ${JSON.stringify(put.body)})`,
      );
    }
    for (const post of p.posts) {
      console.log(
        `   POST repos/${p.repo}/rulesets ("${post.name}") — declared but absent live:`,
      );
      console.log(`     ${JSON.stringify(sortRuleset(post.body))}`);
    }
    for (const name of p.skipped) {
      console.log(
        `   SKIPPED ruleset "${name}" — its live body carries an unknown non-allowlisted field ` +
          `(a manifest-built PUT would drop it). Reconcile by hand or extend the manifest.`,
      );
    }
    for (const name of p.unmanaged) {
      console.log(
        `   UNMANAGED live ruleset "${name}" — --fix never deletes; declare it or delete it by hand.`,
      );
    }
    for (const put of p.envPuts || []) {
      console.log(`   PUT ${put.endpoint} with the manifest body${put.create ? " (create)" : ""}:`);
      console.log(`     ${JSON.stringify(put.body)}`);
      if (put.deployment_branches) {
        console.log(
          `   then ${put.endpoint}/deployment-branch-policies: exactly ${JSON.stringify(put.deployment_branches)} (POST missing, DELETE extra)`,
        );
      }
    }
    for (const name of p.envManualOnly || []) {
      console.log(
        `   FIX-FORBIDDEN environment "${name}" drifted — --fix refuses to write it (it gates ` +
          `this very apply path's own reviewer approval; a write here could remove that gate ` +
          `and leave every future apply unattended). Reconcile by hand.`,
      );
    }
    for (const w of p.securityWrites || []) {
      console.log(
        `   ${w.method} ${w.endpoint}  ${w.key} -> ${JSON.stringify(w.desired)} (no request body)`,
      );
    }
  }
}

// The plan as ONE structured document — every write with its write-risk
// verdict, its reason, and the facet-level `changes` a reviewer approves —
// plus the unfixables. This is what crosses the job boundary to the approval
// issue and the job summary (`--plan-json`), so those can render a diff
// rather than re-parse the prose above. `risk` is classifyPlan(plan).
function writeChanges(w) {
  switch (w.kind) {
    case "flag":
    case "actions-permission":
      return [{ facet: w.key, live: w.live === undefined ? null : w.live, desired: w.desired }];
    case "security-analysis":
      // The METHOD is the value on this surface and the live side is not read
      // by the plan; `null` says "not known", not "was off".
      return [{ facet: w.key, live: null, desired: w.desired }];
    case "ruleset-put":
      return w.changes || [];
    case "ruleset-post":
    case "environment-put":
      return [{ facet: "(new)", live: null, desired: w.desired }];
    default:
      return [];
  }
}

function planDocument(plan, risk) {
  const writes = [];
  // classifyPlan's `gated`/`safe` entries are copies of `writes` entries;
  // match them back by position so the document keeps apply order.
  const classified = [...(risk.gated || []), ...(risk.safe || [])];
  for (const w of risk.writes || []) {
    const c = classified.find(
      (x) => x.repo === w.repo && x.kind === w.kind && x.key === w.key && x.name === w.name,
    );
    writes.push({
      repo: w.repo,
      kind: w.kind,
      ...(w.key !== undefined ? { key: w.key } : {}),
      ...(w.name !== undefined ? { name: w.name } : {}),
      verdict: c ? c.verdict : "gated",
      reason: c ? c.reason : "(unclassified write)",
      changes: writeChanges(w),
      ...(w.context ? { context: w.context } : {}),
    });
  }
  return { writes, unfixables: planUnfixables(plan) };
}

function applyFixPlan(plan) {
  for (const p of plan) {
    if (Object.keys(p.patchBody).length) {
      applyWrite(`repos/${p.repo}`, "PATCH", p.patchBody);
    }
    for (const put of p.puts) {
      applyWrite(`repos/${p.repo}/rulesets/${put.id}`, "PUT", put.body);
    }
    for (const post of p.posts) {
      applyWrite(`repos/${p.repo}/rulesets`, "POST", post.body);
    }
    for (const put of p.actionsPuts || []) {
      applyWrite(put.endpoint, "PUT", put.body);
    }
    // envManualOnly names are never written here — buildFixPlan already kept
    // them out of envPuts (see ENV_FIX_FORBIDDEN above).
    for (const put of p.envPuts || []) {
      applyWrite(put.endpoint, "PUT", put.body);
      if (put.deployment_branches) applyEnvironmentBranches(put);
    }
    // The Dependabot entries carry NO body — the method IS the value; the
    // codeql and secret scanning PATCHes carry a JSON `body`.
    for (const w of p.securityWrites || []) {
      applyWrite(w.endpoint, w.method, w.body);
    }
  }
}

// Make an environment's custom branch policies exactly `put.deployment_branches`
// (#1331): POST each missing branch, then DELETE every other policy (a tag
// policy or an extra branch widens who can deploy). Adds come first, so a
// failure part-way never leaves the environment with no deployable branch;
// the failed write stops the apply and the next audit reports what is left.
function applyEnvironmentBranches(put, api = ghApi, write = applyWrite) {
  const base = `${put.endpoint}/deployment-branch-policies`;
  const live = JSON.parse(api(`${base}?per_page=100`));
  const policies = (live && live.branch_policies) || [];
  const have = new Set(policies.filter((b) => b.type !== "tag").map((b) => b.name));
  for (const name of put.deployment_branches) {
    if (!have.has(name)) write(base, "POST", { name, type: "branch" });
  }
  for (const b of policies) {
    if (b.type === "tag" || !put.deployment_branches.includes(b.name)) {
      write(`${base}/${b.id}`, "DELETE", undefined);
    }
  }
}

// `body === undefined` sends NO request body (`--input -` omitted): the
// vulnerability-alerts / automated-security-fixes endpoints take none on PUT
// or DELETE, and an empty payload is not "the same write with nothing in it".
function applyWrite(endpoint, method, body) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  try {
    ghApi(endpoint, { method, input: payload });
    console.log(`applied ${method} ${endpoint}${payload === undefined ? " (no request body)" : ""}`);
  } catch (e) {
    // 409/422 = the API rejected the payload (shape change, race). NEVER
    // delete+recreate — print exactly what failed and stop.
    console.error(`repo-settings-audit: ${method} ${endpoint} FAILED: ${e.message}`);
    if (payload !== undefined) console.error(`  payload: ${payload}`);
    const err = new Error(`write failure: ${method} ${endpoint}`);
    err.operational = true;
    throw err;
  }
}

// ── main ────────────────────────────────────────────────────────────────────

function main() {
  const manifestArg = arg("manifest", "");
  const manifestPath = manifestArg
    ? path.resolve(process.cwd(), manifestArg)
    : path.resolve(__dirname, "..", "repo-settings.yml");
  const issueMode = flag("issue");
  const fixMode = flag("fix");
  const yes = flag("yes");
  // The ungated apply lane passes this. It re-derives the write-risk verdict
  // from the plan it is ABOUT TO APPLY and refuses everything if any write is
  // not provably non-weakening — so a wrong workflow `if:` costs a red job,
  // never an unattended weakening write.
  const refuseWeakening = flag("refuse-weakening");
  const dryRun = flag("dry-run");
  const label = arg("label", "ci");
  const filter = argAll("repo");
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  // --issue drives the tracking-issue lifecycle, whose auto-close treats a
  // findings-empty scan as GLOBALLY clean (comments + PATCHes the issue to
  // state=closed). Scoping the scan with --repo would let a clean SUBSET close
  // the alert while another (unscanned) managed repo is still drifted. The
  // shipped daily workflow always scans ALL repos with no --repo; this refuses
  // the unsafe manual combination.
  if (issueMode && filter.length) {
    console.error(
      "repo-settings-audit: --issue audits ALL managed repos (its auto-close treats a clean " +
        "scan as globally clean); drop --repo, or run the scoped scan without --issue.",
    );
    return 1;
  }

  let manifest;
  try {
    manifest = loadManifest(manifestPath);
  } catch (e) {
    console.error(`repo-settings-audit: cannot load manifest: ${e.message}`);
    return 1;
  }

  const allRepos = Object.keys(manifest.repos);
  const repos = filter.length
    ? allRepos.filter((r) => filter.includes(r))
    : allRepos;
  if (filter.length && repos.length !== filter.length) {
    const unknown = filter.filter((r) => !allRepos.includes(r));
    console.error(
      `repo-settings-audit: --repo ${unknown.join(", ")} not declared in ${manifestPath}`,
    );
    return 1;
  }

  let results;
  try {
    results = scanRepos(manifest, repos, fixMode);
  } catch (e) {
    if (!e.operational)
      console.error(`repo-settings-audit: scan failed: ${e.message}`);
    return 1;
  }

  const findings = results.flatMap((r) => r.findings);
  const informational = results.flatMap((r) => r.informational);

  if (flag("json")) {
    console.log(
      JSON.stringify(
        { repos, findings, informational, fingerprint: fingerprint(findings) },
        null,
        2,
      ),
    );
  } else {
    printReport(results);
  }

  if (issueMode) {
    return runIssueLifecycle({
      findings,
      informational,
      label,
      dryRun,
      nowIso,
    });
  }

  if (fixMode) {
    const plan = buildFixPlan(manifest, results);
    printFixPlan(plan, informational);
    const risk = classifyPlan(plan);
    const unfixables = planUnfixables(plan);
    // ONE machine-readable line, so a caller never has to parse the prose
    // above it. `gated` is what decides whether a human is asked; `writes` is
    // what decides whether there is anything to ask ABOUT.
    console.log(
      `repo-settings-plan: writes=${risk.writes.length} safe=${risk.safe.length} ` +
        `gated=${risk.gated.length} unfixable=${unfixables.length}`,
    );
    for (const g of risk.gated) console.log(`   NEEDS-REVIEW ${g.repo}: ${g.reason}`);
    // The structured twin of the prose above, for whoever has to SHOW this
    // plan to a human (the approval issue, the job summary). Written before
    // any early return so a "no applicable writes" plan is documented too.
    const planJson = arg("plan-json", "");
    if (planJson) {
      fs.writeFileSync(
        path.resolve(process.cwd(), planJson),
        JSON.stringify(planDocument(plan, risk), null, 2) + "\n",
      );
    }
    if (plan.length === 0) return 0;
    // A plan can be non-empty and yet contain NOTHING this tool will write —
    // a manual-only key, a fix-skipped or unmanaged ruleset, a fix-forbidden
    // environment. Exiting 2 there told the workflow "changes pending" and
    // sent a human to approve an apply with no writes in it, which then
    // re-audited, found the finding intact, and went red. There is no approval
    // that fixes these; the audit issue is where they belong.
    if (risk.writes.length === 0) {
      console.log(
        `Plan-only: NO APPLICABLE WRITES — ${unfixables.length} finding(s) need manual ` +
          "reconciliation and cannot be applied by this tool:",
      );
      for (const u of unfixables) console.log(`   ${u}`);
      return 0;
    }
    if (refuseWeakening && risk.gated.length) {
      console.error(
        `repo-settings-audit: --refuse-weakening: ${risk.gated.length} planned write(s) ` +
          "could reduce protection, or are not on the non-weakening allowlist. Refusing the " +
          "WHOLE plan — re-run this convergence through the reviewer-gated path.",
      );
      for (const g of risk.gated) console.error(`  ${g.repo}: ${g.reason}`);
      return 1;
    }
    if (!yes) {
      console.log(
        "Plan-only (no --yes): exiting 2 with changes pending. Re-run with --yes to apply.",
      );
      return 2;
    }
    try {
      applyFixPlan(plan);
    } catch (e) {
      if (!e.operational)
        console.error(`repo-settings-audit: apply failed: ${e.message}`);
      return 1;
    }
    // Re-audit: a PATCH silently ignoring a field (or a PUT normalizing one)
    // must not report success. Unfixables (manual-only keys, unmanaged or
    // fix-skipped rulesets) also keep this non-zero — honestly.
    let recheck;
    try {
      recheck = scanRepos(manifest, repos, fixMode);
    } catch (e) {
      if (!e.operational)
        console.error(`repo-settings-audit: re-audit failed: ${e.message}`);
      return 1;
    }
    const remaining = recheck.flatMap((r) => r.findings);
    // A finding that persists because this tool REFUSES to write it is not an
    // apply failure — it was reported before the apply, it is reported by the
    // daily audit, and there is no run of this command that clears it. Only a
    // finding the plan meant to write, or one that appeared during the apply,
    // means the write did not take.
    const knownUnfixable = new Set(
      plan.flatMap((p) =>
        [
          ...(p.manualOnly || []).map((k) => `${p.repo}|flag|${k}`),
          ...(p.skipped || []).map((n) => `${p.repo}|ruleset|${n}`),
          ...(p.unmanaged || []).map((n) => `${p.repo}|ruleset|${n}`),
          ...(p.envManualOnly || []).map((n) => `${p.repo}|environment|${n}`),
        ],
      ),
    );
    const unresolved = remaining.filter((f) => !knownUnfixable.has(findingKey(f)));
    const tolerated = remaining.filter((f) => knownUnfixable.has(findingKey(f)));
    for (const f of tolerated)
      console.log(
        `repo-settings-audit: still unreconciled (manual-only, unchanged by this run): ` +
          `${f.repo}: ${describeFinding(f)}`,
      );
    if (unresolved.length) {
      console.error(
        `repo-settings-audit: ${unresolved.length} finding(s) PERSIST after apply:`,
      );
      for (const f of unresolved)
        console.error(`  ${f.repo}: ${describeFinding(f)}`);
      return 2;
    }
    console.log(
      "Applied + re-audited: live settings now match repo-settings.yml.",
    );
    return 0;
  }

  return findings.length ? 2 : 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  // Exported so a test can compare two scans the way the re-audit does.
  findingKey,
  // Exported for the (w4) regression test: the fix-forbidden suffix must tell
  // the truth about each state, and that is only assertable on the real fn.
  describeFinding,
  // Exported alongside it for the same reason (the security-analysis-skipped
  // regression test needs to assert its wording directly, not through
  // printReport's console.log side effect).
  describeInformational,
  MARKER,
  ISSUE_TITLE,
  ISSUE_REPO,
  MANAGED_REPO_KEYS,
  FIX_FORBIDDEN_KEYS,
  MANAGED_ACTIONS_PERMISSION_KEYS,
  ACTIONS_PERMISSIONS_ENDPOINT,
  FORK_PR_APPROVAL_ENDPOINT,
  WORKFLOW_PERMISSIONS_ENDPOINT,
  MANAGED_ENVIRONMENT_KEYS,
  applyEnvironmentBranches,
  environmentPutBody,
  ENV_FIX_FORBIDDEN,
  MANAGED_SECURITY_ANALYSIS_KEYS,
  VULNERABILITY_ALERTS_ENDPOINT,
  AUTOMATED_SECURITY_FIXES_ENDPOINT,
  CODEQL_DEFAULT_SETUP_ENDPOINT,
  KNOWN_RULE_TYPES,
  RULESET_SERVER_KEYS,
  RULESET_BODY_KEYS,
  DEFAULT_DISMISSAL_RESTRICTION,
  DRIFT_ON_EXTRA_PARAM_KEYS,
  ownerSlug,
  tokenEnvName,
  canonical,
  deepEqual,
  loadManifest,
  effectiveSettings,
  effectiveActionsPermissions,
  effectiveSecurityAnalysis,
  desiredRulesets,
  desiredEnvironments,
  sortRuleset,
  sortReviewers,
  normalizeRuleset,
  normalizeEnvironment,
  diffRuleset,
  diffRepo,
  diffActionsPermissions,
  diffEnvironments,
  diffSecurityAnalysis,
  fetchLive,
  fetchActionsPermissions,
  fetchEnvironments,
  fetchSecurityAnalysis,
  fingerprint,
  fingerprintBlock,
  extractReportedFingerprints,
  unverifiableKeys,
  unverifiableRulesetFields,
  repoOkLine,
  describeUnverifiable,
  cleanScanSummary,
  renderFindings,
  buildIssueBody,
  buildComment,
  buildCloseComment,
  runUrlFromEnv,
  findApplyRunsInFlight,
  runIssueLifecycle,
  APPLY_WORKFLOW_FILE,
  buildFixPlan,
  printFixPlan,
  printReport,
  planDocument,
};
