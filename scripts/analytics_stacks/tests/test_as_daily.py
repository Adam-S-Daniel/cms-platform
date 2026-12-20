"""The daily five-stack check (analytics_stacks.check --context daily,
cms-platform#1343) and the shared-or-own role/boundary rule of the other two
contexts."""

from __future__ import annotations

from pathlib import Path

import pytest

from analytics_stacks import ALL_STACKS, RUM
from analytics_stacks.aws import Aws
from analytics_stacks.check import main, report, run, run_all
from analytics_stacks.digest import stack_digest

from fakeaws import ACCOUNT, FakeAws, err, ok, stack

ROOT = Path(__file__).resolve().parents[3]
PREFIX = "example-com"
CONFIG = (
    "url: https://www.example.com\n"
    "cms:\n  admin_origin: https://admin.example.com\n  analytics: {}\n"
    "analytics:\n  cloudwatch_rum:\n    app_monitor_id: \"11111111-2222-3333-4444-555555555555\"\n"
)
CONFIG_NO_RUM_NO_ANALYTICS = "url: https://www.example.com\ncms:\n  admin_origin: https://admin.example.com\n"
CONFIG_NO_RUM = "url: https://www.example.com\ncms:\n  analytics: {}\n"

OWN_ROLE = f"arn:aws:iam::{ACCOUNT}:role/cfn-site-{PREFIX}"
SHARED_ROLE = f"arn:aws:iam::{ACCOUNT}:role/cfn-site-stacks"
OWN_BOUNDARY = f"arn:aws:iam::{ACCOUNT}:policy/boundary-site-{PREFIX}"
SHARED_BOUNDARY = f"arn:aws:iam::{ACCOUNT}:policy/boundary-site-stacks"
RUM_BOUNDARY = f"arn:aws:iam::{ACCOUNT}:policy/boundary-rum-guest-{PREFIX}"
DIGESTS = {s.key: stack_digest(ROOT, s) for s in ALL_STACKS}


def params(key: str, **over: str) -> dict[str, str]:
    base = {
        "bootstrap": {
            "GitHubOrg": "Owner", "GitHubRepo": "example.com", "ResourcePrefix": PREFIX,
            "ProductionDomainName": "example.com", "PermissionsBoundaryArn": OWN_BOUNDARY,
        },
        "oauth-proxy": {
            "SiteApex": "example.com", "FunctionName": f"{PREFIX}-oauth-proxy", "PermissionsBoundaryArn": OWN_BOUNDARY,
            "GitHubClientId": "fake",
        },
        "rum": {"AppMonitorName": PREFIX, "Domain": "example.com", "PermissionsBoundaryArn": RUM_BOUNDARY},
        "infrastructure": {
            "GitHubOrg": "Owner", "GitHubRepo": "example.com", "ResourcePrefix": PREFIX,
            "ProductionDistributionId": "E123", "PermissionsBoundaryArn": OWN_BOUNDARY,
        },
        "api": {
            "GitHubRepository": "Owner/example.com", "ResourcePrefix": PREFIX, "PermissionsBoundaryArn": OWN_BOUNDARY,
            "AllowedOrigins": "https://admin.example.com",
        },
    }[key]
    out = {**base, "TemplateDigest": DIGESTS[key], "PlatformRelease": "v1.0.0"}
    out.update(over)
    return out


def world(*, role: dict | None = None, over: dict | None = None, answers: dict | None = None, skip: tuple[str, ...] = ()) -> FakeAws:
    """Every stack current and on its own role and boundary, unless changed.
    `answers` replaces a stack's whole DescribeStacks answer; `skip` leaves a
    stack out (a missing-stack answer)."""
    f = FakeAws()
    for s in ALL_STACKS:
        name = s.name(PREFIX)
        if s.key in skip:
            f.on("cloudformation", "describe-stacks", "--stack-name", name,
                 answer=err("ValidationError", f"Stack with id {name} does not exist"))
            continue
        if answers and s.key in answers:
            f.on("cloudformation", "describe-stacks", "--stack-name", name, answer=answers[s.key])
            continue
        r = (role or {}).get(s.key, OWN_ROLE)
        f.on("cloudformation", "describe-stacks", "--stack-name", name,
             answer=ok({"Stacks": [stack(name, params(s.key, **(over or {}).get(s.key, {})), role=r or None)]}))
    return f


def daily(f: FakeAws, config: str = CONFIG):
    return run_all(ROOT, config, "Owner", "example.com", Aws(f), "daily")


def states(findings) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for x in findings:
        out.setdefault(x.stack.key, []).append(x.state)
    return out


def test_all_five_current_on_their_own_role_and_boundary() -> None:
    state, _, findings, checked = daily(world())
    assert (state, findings) == ("current", [])
    assert [s.key for s in checked] == ["bootstrap", "oauth-proxy", "rum", "infrastructure", "api"]


def test_the_deploy_order_is_bootstrap_oauth_rum_analytics_api() -> None:
    assert [s.key for s in ALL_STACKS] == ["bootstrap", "oauth-proxy", "rum", "infrastructure", "api"]


# ── what each site is expected to have ──────────────────────────────────────
def test_rum_absent_and_not_configured_is_no_finding() -> None:
    state, _, findings, checked = daily(world(skip=("rum",)), CONFIG_NO_RUM)
    assert state == "current" and findings == []
    assert RUM not in checked


def test_rum_absent_but_configured_is_blocked() -> None:
    _, _, findings, _ = daily(world(skip=("rum",)))
    assert [(f.stack.key, f.state) for f in findings] == [("rum", "blocked")]
    assert "does not exist" in findings[0].message


def test_rum_present_but_not_configured_is_checked_anyway() -> None:
    f = world(over={"rum": {"TemplateDigest": ""}})
    state, _, findings, checked = daily(f, CONFIG_NO_RUM)
    assert RUM in checked
    assert states(findings) == {"rum": ["stale"]} and state == "stale"


def test_the_rum_key_is_analytics_cloudwatch_rum_app_monitor_id_not_cms() -> None:
    # adamdaniel.ai's _config.yml sets it at the top level, not under cms.
    cfg = "url: https://www.example.com\ncms:\n  analytics: {}\n  cloudwatch_rum:\n    app_monitor_id: x\n"
    _, _, findings, _ = daily(world(skip=("rum",)), cfg)
    assert findings == []
    cfg = "url: https://www.example.com\ncms:\n  analytics: {}\nanalytics:\n  cloudwatch_rum:\n    app_monitor_id: \"\"\n"
    _, _, findings, _ = daily(world(skip=("rum",)), cfg)
    assert findings == []


def test_analytics_stacks_absent_and_not_turned_on_are_no_finding_but_bootstrap_is_always_expected() -> None:
    f = world(skip=("rum", "infrastructure", "api"))
    state, _, findings, _ = daily(f, CONFIG_NO_RUM_NO_ANALYTICS)
    assert (state, findings) == ("current", [])
    state, _, findings, _ = daily(world(skip=("bootstrap", "oauth-proxy", "rum", "infrastructure", "api")), CONFIG_NO_RUM_NO_ANALYTICS)
    assert state == "blocked" and states(findings) == {"bootstrap": ["blocked"], "oauth-proxy": ["blocked"]}


def test_analytics_stacks_absent_but_turned_on_are_blocked() -> None:
    _, _, findings, _ = daily(world(skip=("infrastructure",)))
    assert states(findings) == {"infrastructure": ["blocked"]}


# ── role and boundary ───────────────────────────────────────────────────────
@pytest.mark.parametrize("key", [s.key for s in ALL_STACKS])
def test_the_shared_role_is_stale_not_yet_on_the_sites_role(key: str) -> None:
    state, _, findings, _ = daily(world(role={key: SHARED_ROLE}))
    assert state == "stale"
    assert [(f.stack.key, f.state) for f in findings] == [(key, "stale")]
    assert "not yet on its site's service role" in findings[0].message


@pytest.mark.parametrize("key", [s.key for s in ALL_STACKS])
def test_the_shared_boundary_is_stale_not_yet_on_the_sites_boundary(key: str) -> None:
    state, _, findings, _ = daily(world(over={key: {"PermissionsBoundaryArn": SHARED_BOUNDARY}}))
    assert state == "stale"
    assert [(f.stack.key, f.state) for f in findings] == [(key, "stale")]
    assert "not yet on its site's boundary" in findings[0].message


@pytest.mark.parametrize("role", ["", f"arn:aws:iam::{ACCOUNT}:role/someone-else", f"arn:aws:iam::{ACCOUNT}:role/cfn-site-other-com"])
def test_no_role_or_another_role_is_blocked(role: str) -> None:
    state, _, findings, _ = daily(world(role={"bootstrap": role}))
    assert state == "blocked" and states(findings) == {"bootstrap": ["blocked"]}


@pytest.mark.parametrize(
    "boundary",
    ["", f"arn:aws:iam::{ACCOUNT}:policy/other", f"arn:aws:iam::{ACCOUNT}:policy/boundary-site-other-com"],
)
def test_no_boundary_or_another_boundary_is_blocked(boundary: str) -> None:
    state, _, findings, _ = daily(world(over={"oauth-proxy": {"PermissionsBoundaryArn": boundary}}))
    assert state == "blocked" and states(findings) == {"oauth-proxy": ["blocked"]}


def test_the_rum_stack_wants_its_own_guest_boundary_not_the_site_boundary() -> None:
    # The guest role is assumable by anyone on the internet: the site boundary
    # (bucket writes, the OAuth secret read) would be far too wide for it.
    state, _, findings, _ = daily(world(over={"rum": {"PermissionsBoundaryArn": OWN_BOUNDARY}}))
    assert state == "blocked" and states(findings) == {"rum": ["blocked"]}
    state, _, findings, _ = daily(world(over={"rum": {"PermissionsBoundaryArn": SHARED_BOUNDARY}}))
    assert state == "stale" and states(findings) == {"rum": ["stale"]}


def test_the_bootstrap_boundary_is_the_site_boundary() -> None:
    state, _, findings, _ = daily(world(over={"bootstrap": {"PermissionsBoundaryArn": RUM_BOUNDARY}}))
    assert state == "blocked" and states(findings) == {"bootstrap": ["blocked"]}


# ── identity ────────────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    ("key", "over"),
    [
        ("bootstrap", {"GitHubOrg": "Other"}),
        ("bootstrap", {"GitHubRepo": "other"}),
        ("bootstrap", {"ResourcePrefix": "other-com"}),
        ("bootstrap", {"ProductionDomainName": "other.com"}),
        ("oauth-proxy", {"SiteApex": "other.com"}),
        ("oauth-proxy", {"SiteApex": ""}),
        ("oauth-proxy", {"FunctionName": "cms-oauth-proxy"}),
        ("rum", {"Domain": "other.com"}),
        ("rum", {"AppMonitorName": "cms-site"}),
        ("infrastructure", {"GitHubOrg": "Other"}),
        ("api", {"GitHubRepository": "Other/example.com"}),
    ],
)
def test_identity_drift_per_stack(key: str, over: dict) -> None:
    state, _, findings, _ = daily(world(over={key: over}))
    assert state == "drift" and states(findings) == {key: ["drift"]}
    # The parameter name is in the message; the deployed value is not.
    assert next(iter(over)) in findings[0].message


# ── the stamp ───────────────────────────────────────────────────────────────
@pytest.mark.parametrize("key", [s.key for s in ALL_STACKS])
@pytest.mark.parametrize("stamp", ["", "0" * 64])
def test_a_missing_or_different_stamp_is_stale(key: str, stamp: str) -> None:
    state, _, findings, _ = daily(world(over={key: {"TemplateDigest": stamp}}))
    assert state == "stale" and states(findings) == {key: ["stale"]}


def test_a_missing_stamp_parameter_is_stale() -> None:
    p = params("rum")
    del p["TemplateDigest"]
    f = world(answers={"rum": ok({"Stacks": [stack("example-com-rum", p, role=OWN_ROLE)]})})
    assert states(daily(f)[2]) == {"rum": ["stale"]}


def test_an_unsettled_status_is_blocked() -> None:
    f = world(answers={"bootstrap": ok({"Stacks": [stack("example-com-bootstrap", params("bootstrap"), status="UPDATE_ROLLBACK_FAILED", role=OWN_ROLE)]})})
    assert states(daily(f)[2]) == {"bootstrap": ["blocked"]}


def test_severity_blocked_over_unreadable_over_drift_over_stale() -> None:
    f = world(role={"api": SHARED_ROLE}, over={"rum": {"Domain": "x.com"}})
    assert daily(f)[0] == "drift"
    f = world(role={"api": SHARED_ROLE, "bootstrap": ""})
    assert daily(f)[0] == "blocked"


# ── the check role cannot read the new stacks yet ───────────────────────────
DENIED = err("AccessDenied", "User: arn:aws:sts::123456789012:assumed-role/gha-analytics-check-x is not authorized")


def test_access_denied_on_the_three_new_stacks_is_a_finding_not_an_error(tmp_path: Path, capsys) -> None:
    f = world(answers={"bootstrap": DENIED, "oauth-proxy": DENIED, "rum": DENIED})
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    out_file, report_file = tmp_path / "out", tmp_path / "report.md"
    rc = main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1.2.3",
               "--context", "daily", "--github-output", str(out_file), "--report", str(report_file)], aws=Aws(f))
    out = capsys.readouterr().out
    assert rc == 0
    assert "state=unreadable" in out_file.read_text()
    assert "site-deploy-bootstrap" in out and "five-stack check role" in out
    body = report_file.read_text()
    assert "unreadable" in body and "site-deploy-bootstrap" in body
    for text in (out, body):
        assert ACCOUNT not in text and "arn:" not in text


def test_access_denied_alongside_a_blocked_stack_reads_blocked() -> None:
    f = world(answers={"rum": DENIED}, role={"bootstrap": ""})
    state, _, findings, _ = daily(f)
    assert state == "blocked" and states(findings) == {"rum": ["unreadable"], "bootstrap": ["blocked"]}


def test_another_aws_error_in_the_daily_check_is_still_an_error(tmp_path: Path, capsys) -> None:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    f = world(answers={"oauth-proxy": err("Throttling", "Rate exceeded")})
    rc = main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1",
               "--context", "daily"], aws=Aws(f))
    out = capsys.readouterr().out
    assert rc == 1 and "Throttling" in out and "arn:" not in out


# ── the fix commands ────────────────────────────────────────────────────────
def fixes(f: FakeAws, tmp_path: Path, capsys, config: str = CONFIG) -> tuple[str, str]:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(config)
    rep = tmp_path / "report.md"
    rc = main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1.2.3",
               "--context", "daily", "--report", str(rep)], aws=Aws(f))
    assert rc == 0
    return capsys.readouterr().out, rep.read_text()


ENV = "AWS_PROFILE=site-operator CFN_SERVICE_ROLE_ARN=<cfn-site-example-com ARN> PERMISSIONS_BOUNDARY_ARN=<{b} ARN>"


def test_every_stack_gets_a_hand_deploy_command_with_role_and_boundary_placeholders(tmp_path: Path, capsys) -> None:
    f = world(over={k: {"TemplateDigest": ""} for k in DIGESTS})
    out, body = fixes(f, tmp_path, capsys)
    site = ENV.format(b="boundary-site-example-com")
    guest = ENV.format(b="boundary-rum-guest-example-com")
    assert f"{site} bash infrastructure/bootstrap/deploy.sh" in body
    assert f"{site} bash oauth-proxy/deploy.sh" in body
    assert f"from a cms-platform checkout at v1.2.3: APEX_DOMAIN=example.com {guest} bash infrastructure/rum/deploy.sh" in body
    assert (
        f"from a cms-platform checkout at v1.2.3: GITHUB_ORG=Owner GITHUB_REPO=example.com APEX_DOMAIN=example.com {site} "
        "bash infrastructure/analytics/deploy.sh" in body
    )
    assert "ADMIN_DOMAIN=admin.example.com" in body and "bash analytics-api/deploy.sh" in body
    for text in (out, body):
        assert ACCOUNT not in text and "arn:" not in text
    # One fix line per stack, however many findings it has.
    assert body.count("- `example-com-") == 5


def test_the_daily_context_is_never_red(tmp_path: Path, capsys) -> None:
    f = world(over={"bootstrap": {"GitHubOrg": "x"}}, role={"api": ""})
    out, _ = fixes(f, tmp_path, capsys)
    assert "::error::" not in out and "::warning::" in out


def test_a_current_report_says_so(tmp_path: Path, capsys) -> None:
    out, body = fixes(world(), tmp_path, capsys)
    assert "Every stack matches this platform commit." in body and "### Fix" not in body
    assert "::notice::site stacks current" in out


def test_the_report_is_deterministic_and_markdown_safe() -> None:
    f1, f2 = world(over={"bootstrap": {"TemplateDigest": ""}}), world(over={"bootstrap": {"TemplateDigest": ""}})
    a = run_all(ROOT, CONFIG, "Owner", "example.com", Aws(f1), "daily")
    b = run_all(ROOT, CONFIG, "Owner", "example.com", Aws(f2), "daily")
    ra = report(a[2], a[0], a[1], "v1", a[3])
    assert ra == report(b[2], b[0], b[1], "v1", b[3])
    assert "| Stack | State | Finding |" in ra


# ── the two analytics contexts accept the shared OR the site's own ──────────
@pytest.mark.parametrize("context", ["rollup", "stacks"])
@pytest.mark.parametrize("role", [SHARED_ROLE, OWN_ROLE])
@pytest.mark.parametrize("boundary", [SHARED_BOUNDARY, OWN_BOUNDARY])
def test_rollup_and_stacks_accept_either_role_and_boundary(context: str, role: str, boundary: str) -> None:
    f = FakeAws()
    for key in ("infrastructure", "api"):
        s = next(x for x in ALL_STACKS if x.key == key)
        f.on("cloudformation", "describe-stacks", "--stack-name", s.name(PREFIX),
             answer=ok({"Stacks": [stack(s.name(PREFIX), params(key, PermissionsBoundaryArn=boundary), role=role)]}))
    state, _, findings = run(ROOT, CONFIG, "Owner", "example.com", Aws(f), context)
    assert (state, findings) == ("current", [])
    # They read only the two analytics stacks.
    assert all("bootstrap" not in " ".join(c) and "oauth" not in " ".join(c) for c in f.calls)


@pytest.mark.parametrize("context", ["rollup", "stacks"])
def test_rollup_and_stacks_still_block_on_another_role_or_boundary(context: str) -> None:
    f = FakeAws()
    other = f"arn:aws:iam::{ACCOUNT}:role/someone-else"
    for key in ("infrastructure", "api"):
        s = next(x for x in ALL_STACKS if x.key == key)
        f.on("cloudformation", "describe-stacks", "--stack-name", s.name(PREFIX),
             answer=ok({"Stacks": [stack(s.name(PREFIX), params(key), role=other if key == "api" else OWN_ROLE)]}))
    assert run(ROOT, CONFIG, "Owner", "example.com", Aws(f), context)[0] == "blocked"


def test_a_missing_boundary_fix_says_the_first_deploy_runs_as_admin() -> None:
    from analytics_stacks.check import fix_for

    _, site, findings, _ = daily(world(over={"oauth-proxy": {"PermissionsBoundaryArn": ""}}))
    (f,) = [x for x in findings if x.state == "blocked"]
    fix = fix_for(f, site, "v9.9.9", "daily")
    assert "AWS_PROFILE=admin and CFN_SERVICE_ROLE_ARN unset" in fix
    assert "arn:aws" not in fix
