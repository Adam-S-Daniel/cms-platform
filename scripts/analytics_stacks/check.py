"""Is a site's stacks what the platform commit expects?

    PYTHONPATH=.cms-platform/scripts python3 -P -m analytics_stacks.check \\
        --root .cms-platform --config site/_config.yml \\
        --repository <owner>/<repo> --release <tag> \\
        --context rollup|stacks|daily [--report FILE] --github-output "$GITHUB_OUTPUT"

Runs under a describe-only role (aws-estate's gha-analytics-check-<prefix>)
and reports one state, most severe first:

  blocked     needs a hand deploy: a stack is missing, its status is not a
              settled *_COMPLETE (in progress, REVIEW_IN_PROGRESS,
              UPDATE_ROLLBACK_FAILED, ROLLBACK_COMPLETE), it was not deployed
              through a site service role, or its PermissionsBoundaryArn is
              not a site boundary.
  unreadable  (--context daily only) the check role was refused reading a
              stack: aws-estate's site-deploy-bootstrap stack has not been
              deployed with the five-stack check role yet. A finding, not an
              error.
  drift       a deployed GitHubOrg / GitHubRepo / GitHubRepository /
              ResourcePrefix / ProductionDomainName / SiteApex / FunctionName /
              AppMonitorName / Domain does not name this repository, its
              prefix or its host. A change set keeps every such parameter, so
              only a hand deploy fixes it.
  stale       a stack's TemplateDigest is empty or differs from the digest of
              the platform commit at --root, or (daily) it is still on the
              shared `cfn-site-stacks` role or `boundary-site-stacks`
              boundary, not its site's own (cms-platform#1343).
  current     every stamp matches.

Contexts:
  rollup, stacks  the two analytics stacks (STACKS). The role is
                  `cfn-site-stacks` or `cfn-site-<prefix>` and the boundary is
                  `boundary-site-stacks` or `boundary-site-<prefix>`, so a site
                  mid-migration does not turn red.
  daily           all five stacks (ALL_STACKS): bootstrap, oauth-proxy, rum
                  (only when the site's _config.yml sets
                  analytics.cloudwatch_rum.app_monitor_id, or the stack
                  exists), analytics and analytics-api (only when the site
                  sets cms.analytics, or the stack exists). The shared role
                  and boundary read `stale`: the stack is not yet on its
                  site's own. Never red: it feeds the `Site stacks check`
                  issue (--report writes its Markdown body).

(`unknown`, a role secret that is not set, is decided by the workflow before
this runs.) Writes `state=<state>` and `prefix=<prefix>` to --github-output
and prints a GitHub annotation per finding: an error where --context makes
the state red, a notice otherwise. Exit 0 once a state is known; 1 when it
could not be decided (an AWS call failed other than a daily AccessDenied, the
config is unreadable).

Nothing printed names an ARN or the account id: hand-deploy commands use
placeholders for the role and boundary ARNs.
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

import yaml

from analytics_rollup.settings import read as read_site_settings
from analytics_stacks import (
    ALL_STACKS,
    API,
    BOOTSTRAP,
    BOUNDARY_NAME,
    DIGEST_PARAMETER,
    INFRASTRUCTURE,
    OAUTH_PROXY,
    RUM,
    SERVICE_ROLE_NAME,
    STACKS,
    Stack,
    rum_boundary,
    site_boundary,
    site_role,
)
from analytics_stacks.aws import Aws, AwsError
from analytics_stacks.digest import stack_digest

SEVERITY = ("current", "stale", "drift", "unreadable", "blocked")
CONTEXTS = ("rollup", "stacks", "daily")
# What makes each context red. `daily` is never red: it feeds an issue.
RED = {"rollup": {"stale", "drift", "blocked"}, "stacks": {"drift", "blocked"}, "daily": set()}


@dataclass(frozen=True)
class Finding:
    stack: Stack
    state: str
    message: str


@dataclass(frozen=True)
class Site:
    owner: str
    repo: str
    host: str
    admin_host: str

    @property
    def prefix(self) -> str:
        return self.host.replace(".", "-")


def parameters(desc: dict) -> dict[str, str]:
    out = {}
    for p in desc.get("Parameters") or []:
        if isinstance(p, dict) and isinstance(p.get("ParameterKey"), str):
            out[p["ParameterKey"]] = str(p.get("ParameterValue") or "")
    return out


def _settled(status: str) -> bool:
    return status.endswith("_COMPLETE") and status not in {"ROLLBACK_COMPLETE", "DELETE_COMPLETE"}


def expected_identity(stack: Stack, site: Site) -> dict[str, str]:
    if stack is INFRASTRUCTURE:
        return {"GitHubOrg": site.owner, "GitHubRepo": site.repo, "ResourcePrefix": site.prefix}
    if stack is API:
        return {"GitHubRepository": f"{site.owner}/{site.repo}", "ResourcePrefix": site.prefix}
    if stack is BOOTSTRAP:
        return {
            "GitHubOrg": site.owner,
            "GitHubRepo": site.repo,
            "ResourcePrefix": site.prefix,
            "ProductionDomainName": site.host,
        }
    if stack is OAUTH_PROXY:
        return {"SiteApex": site.host, "FunctionName": f"{site.prefix}-oauth-proxy"}
    if stack is RUM:
        return {"AppMonitorName": site.prefix, "Domain": site.host}
    raise ValueError(f"no identity rules for the {stack.key} stack")


def _name_after(arn: str, kind: str) -> str:
    """The IAM name in a role or policy ARN ('' when it is not one)."""
    _, sep, rest = arn.partition(f":{kind}/")
    return rest if sep else ""


def own_boundary(stack: Stack, prefix: str) -> str:
    return rum_boundary(prefix) if stack is RUM else site_boundary(prefix)


def evaluate_stack(stack: Stack, desc: dict | None, digest: str, site: Site, context: str = "stacks") -> list[Finding]:
    """The findings for one stack. `context` decides how the shared role and
    boundary read: `daily` says `stale` (not yet on the site's own); the
    analytics contexts accept either, so nothing turns red mid-migration."""
    name = stack.name(site.prefix)
    if desc is None:
        return [Finding(stack, "blocked", f"{name} does not exist")]
    found: list[Finding] = []
    status = str(desc.get("StackStatus") or "")
    if not _settled(status):
        found.append(Finding(stack, "blocked", f"{name} is in status {status or 'unknown'}"))
    daily = context == "daily"
    own_role = site_role(site.prefix)
    role = _name_after(str(desc.get("RoleARN") or ""), "role")
    if role == own_role or (role == SERVICE_ROLE_NAME and not daily):
        pass
    elif role == SERVICE_ROLE_NAME:
        found.append(Finding(stack, "stale", f"{name} is not yet on its site's service role ({own_role}), still on {SERVICE_ROLE_NAME}"))
    else:
        found.append(Finding(stack, "blocked", f"{name} was not deployed through a site service role ({own_role})"))
    params = parameters(desc)
    own_bound = own_boundary(stack, site.prefix)
    bound = _name_after(params.get("PermissionsBoundaryArn", ""), "policy")
    if bound == own_bound or (bound == BOUNDARY_NAME and not daily):
        pass
    elif bound == BOUNDARY_NAME:
        found.append(Finding(stack, "stale", f"{name} is not yet on its site's boundary ({own_bound}), still on {BOUNDARY_NAME}"))
    else:
        found.append(Finding(stack, "blocked", f"{name}'s PermissionsBoundaryArn is not {own_bound}"))
    for key, want in expected_identity(stack, site).items():
        if params.get(key) != want:
            # The deployed value is public data (an owner, repo, prefix or
            # host), but it is not echoed: the parameter name is enough to act on.
            found.append(Finding(stack, "drift", f"{name}'s {key} does not match {want}"))
    stamp = params.get(DIGEST_PARAMETER, "")
    if not stamp:
        found.append(Finding(stack, "stale", f"{name} has no {DIGEST_PARAMETER} stamp yet"))
    elif stamp != digest:
        found.append(Finding(stack, "stale", f"{name} was built from other files than this platform commit's"))
    return found


def overall(findings: list[Finding]) -> str:
    worst = "current"
    for f in findings:
        if SEVERITY.index(f.state) > SEVERITY.index(worst):
            worst = f.state
    return worst


_PLACEHOLDER_ENV = "AWS_PROFILE=site-operator CFN_SERVICE_ROLE_ARN=<{role} ARN> PERMISSIONS_BOUNDARY_ARN=<{boundary} ARN>"


def hand_deploy(stack: Stack, site: Site, release: str, context: str = "stacks") -> str:
    """The command that brings one stack up to date, with the role and boundary
    ARNs as placeholders (site repositories are public)."""
    if context == "daily":
        env = _PLACEHOLDER_ENV.format(role=site_role(site.prefix), boundary=own_boundary(stack, site.prefix))
        if stack is BOOTSTRAP:
            return f"from this repository's checkout (its wrapper fetches the platform at platform.lock's {release}): {env} bash infrastructure/bootstrap/deploy.sh"
        if stack is OAUTH_PROXY:
            return (
                f"from this repository's checkout (its wrapper fetches the platform at platform.lock's {release}; "
                f"leave GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET unset to keep the stored credentials): {env} bash oauth-proxy/deploy.sh"
            )
        extra = f"APEX_DOMAIN={site.host} "
        script = "infrastructure/rum/deploy.sh"
        if stack in STACKS:
            extra = f"GITHUB_ORG={site.owner} GITHUB_REPO={site.repo} APEX_DOMAIN={site.host} "
            if stack is API and site.admin_host:
                extra += f"ADMIN_DOMAIN={site.admin_host} "
            script = "infrastructure/analytics/deploy.sh" if stack is INFRASTRUCTURE else "analytics-api/deploy.sh"
        return f"from a cms-platform checkout at {release}: {extra}{env} bash {script}"
    env = f"AWS_PROFILE=site-operator GITHUB_ORG={site.owner} GITHUB_REPO={site.repo} APEX_DOMAIN={site.host}"
    if stack is API and site.admin_host:
        env += f" ADMIN_DOMAIN={site.admin_host}"
    script = "infrastructure/analytics/deploy.sh" if stack is INFRASTRUCTURE else "analytics-api/deploy.sh"
    return (
        f"from a cms-platform checkout at {release}: {env} "
        f"PERMISSIONS_BOUNDARY_ARN=<{BOUNDARY_NAME} ARN> bash {script} --role-arn <{SERVICE_ROLE_NAME} ARN>"
    )


def fix_for(finding: Finding, site: Site, release: str, context: str) -> str:
    if finding.state == "unreadable":
        return (
            "deploy aws-estate's site-deploy-bootstrap stack with the five-stack check role "
            "(it adds DescribeStacks on the bootstrap, oauth-proxy and rum stacks), then re-run"
        )
    # The two analytics stacks are redeployed by the Analytics stacks workflow
    # when they are merely stale and have no migration left to do.
    if finding.state == "stale" and finding.stack in STACKS and context != "daily":
        if context == "rollup":
            return (
                "approve the `Analytics stacks` run waiting at this repository's `aws` environment, "
                "or dispatch `Analytics stacks` (Actions > Analytics stacks > Run workflow)"
            )
        return "deploying it now"
    if finding.state == "blocked" and finding.message.endswith("_IN_PROGRESS") and "REVIEW_IN_PROGRESS" not in finding.message:
        return "an operation is in progress on it; re-run when it settles (do not deploy over it)"
    fix = "deploy by hand (docs/SITE-ANALYTICS.md, Keeping the stacks current): " + hand_deploy(finding.stack, site, release, context)
    if context == "daily" and finding.state == "blocked" and "PermissionsBoundaryArn is not" in finding.message:
        # A service role may only touch roles that already carry a boundary it
        # allows, so the deploy that first adds one runs as admin, unassisted.
        fix += (
            " (if the stack's roles carry no permissions boundary yet, run this once with "
            "AWS_PROFILE=admin and CFN_SERVICE_ROLE_ARN unset, then once more as shown)"
        )
    return fix


def annotate(findings: list[Finding], state: str, site: Site, release: str, context: str) -> list[str]:
    red = RED[context]
    lines = []
    for f in findings:
        level = "error" if f.state in red else ("warning" if context == "daily" else "notice")
        lines.append(f"::{level}::{_label(context)} {f.state}: {f.message}; fix: {fix_for(f, site, release, context)}")
    if state == "current":
        what = "all the site's stacks match" if context == "daily" else "both stacks match"
        lines.append(f"::notice::{_label(context)} current: {what} this platform commit")
    return lines


def _label(context: str) -> str:
    return "site stacks" if context == "daily" else "analytics stacks"


def report(findings: list[Finding], state: str, site: Site, release: str, checked: list[Stack]) -> str:
    """The Markdown body of the `Site stacks check` issue: deterministic (no
    time), no ARN, no account id."""
    names = ", ".join(f"`{s.name(site.prefix)}`" for s in checked)
    out = [
        f"The daily check read {names} at platform release `{release}` and found them **{state}**.",
        "",
    ]
    if findings:
        out += ["| Stack | State | Finding |", "|---|---|---|"]
        for f in sorted(findings, key=lambda f: (ALL_STACKS.index(f.stack), SEVERITY.index(f.state))):
            msg = f.message.replace("|", "\\|")
            out.append(f"| `{f.stack.name(site.prefix)}` | {f.state} | {msg} |")
        out += ["", "### Fix", ""]
        seen: set[str] = set()
        for f in findings:
            if f.stack.key in seen:
                continue
            seen.add(f.stack.key)
            out += [f"- `{f.stack.name(site.prefix)}`: {fix_for(f, site, release, 'daily')}"]
    else:
        out += ["Every stack matches this platform commit."]
    out += [
        "",
        "Role and boundary ARNs are placeholders on purpose (this repository is public): "
        "take them from aws-estate's `site-deploy-bootstrap` stack outputs.",
    ]
    return "\n".join(out) + "\n"


def _config_flags(config_text: str) -> tuple[bool, bool]:
    """(analytics on, RUM on) from the site's _config.yml."""
    cfg = yaml.safe_load(config_text) or {}
    if not isinstance(cfg, dict):
        cfg = {}
    analytics = cfg.get("analytics") if isinstance(cfg.get("analytics"), dict) else {}
    rum = analytics.get("cloudwatch_rum") if isinstance(analytics.get("cloudwatch_rum"), dict) else {}
    monitor = str(rum.get("app_monitor_id") or "").strip()
    cms = cfg.get("cms") if isinstance(cfg.get("cms"), dict) else {}
    return isinstance(cms.get("analytics"), dict), bool(monitor)


def _read(aws: Aws, stack: Stack, site: Site, context: str) -> tuple[dict | None, Finding | None]:
    """The stack's description, or (None, an `unreadable` finding) when the
    daily check role is refused. Any other AWS failure raises."""
    name = stack.name(site.prefix)
    try:
        return aws.describe_stack(name), None
    except AwsError as err:
        if context == "daily" and err.code == "AccessDenied":
            return None, Finding(stack, "unreadable", f"the check role cannot read {name} (AccessDenied)")
        raise


def run(root: Path, config_text: str, owner: str, repo: str, aws: Aws, context: str = "stacks") -> tuple[str, Site, list[Finding]]:
    state, site, findings, _ = run_all(root, config_text, owner, repo, aws, context)
    return state, site, findings


def run_all(
    root: Path, config_text: str, owner: str, repo: str, aws: Aws, context: str = "stacks"
) -> tuple[str, Site, list[Finding], list[Stack]]:
    _enabled, host, admin_host = read_site_settings(config_text)
    if not host:
        raise ValueError("the site's _config.yml has no usable url")
    site = Site(owner=owner, repo=repo, host=host, admin_host=admin_host)
    analytics_on, rum_on = _config_flags(config_text)
    findings: list[Finding] = []
    checked: list[Stack] = []
    for stack in ALL_STACKS if context == "daily" else STACKS:
        desc, unreadable = _read(aws, stack, site, context)
        if unreadable:
            findings.append(unreadable)
            checked.append(stack)
            continue
        if desc is None and context == "daily":
            # RUM and the analytics pair are opt-in: absent and not turned on
            # is the site's choice, not a finding.
            wanted = rum_on if stack is RUM else (analytics_on if stack in STACKS else True)
            if not wanted:
                continue
        checked.append(stack)
        findings += evaluate_stack(stack, desc, stack_digest(root, stack), site, context)
    return overall(findings), site, findings, checked


def main(argv: list[str], aws: Aws | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics_stacks.check")
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--repository", required=True, help="<owner>/<repo>")
    parser.add_argument("--release", required=True)
    parser.add_argument("--context", required=True, choices=list(CONTEXTS))
    parser.add_argument("--github-output", type=Path)
    parser.add_argument("--report", type=Path, help="write the issue body (Markdown) here")
    args = parser.parse_args(argv)
    owner, _, repo = args.repository.partition("/")
    if not owner or not repo or "/" in repo:
        print("::error::analytics stacks: --repository must be <owner>/<repo>")
        return 1
    try:
        state, site, findings, checked = run_all(
            args.root, args.config.read_text(encoding="utf-8"), owner, repo, aws or Aws(), args.context
        )
    except AwsError as err:
        print(f"::error::{_label(args.context)}: could not read the stacks ({err.code}); the check role may be missing or wrong")
        return 1
    except (OSError, ValueError, yaml.YAMLError) as err:
        print(f"::error::{_label(args.context)}: could not run the check ({type(err).__name__}: {err})")
        return 1
    for line in annotate(findings, state, site, args.release, args.context):
        print(line)
    try:
        if args.report:
            args.report.write_text(report(findings, state, site, args.release, checked), encoding="utf-8")
        if args.github_output:
            with args.github_output.open("a", encoding="utf-8") as fh:
                fh.write(f"state={state}\nprefix={site.prefix}\n")
    except OSError as err:
        print(f"::error::{_label(args.context)}: could not write the result ({type(err).__name__})")
        return 1
    print(f"state={state}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
