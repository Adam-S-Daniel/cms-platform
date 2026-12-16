"""Is a site's pair of analytics stacks what the platform commit expects?

    PYTHONPATH=.cms-platform/scripts python3 -P -m analytics_stacks.check \\
        --root .cms-platform --config site/_config.yml \\
        --repository <owner>/<repo> --release <tag> --context rollup|stacks \\
        --github-output "$GITHUB_OUTPUT"

Runs under a describe-only role (aws-estate's gha-analytics-check-<prefix>)
and reports one state, most severe first:

  blocked  needs a hand deploy: a stack is missing, its status is not a
           settled *_COMPLETE (in progress, REVIEW_IN_PROGRESS,
           UPDATE_ROLLBACK_FAILED, ROLLBACK_COMPLETE), it was not deployed
           through cfn-site-stacks, or its PermissionsBoundaryArn is not
           boundary-site-stacks.
  drift    a deployed GitHubOrg / GitHubRepo / GitHubRepository /
           ResourcePrefix does not name this repository or the prefix its
           _config.yml `url` gives. A change set keeps every such parameter,
           so only a hand deploy fixes it.
  stale    a stack's TemplateDigest is empty or differs from the digest of
           the platform commit at --root.
  current  both stamps match.

(`unknown`, a role secret that is not set, is decided by the workflow before
this runs.) Writes `state=<state>` and `prefix=<prefix>` to --github-output
and prints a GitHub annotation per finding: an error where --context makes
the state red, a notice otherwise. Exit 0 once a state is known; 1 when it
could not be decided (an AWS call failed, the config is unreadable).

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
    API,
    BOUNDARY_NAME,
    DIGEST_PARAMETER,
    INFRASTRUCTURE,
    SERVICE_ROLE_NAME,
    STACKS,
    Stack,
)
from analytics_stacks.aws import Aws, AwsError
from analytics_stacks.digest import stack_digest

SEVERITY = ("current", "stale", "drift", "blocked")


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
    return {"GitHubRepository": f"{site.owner}/{site.repo}", "ResourcePrefix": site.prefix}


def evaluate_stack(stack: Stack, desc: dict | None, digest: str, site: Site) -> list[Finding]:
    name = stack.name(site.prefix)
    if desc is None:
        return [Finding(stack, "blocked", f"{name} does not exist")]
    found: list[Finding] = []
    status = str(desc.get("StackStatus") or "")
    if not _settled(status):
        found.append(Finding(stack, "blocked", f"{name} is in status {status or 'unknown'}"))
    role = str(desc.get("RoleARN") or "")
    if not role.endswith(f":role/{SERVICE_ROLE_NAME}"):
        found.append(Finding(stack, "blocked", f"{name} was not deployed through the {SERVICE_ROLE_NAME} service role"))
    params = parameters(desc)
    if not params.get("PermissionsBoundaryArn", "").endswith(f":policy/{BOUNDARY_NAME}"):
        found.append(Finding(stack, "blocked", f"{name}'s PermissionsBoundaryArn is not {BOUNDARY_NAME}"))
    for key, want in expected_identity(stack, site).items():
        if params.get(key) != want:
            # The deployed value is public data (an owner, repo or prefix),
            # but it is not echoed: the parameter name is enough to act on.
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


def hand_deploy(stack: Stack, site: Site, release: str) -> str:
    env = f"AWS_PROFILE=site-operator GITHUB_ORG={site.owner} GITHUB_REPO={site.repo} APEX_DOMAIN={site.host}"
    if stack is API and site.admin_host:
        env += f" ADMIN_DOMAIN={site.admin_host}"
    script = "infrastructure/analytics/deploy.sh" if stack is INFRASTRUCTURE else "analytics-api/deploy.sh"
    return (
        f"from a cms-platform checkout at {release}: {env} "
        f"PERMISSIONS_BOUNDARY_ARN=<{BOUNDARY_NAME} ARN> bash {script} --role-arn <{SERVICE_ROLE_NAME} ARN>"
    )


def fix_for(finding: Finding, site: Site, release: str, context: str) -> str:
    if finding.state == "stale":
        if context == "rollup":
            return (
                "approve the `Analytics stacks` run waiting at this repository's `aws` environment, "
                "or dispatch `Analytics stacks` (Actions > Analytics stacks > Run workflow)"
            )
        return "deploying it now"
    if finding.state == "blocked" and finding.message.endswith("_IN_PROGRESS") and "REVIEW_IN_PROGRESS" not in finding.message:
        return "an operation is in progress on it; re-run when it settles (do not deploy over it)"
    return "deploy by hand (docs/SITE-ANALYTICS.md, Keeping the stacks current): " + hand_deploy(finding.stack, site, release)


def annotate(findings: list[Finding], state: str, site: Site, release: str, context: str) -> list[str]:
    red = {"rollup": {"stale", "drift", "blocked"}, "stacks": {"drift", "blocked"}}[context]
    lines = []
    for f in findings:
        level = "error" if f.state in red else "notice"
        lines.append(f"::{level}::analytics stacks {f.state}: {f.message}; fix: {fix_for(f, site, release, context)}")
    if state == "current":
        lines.append("::notice::analytics stacks current: both stacks match this platform commit")
    return lines


def run(root: Path, config_text: str, owner: str, repo: str, aws: Aws) -> tuple[str, Site, list[Finding]]:
    _enabled, host, admin_host = read_site_settings(config_text)
    if not host:
        raise ValueError("the site's _config.yml has no usable url")
    site = Site(owner=owner, repo=repo, host=host, admin_host=admin_host)
    findings: list[Finding] = []
    for stack in STACKS:
        desc = aws.describe_stack(stack.name(site.prefix))
        findings += evaluate_stack(stack, desc, stack_digest(root, stack), site)
    return overall(findings), site, findings


def main(argv: list[str], aws: Aws | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics_stacks.check")
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--repository", required=True, help="<owner>/<repo>")
    parser.add_argument("--release", required=True)
    parser.add_argument("--context", required=True, choices=["rollup", "stacks"])
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args(argv)
    owner, _, repo = args.repository.partition("/")
    if not owner or not repo or "/" in repo:
        print("::error::analytics stacks: --repository must be <owner>/<repo>")
        return 1
    try:
        state, site, findings = run(args.root, args.config.read_text(encoding="utf-8"), owner, repo, aws or Aws())
    except AwsError as err:
        print(f"::error::analytics stacks: could not read the stacks ({err.code}); the check role may be missing or wrong")
        return 1
    except (OSError, ValueError, yaml.YAMLError) as err:
        print(f"::error::analytics stacks: could not run the check ({type(err).__name__}: {err})")
        return 1
    for line in annotate(findings, state, site, args.release, args.context):
        print(line)
    if args.github_output:
        with args.github_output.open("a", encoding="utf-8") as fh:
            fh.write(f"state={state}\nprefix={site.prefix}\n")
    print(f"state={state}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
