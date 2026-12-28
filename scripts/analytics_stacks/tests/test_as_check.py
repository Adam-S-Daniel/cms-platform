"""The analytics stack check's states (analytics_stacks.check)."""

from __future__ import annotations

from pathlib import Path

import pytest

from analytics_stacks import API, INFRASTRUCTURE
from analytics_stacks.aws import Aws
from analytics_stacks.check import main, run
from analytics_stacks.digest import stack_digest

from fakeaws import ACCOUNT, BOUNDARY, FakeAws, err, ok, stack

ROOT = Path(__file__).resolve().parents[3]
CONFIG = "url: https://www.example.com\ncms:\n  admin_origin: https://admin.example.com\n  analytics: {}\n"
INFRA_DIGEST = stack_digest(ROOT, INFRASTRUCTURE)
API_DIGEST = stack_digest(ROOT, API)


def infra_params(**over: str) -> dict[str, str]:
    p = {
        "GitHubOrg": "Owner", "GitHubRepo": "example.com", "ResourcePrefix": "example-com",
        "ProductionDistributionId": "E123", "PermissionsBoundaryArn": BOUNDARY,
        "TemplateDigest": INFRA_DIGEST, "PlatformRelease": "v1.0.0",
    }
    p.update(over)
    return p


def api_params(**over: str) -> dict[str, str]:
    p = {
        "ResourcePrefix": "example-com", "GitHubRepository": "Owner/example.com",
        "AllowedOrigins": "https://admin.example.com", "ApiDomainName": "analytics-api.example.com",
        "HostedZoneId": "Z1", "PermissionsBoundaryArn": BOUNDARY,
        "TemplateDigest": API_DIGEST, "PlatformRelease": "v1.0.0",
    }
    p.update(over)
    return p


def fake(infra: dict | None = None, api: dict | None = None, *, infra_desc=None, api_desc=None) -> FakeAws:
    f = FakeAws()
    for name, desc in (
        ("example-com-analytics", infra_desc if infra_desc is not None else stack("example-com-analytics", infra or infra_params())),
        ("example-com-analytics-api", api_desc if api_desc is not None else stack("example-com-analytics-api", api or api_params())),
    ):
        answer = desc if not isinstance(desc, dict) else ok({"Stacks": [desc]})
        f.on("cloudformation", "describe-stacks", "--stack-name", name, answer=answer)
    return f


def state_of(f: FakeAws) -> str:
    state, _, _ = run(ROOT, CONFIG, "Owner", "example.com", Aws(f))
    return state


def test_current_when_both_stamps_match() -> None:
    assert state_of(fake()) == "current"


@pytest.mark.parametrize("which", ["infra", "api"])
def test_stale_when_a_stamp_is_empty_or_differs(which: str) -> None:
    for value in ("", "0" * 64):
        f = fake(infra_params(TemplateDigest=value)) if which == "infra" else fake(api=api_params(TemplateDigest=value))
        assert state_of(f) == "stale"


def test_stale_when_the_stamp_parameter_is_missing() -> None:
    p = infra_params()
    del p["TemplateDigest"]
    assert state_of(fake(p)) == "stale"


@pytest.mark.parametrize(
    "status", ["UPDATE_IN_PROGRESS", "REVIEW_IN_PROGRESS", "UPDATE_ROLLBACK_FAILED", "ROLLBACK_COMPLETE", "UPDATE_ROLLBACK_IN_PROGRESS"]
)
def test_blocked_on_an_unsettled_status(status: str) -> None:
    f = fake(infra_desc=stack("example-com-analytics", infra_params(), status=status))
    assert state_of(f) == "blocked"


def test_settled_rollback_complete_is_not_blocked() -> None:
    f = fake(infra_desc=stack("example-com-analytics", infra_params(), status="UPDATE_ROLLBACK_COMPLETE"))
    assert state_of(f) == "current"


def test_blocked_when_not_deployed_through_the_service_role() -> None:
    assert state_of(fake(infra_desc=stack("example-com-analytics", infra_params(), role=None))) == "blocked"
    other = f"arn:aws:iam::{ACCOUNT}:role/someone-else"
    assert state_of(fake(api_desc=stack("example-com-analytics-api", api_params(), role=other))) == "blocked"


def test_blocked_on_another_boundary() -> None:
    assert state_of(fake(infra_params(PermissionsBoundaryArn=""))) == "blocked"
    assert state_of(fake(api=api_params(PermissionsBoundaryArn=f"arn:aws:iam::{ACCOUNT}:policy/other"))) == "blocked"


def test_blocked_when_a_stack_is_missing() -> None:
    f = fake(api_desc=err("ValidationError", "Stack with id example-com-analytics-api does not exist"))
    assert state_of(f) == "blocked"


@pytest.mark.parametrize(
    ("infra", "api"),
    [
        ({"GitHubOrg": "Adam-S-Daniel"}, {}),  # the wrong-owner hand redeploy
        ({"GitHubRepo": "other"}, {}),
        ({"ResourcePrefix": "other-com"}, {}),
        ({}, {"GitHubRepository": "Adam-S-Daniel/example.com"}),
        ({}, {"ResourcePrefix": "x"}),
    ],
)
def test_drift_on_identity_parameters(infra: dict, api: dict) -> None:
    assert state_of(fake(infra_params(**infra), api_params(**api))) == "drift"


def test_blocked_outranks_drift_outranks_stale() -> None:
    f = fake(infra_params(GitHubOrg="x", TemplateDigest=""), api_desc=stack("example-com-analytics-api", api_params(), role=None))
    assert state_of(f) == "blocked"
    assert state_of(fake(infra_params(GitHubOrg="x", TemplateDigest=""))) == "drift"


def test_access_denied_is_an_error_not_a_state(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    f = fake(infra_desc=err("AccessDenied", "User: arn:aws:sts::123456789012:assumed-role/x is not authorized"))
    rc = main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v1.0.0", "--context", "rollup"], aws=Aws(f))
    out = capsys.readouterr().out
    assert rc == 1
    assert "AccessDenied" in out
    assert ACCOUNT not in out and "arn:" not in out


@pytest.mark.parametrize(
    ("context", "infra", "level"),
    [
        ("rollup", {"TemplateDigest": ""}, "::error::"),
        ("stacks", {"TemplateDigest": ""}, "::notice::"),
        ("stacks", {"GitHubOrg": "x"}, "::error::"),
    ],
)
def test_cli_annotations_and_outputs(tmp_path: Path, capsys, context: str, infra: dict, level: str) -> None:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    gh_out = tmp_path / "out"
    rc = main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1.0.0",
               "--context", context, "--github-output", str(gh_out)], aws=Aws(fake(infra_params(**infra))))
    out = capsys.readouterr().out
    assert rc == 0
    assert out.splitlines()[0].startswith(level)
    assert "prefix=example-com" in gh_out.read_text()
    assert ACCOUNT not in out and "arn:" not in out


def test_blocked_fix_is_the_hand_deploy_command(tmp_path: Path, capsys) -> None:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    f = fake(api_desc=stack("example-com-analytics-api", api_params(), status="UPDATE_ROLLBACK_FAILED"))
    main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1.2.3",
          "--context", "rollup"], aws=Aws(f))
    out = capsys.readouterr().out
    assert "from a cms-platform checkout at v1.2.3" in out
    assert "GITHUB_ORG=Owner GITHUB_REPO=example.com APEX_DOMAIN=example.com ADMIN_DOMAIN=admin.example.com" in out
    assert (
        "PERMISSIONS_BOUNDARY_ARN=<boundary-site-example-com ARN> bash analytics-api/deploy.sh --role-arn <cfn-site-example-com ARN>" in out
    )
    assert ACCOUNT not in out


def test_stale_fix_in_the_rollup_names_the_analytics_stacks_run(tmp_path: Path, capsys) -> None:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1",
          "--context", "rollup"], aws=Aws(fake(infra_params(TemplateDigest=""))))
    assert "`Analytics stacks`" in capsys.readouterr().out


@pytest.mark.parametrize(("status", "hand"), [("UPDATE_IN_PROGRESS", False), ("UPDATE_ROLLBACK_IN_PROGRESS", False),
                                              ("REVIEW_IN_PROGRESS", True), ("UPDATE_ROLLBACK_FAILED", True)])
def test_an_operation_in_progress_says_wait_not_deploy_by_hand(tmp_path: Path, capsys, status: str, hand: bool) -> None:
    cfg = tmp_path / "_config.yml"
    cfg.write_text(CONFIG)
    f = fake(api_desc=stack("example-com-analytics-api", api_params(), status=status))
    main(["--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com", "--release", "v1.2.3",
          "--context", "rollup"], aws=Aws(f))
    out = capsys.readouterr().out
    assert ("deploy by hand" in out) is hand
    assert ("re-run when it settles" in out) is not hand
