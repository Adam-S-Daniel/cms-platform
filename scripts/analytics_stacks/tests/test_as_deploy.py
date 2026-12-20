"""Change-set deploys (analytics_stacks.deploy) against a scripted AWS CLI."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from analytics_stacks.aws import Aws
from analytics_stacks.deploy import change_set_parameters, main, sanitize, superseded, template_parameters

from fakeaws import ACCOUNT, FakeAws, err, ok, stack
from test_as_check import CONFIG, ROOT, api_params, infra_params
from test_as_changeset import FN, ROLE, change, detail

INFRA = "example-com-analytics"
API_STACK = "example-com-analytics-api"


@pytest.fixture
def cfg(tmp_path: Path) -> Path:
    p = tmp_path / "_config.yml"
    p.write_text(CONFIG)
    return p


def world(*, infra_changes=None, api_changes=None, infra_params_=None, api_params_=None, roles=None) -> FakeAws:
    """A stale site: both stacks exist; each change set holds the given changes
    (None: an empty change set)."""
    f = FakeAws()
    f.on("sts", "get-caller-identity", answer=ok({"Account": ACCOUNT, "Arn": f"arn:aws:sts::{ACCOUNT}:assumed-role/x"}))
    stacks = {INFRA: infra_params_ or infra_params(TemplateDigest=""), API_STACK: api_params_ or api_params(TemplateDigest="")}
    status = {INFRA: "UPDATE_COMPLETE", API_STACK: "UPDATE_COMPLETE"}
    sets: dict[str, dict] = {}
    changes = {INFRA: infra_changes, API_STACK: api_changes}

    def describe_stacks(args):
        name = args[args.index("--stack-name") + 1]
        role = (roles or {}).get(name, f"arn:aws:iam::{ACCOUNT}:role/cfn-site-stacks")
        return ok({"Stacks": [stack(name, stacks[name], status=status[name], role=role)]})

    def package(args):
        Path(args[args.index("--output-template-file") + 1]).write_text(
            (ROOT / "analytics-api/template.yaml").read_text().replace("Handler: lambda.handler", "Handler: lambda.handler\n      CodeUri: s3://b/k")
        )
        return ok()

    def create(args):
        name = args[args.index("--stack-name") + 1]
        cs = args[args.index("--change-set-name") + 1]
        sets[cs] = {"stack": name, "params": json.loads(args[args.index("--parameters") + 1]), "args": args}
        return ok({"Id": "x"})

    def describe_cs(args):
        cs = args[args.index("--change-set-name") + 1]
        if cs not in sets:
            return err("ChangeSetNotFound", "does not exist")
        c = changes[sets[cs]["stack"]]
        if c is None:
            return ok({"Status": "FAILED", "StatusReason": "The submitted information didn't contain changes."})
        return ok({"Status": "CREATE_COMPLETE", "ExecutionStatus": "AVAILABLE", "Changes": c})

    def delete(args):
        sets.pop(args[args.index("--change-set-name") + 1], None)
        return ok()

    def execute(args):
        cs = args[args.index("--change-set-name") + 1]
        if cs not in sets:
            return err("ChangeSetNotFound")
        name = sets.pop(cs)["stack"]
        stacks[name] = {**stacks[name], "TemplateDigest": next(
            p["ParameterValue"] for p in f.created[cs]["params"] if p["ParameterKey"] == "TemplateDigest")}
        for other in [k for k, v in sets.items() if v["stack"] == name]:
            sets.pop(other)
        return ok()

    f.created = sets.copy()  # type: ignore[attr-defined]
    real_create = create

    def create_and_record(args):
        out = real_create(args)
        cs = args[args.index("--change-set-name") + 1]
        f.created[cs] = sets[cs]  # type: ignore[attr-defined]
        return out

    f.on("cloudformation", "describe-stacks", answer=describe_stacks)
    f.on("cloudformation", "package", answer=package)
    f.on("cloudformation", "create-change-set", answer=create_and_record)
    f.on("cloudformation", "describe-change-set", answer=describe_cs)
    f.on("cloudformation", "delete-change-set", answer=delete)
    f.on("cloudformation", "execute-change-set", answer=execute)
    f.sets = sets  # type: ignore[attr-defined]
    f.stacks = stacks  # type: ignore[attr-defined]
    return f


def prepare(f: FakeAws, cfg: Path, tmp_path: Path, *extra: str) -> tuple[int, dict, str]:
    out = tmp_path / "gh-out"
    summary = tmp_path / "summary"
    rc = main(["prepare", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v9.9.9", "--run-id", "42", "--run-attempt", "1", "--github-output", str(out),
               "--summary", str(summary), *extra], aws=Aws(f), sleep=lambda _s: None)
    outputs = dict(line.split("=", 1) for line in out.read_text().splitlines()) if out.exists() else {}
    return rc, outputs, summary.read_text() if summary.exists() else ""


ROUTINE_INFRA = [change("AnalyticsRollupRole", ROLE, detail("Description"))]
ROUTINE_API = [change("AnalyticsApiFunction", FN, detail("Code"), detail("Environment"))]


def test_routine_prepare_then_execute(cfg: Path, tmp_path: Path, capsys) -> None:
    f = world(infra_changes=ROUTINE_INFRA, api_changes=ROUTINE_API)
    rc, out, summary = prepare(f, cfg, tmp_path)
    assert rc == 0 and out["route"] == "routine"
    prepared = json.loads(out["change_sets"])
    assert [p["stack"] for p in prepared] == ["infrastructure", "api"]
    assert [p["change_set"] for p in prepared] == ["example-com-analytics-infrastructure-42-1", "example-com-analytics-api-42-1"]

    # Every parameter keeps its value but the two stamps.
    infra = f.created["example-com-analytics-infrastructure-42-1"]  # type: ignore[attr-defined]
    by_key = {p["ParameterKey"]: p for p in infra["params"]}
    assert by_key["PlatformRelease"]["ParameterValue"] == "v9.9.9"
    assert len(by_key["TemplateDigest"]["ParameterValue"]) == 64
    for key in ("GitHubOrg", "GitHubRepo", "ResourcePrefix", "ProductionDistributionId", "PermissionsBoundaryArn"):
        assert by_key[key] == {"ParameterKey": key, "UsePreviousValue": True}
    args = infra["args"]
    assert args[args.index("--role-arn") + 1] == f"arn:aws:iam::{ACCOUNT}:role/cfn-site-stacks"
    assert "CAPABILITY_AUTO_EXPAND" not in args
    api_args = f.created["example-com-analytics-api-42-1"]["args"]  # type: ignore[attr-defined]
    assert "CAPABILITY_AUTO_EXPAND" in api_args and "CAPABILITY_NAMED_IAM" in api_args
    package = f.made("cloudformation", "package")[0]
    assert package[package.index("--s3-bucket") + 1] == "example-com-cfn-artifacts"
    assert package[package.index("--s3-prefix") + 1] == "analytics-api/42-1"

    stdout = capsys.readouterr().out
    assert stdout.splitlines()[0] == f"::add-mask::{ACCOUNT}"
    assert ACCOUNT not in stdout.replace(f"::add-mask::{ACCOUNT}", "")
    assert "arn:" not in summary and ACCOUNT not in summary
    assert "`AnalyticsRollupRole`" in summary

    rc = main(["execute", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v9.9.9", "--change-sets", out["change_sets"]], aws=Aws(f), sleep=lambda _s: None)
    assert rc == 0
    executed = [c[c.index("--change-set-name") + 1] for c in f.made("execute-change-set")]
    assert executed == ["example-com-analytics-infrastructure-42-1", "example-com-analytics-api-42-1"]
    assert "result=done" in capsys.readouterr().out


def test_empty_change_sets_are_deleted_and_nothing_runs(cfg: Path, tmp_path: Path) -> None:
    f = world()
    rc, out, summary = prepare(f, cfg, tmp_path)
    assert rc == 0 and out["route"] == "none" and json.loads(out["change_sets"]) == []
    assert len(f.made("delete-change-set")) == 2
    assert not f.sets  # type: ignore[attr-defined]


def test_one_non_routine_change_sends_both_to_approval(cfg: Path, tmp_path: Path) -> None:
    f = world(infra_changes=[change("AnalyticsRollupRole", ROLE, detail("AssumeRolePolicyDocument"))], api_changes=ROUTINE_API)
    rc, out, summary = prepare(f, cfg, tmp_path)
    assert rc == 0 and out["route"] == "approval"
    assert len(json.loads(out["change_sets"])) == 2
    assert not f.made("execute-change-set")
    assert "needs approval" in summary


def test_destructive_without_allow_is_refused_and_deleted(cfg: Path, tmp_path: Path) -> None:
    f = world(infra_changes=[change("Old", ROLE, action="Remove", replacement=None)], api_changes=ROUTINE_API)
    rc, out, _ = prepare(f, cfg, tmp_path)
    assert rc == 1 and out["route"] == "refused"
    assert not f.sets  # type: ignore[attr-defined]


def test_destructive_with_allow_goes_to_approval(cfg: Path, tmp_path: Path) -> None:
    f = world(infra_changes=[change("Old", ROLE, action="Remove", replacement=None)])
    rc, out, _ = prepare(f, cfg, tmp_path, "--allow-destructive", "true")
    assert rc == 0 and out["route"] == "approval"


def test_execute_refuses_a_destructive_change_set_without_allow(cfg: Path, tmp_path: Path, capsys) -> None:
    f = world(infra_changes=[change("R", ROLE, detail("Description"), replacement="True")])
    _, out, _ = prepare(f, cfg, tmp_path, "--allow-destructive", "true")
    rc = main(["execute", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v9.9.9", "--change-sets", out["change_sets"]], aws=Aws(f), sleep=lambda _s: None)
    assert rc == 1 and not f.made("execute-change-set")
    assert "allow_destructive" in capsys.readouterr().out


def test_collision_counts_as_success_when_the_check_reads_current(cfg: Path, tmp_path: Path, capsys) -> None:
    f = world(infra_changes=ROUTINE_INFRA, api_changes=ROUTINE_API)
    _, out, _ = prepare(f, cfg, tmp_path)
    # Another run deployed the same commit: our change sets are gone.
    f.sets.clear()  # type: ignore[attr-defined]
    from analytics_stacks import API, INFRASTRUCTURE
    from analytics_stacks.digest import stack_digest
    f.stacks[INFRA]["TemplateDigest"] = stack_digest(ROOT, INFRASTRUCTURE)  # type: ignore[attr-defined]
    f.stacks[API_STACK]["TemplateDigest"] = stack_digest(ROOT, API)  # type: ignore[attr-defined]
    rc = main(["execute", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v9.9.9", "--change-sets", out["change_sets"]], aws=Aws(f), sleep=lambda _s: None)
    assert rc == 0
    assert "result=superseded-current" in capsys.readouterr().out


def test_collision_is_red_when_the_stacks_are_still_stale(cfg: Path, tmp_path: Path) -> None:
    f = world(infra_changes=ROUTINE_INFRA, api_changes=ROUTINE_API)
    _, out, _ = prepare(f, cfg, tmp_path)
    f.sets.clear()  # type: ignore[attr-defined]
    rc = main(["execute", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v9.9.9", "--change-sets", out["change_sets"]], aws=Aws(f), sleep=lambda _s: None)
    assert rc == 1


def test_execute_refuses_change_sets_for_another_site(cfg: Path) -> None:
    other = json.dumps([{"stack": "infrastructure", "name": "other-com-analytics", "change_set": "other-com-analytics-x"}])
    rc = main(["execute", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v1", "--change-sets", other], aws=Aws(FakeAws()), sleep=lambda _s: None)
    assert rc == 1


@pytest.mark.parametrize("entry", [
    {"name": "example-com-analytics", "change_set": "example-com-analytics-x"},  # no stack key
    {"stack": "rum", "name": "example-com-analytics", "change_set": "example-com-analytics-x"},
    {"stack": "api", "name": "example-com-analytics", "change_set": "example-com-analytics-x"},
    {"stack": ["api"], "name": "example-com-analytics-api", "change_set": "example-com-analytics-x"},
])
def test_execute_refuses_a_missing_unknown_or_mismatched_stack_key(cfg: Path, entry: dict) -> None:
    rc = main(["execute", "--root", str(ROOT), "--config", str(cfg), "--repository", "Owner/example.com",
               "--release", "v1", "--change-sets", json.dumps([entry])], aws=Aws(FakeAws()), sleep=lambda _s: None)
    assert rc == 1


def test_a_failed_change_set_prints_its_reason_without_arns(cfg: Path, tmp_path: Path, capsys) -> None:
    f = world(infra_changes=ROUTINE_INFRA)
    f.on("cloudformation", "describe-change-set", answer=ok({
        "Status": "FAILED", "StatusReason": f"Role arn:aws:iam::{ACCOUNT}:role/cfn-site-stacks is invalid in {ACCOUNT}"}))
    rc, _, _ = prepare(f, cfg, tmp_path)
    out = capsys.readouterr().out
    assert rc == 1
    assert "is invalid" in out
    assert ACCOUNT not in out.replace(f"::add-mask::{ACCOUNT}", "") and "arn:aws" not in out
    assert f.made("delete-change-set")


def test_new_parameter_without_default_stops_the_run() -> None:
    with pytest.raises(Exception, match="NewThing"):
        change_set_parameters({"NewThing": {"Type": "String"}}, {}, "d" * 64, "v1")


def test_new_parameter_with_default_takes_it_and_removed_ones_are_dropped() -> None:
    params = change_set_parameters(
        {"Kept": {}, "New": {"Default": "x"}, "TemplateDigest": {}, "PlatformRelease": {}},
        {"Kept": "a", "Gone": "b"}, "d" * 64, "v1",
    )
    assert params == [
        {"ParameterKey": "Kept", "UsePreviousValue": True},
        {"ParameterKey": "TemplateDigest", "ParameterValue": "d" * 64},
        {"ParameterKey": "PlatformRelease", "ParameterValue": "v1"},
    ]


def test_template_parameters_reads_both_templates() -> None:
    for rel in ("infrastructure/analytics/template.yaml", "analytics-api/template.yaml"):
        params = template_parameters((ROOT / rel).read_text())
        assert {"TemplateDigest", "PlatformRelease", "ResourcePrefix"} <= set(params)


@pytest.mark.parametrize(
    ("lock", "release", "expected"),
    [
        ("platform_repo: Adam-S-Daniel/cms-platform\nplatform_ref: v1.2.3\n", "v1.2.3", False),
        ("# comment\nplatform_ref: v1.2.4\n", "v1.2.3", True),
        ("platform_ref: 'v1.2.3'\n", "v1.2.3", False),
        ("", "v1.2.3", True),
    ],
)
def test_superseded(lock: str, release: str, expected: bool) -> None:
    assert superseded(lock, release) is expected


def test_sanitize_cuts_arns_and_account_ids() -> None:
    text = sanitize(f"Role arn:aws:iam::{ACCOUNT}:role/x not allowed for {ACCOUNT}.")
    assert ACCOUNT not in text and "arn:" not in text


# cms-platform#1343: each change set runs as the stack's CURRENT service role.
OWN_ROLE = f"arn:aws:iam::{ACCOUNT}:role/cfn-site-example-com"


def _role_args(f: FakeAws) -> dict[str, str]:
    return {c[c.index("--stack-name") + 1]: c[c.index("--role-arn") + 1] for c in f.made("cloudformation", "create-change-set")}


def test_each_change_set_runs_as_the_stacks_current_role_shared_or_own(cfg: Path, tmp_path: Path) -> None:
    f = world(infra_changes=ROUTINE_INFRA, api_changes=ROUTINE_API, roles={INFRA: OWN_ROLE})
    rc, out, _ = prepare(f, cfg, tmp_path)
    assert rc == 0 and out["route"] == "routine"
    assert _role_args(f) == {INFRA: OWN_ROLE, API_STACK: f"arn:aws:iam::{ACCOUNT}:role/cfn-site-stacks"}


@pytest.mark.parametrize(
    "role",
    [
        f"arn:aws:iam::{ACCOUNT}:role/someone-else",
        f"arn:aws:iam::{ACCOUNT}:role/cfn-site-other-com",  # another site's role
        f"arn:aws:iam::{ACCOUNT}:role/cfn-site-example-com-extra",
        f"arn:aws:iam::{ACCOUNT}:role/path/cfn-site-example-com",
        "",
    ],
)
def test_a_stack_on_another_role_stops_the_run_and_names_no_arn(cfg: Path, tmp_path: Path, capsys, role: str) -> None:
    f = world(infra_changes=ROUTINE_INFRA, api_changes=ROUTINE_API, roles={API_STACK: role})
    rc, out, _ = prepare(f, cfg, tmp_path)
    # The mask command is the one line that carries the id, on purpose.
    text = "\n".join(l for l in capsys.readouterr().out.splitlines() if not l.startswith("::add-mask::"))
    assert rc == 1 and "route" not in out
    assert "deploy it by hand" in text
    assert "arn:" not in text and ACCOUNT not in text
    # The infrastructure change set made before the refusal is deleted again.
    assert f.sets == {}  # type: ignore[attr-defined]
