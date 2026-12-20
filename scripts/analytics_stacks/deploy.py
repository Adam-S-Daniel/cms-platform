"""Deploy a site's stale analytics stacks through change sets
(.github/workflows/analytics-stacks.yml; cms-platform#1331, section C).

    python3 -P -m analytics_stacks.deploy prepare  ...  # make and classify the change sets
    python3 -P -m analytics_stacks.deploy execute  ...  # run them, infrastructure first
    python3 -P -m analytics_stacks.deploy discard  ...  # delete them
    python3 -P -m analytics_stacks.deploy superseded ... # has a newer bump replaced this run?

PREPARE makes one change set per stack, run by the stack's CURRENT service
role: its RoleARN, when that role is `cfn-site-stacks` (the shared role being
retired) or `cfn-site-<prefix>` (the site's own, cms-platform#1343); any other
role stops the run (a hand deploy). Every parameter of the new template keeps its previous value except
TemplateDigest and PlatformRelease. A parameter the stack does not have yet
takes its default; one with no default stops the run (a hand deploy). The API
is packaged with `aws cloudformation package` under a per-run S3 prefix, so a
rollback never reads an overwritten object. An empty change set is deleted.
It writes `route`:
  none      nothing to change;
  routine   every change set is routine (changeset.py): run them now;
  approval  something is not routine: the `aws` environment's reviewer decides;
  refused   a removal or replacement without `allow_destructive`.

EXECUTE re-reads each change set (so a destructive one is refused without
`--allow-destructive` here too), runs it and waits for the stack. Executing a
change set deletes every other change set on that stack, so a change set
that is gone or obsolete means another run got there first: the check runs
again, and `current` counts as success. A final check must read `current`.

Nothing printed names an ARN, a physical id or the account id. The account
id is masked before anything else is printed; CLI errors become error codes
(aws.py); a change set's StatusReason is printed only with ARNs and 12-digit
numbers cut out.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

import yaml

from analytics_rollup.settings import read as read_site_settings
from analytics_stacks import API, DIGEST_PARAMETER, RELEASE_PARAMETER, SERVICE_ROLE_NAME, STACKS, Stack, site_role
from analytics_stacks.aws import Aws, AwsError
from analytics_stacks.changeset import Verdict, classify, summarize
from analytics_stacks.check import Site, parameters
from analytics_stacks.check import run as run_check
from analytics_stacks.digest import stack_digest

POLL_SECONDS = 10
CHANGE_SET_TIMEOUT = 600
STACK_TIMEOUT = 1500
_EMPTY_REASONS = ("didn't contain changes", "No updates are to be performed")
_RELEASE_RE = re.compile(r"^[A-Za-z0-9._/+-]{1,100}$")
_ROLE_ARN_RE = re.compile(r"^arn:aws[a-z-]*:iam::\d{12}:role/([A-Za-z0-9+=,.@_-]+)$")


class DeployError(RuntimeError):
    pass


class _CfnLoader(yaml.SafeLoader):
    """Reads CloudFormation short-form tags (!Ref, !Sub, ...) as plain data."""


def _tag(loader: yaml.SafeLoader, suffix: str, node: yaml.Node) -> object:
    if isinstance(node, yaml.ScalarNode):
        return {suffix: loader.construct_scalar(node)}
    if isinstance(node, yaml.SequenceNode):
        return {suffix: loader.construct_sequence(node, deep=True)}
    return {suffix: loader.construct_mapping(node, deep=True)}


_CfnLoader.add_multi_constructor("!", _tag)


def template_parameters(text: str) -> dict[str, dict]:
    doc = yaml.load(text, Loader=_CfnLoader)  # noqa: S506  # a SafeLoader subclass
    params = (doc or {}).get("Parameters") or {}
    if not isinstance(params, dict):
        raise DeployError("the template's Parameters section is not a mapping")
    return {str(k): (v if isinstance(v, dict) else {}) for k, v in params.items()}


def change_set_parameters(template_params: dict[str, dict], deployed: dict[str, str], digest: str, release: str) -> list[dict]:
    """The change set's parameters, or DeployError when one has no value."""
    out = []
    for key, spec in template_params.items():
        if key == DIGEST_PARAMETER:
            out.append({"ParameterKey": key, "ParameterValue": digest})
        elif key == RELEASE_PARAMETER:
            out.append({"ParameterKey": key, "ParameterValue": release})
        elif key in deployed:
            out.append({"ParameterKey": key, "UsePreviousValue": True})
        elif "Default" in spec:
            continue  # new to this stack: its default applies
        else:
            raise DeployError(f"the template adds parameter {key} with no default; deploy by hand")
    return out


def service_role_arn(desc: dict, prefix: str, stack_name: str) -> str:
    """The stack's current CloudFormation service role, for `--role-arn`.

    Only the shared `cfn-site-stacks` or the site's own `cfn-site-<prefix>` may
    run a change set here: the deploy role is allowed to pass exactly those.
    Anything else (no role, another role) is a hand deploy. The message names
    no ARN."""
    arn = str(desc.get("RoleARN") or "")
    match = _ROLE_ARN_RE.match(arn)
    if not match or match.group(1) not in (SERVICE_ROLE_NAME, site_role(prefix)):
        raise DeployError(
            f"{stack_name} was not deployed through {SERVICE_ROLE_NAME} or {site_role(prefix)}; deploy it by hand"
        )
    return arn


def sanitize(text: str) -> str:
    text = re.sub(r"arn:aws[a-zA-Z-]*:[^\s\"',)]*", "<arn>", text)
    return re.sub(r"\b\d{12}\b", "<account>", text)


def change_set_name(prefix: str, stack: Stack, run_id: str, attempt: str) -> str:
    return f"{prefix}-analytics-{stack.key}-{run_id}-{attempt}"


class Deployer:
    def __init__(self, aws: Aws, sleep: Callable[[float], None] = time.sleep, out: Callable[[str], None] = print) -> None:
        self.aws = aws
        self.sleep = sleep
        self.out = out

    # ── account and site ────────────────────────────────────────────────
    def account(self) -> str:
        ident = self.aws.call("sts", "get-caller-identity", "--output", "json")
        account = str((ident or {}).get("Account") or "") if isinstance(ident, dict) else ""
        if not re.fullmatch(r"\d{12}", account):
            raise DeployError("could not read the AWS account id")
        self.out(f"::add-mask::{account}")
        return account

    # ── change sets ─────────────────────────────────────────────────────
    def wait_change_set(self, stack_name: str, cs: str) -> tuple[str, str]:
        waited = 0
        while True:
            d = self.aws.call(
                "cloudformation", "describe-change-set", "--stack-name", stack_name, "--change-set-name", cs, "--output", "json"
            )
            status = str(d.get("Status") or "")
            if status in ("CREATE_COMPLETE", "FAILED"):
                return status, str(d.get("StatusReason") or "")
            if waited >= CHANGE_SET_TIMEOUT:
                raise DeployError(f"change set for {stack_name} still {status or 'unknown'} after {CHANGE_SET_TIMEOUT}s")
            self.sleep(POLL_SECONDS)
            waited += POLL_SECONDS

    def describe_changes(self, stack_name: str, cs: str) -> tuple[list[dict], str]:
        changes: list[dict] = []
        token = None
        exec_status = ""
        while True:
            args = ["cloudformation", "describe-change-set", "--stack-name", stack_name, "--change-set-name", cs,
                    "--include-property-values", "--output", "json"]
            if token:
                args += ["--next-token", token]
            d = self.aws.call(*args)
            changes += [c for c in d.get("Changes") or [] if isinstance(c, dict)]
            exec_status = str(d.get("ExecutionStatus") or exec_status)
            token = d.get("NextToken")
            if not token:
                return changes, exec_status

    def delete_change_set(self, stack_name: str, cs: str) -> None:
        try:
            self.aws.call("cloudformation", "delete-change-set", "--stack-name", stack_name, "--change-set-name", cs, parse=False)
        except AwsError as err:
            if err.code != "ChangeSetNotFound":
                raise

    def package_api(self, root: Path, bucket: str, s3_prefix: str, work: Path) -> Path:
        staged = work / "api"
        staged.mkdir(parents=True)
        for rel in API.files:
            shutil.copy2(root / rel, staged / Path(rel).name)
        out = work / "api-packaged.yaml"
        self.aws.call(
            "cloudformation", "package", "--template-file", str(staged / "template.yaml"),
            "--s3-bucket", bucket, "--s3-prefix", s3_prefix, "--output-template-file", str(out), parse=False,
        )
        return out

    def prepare(self, *, root: Path, site: Site, release: str, run_id: str, attempt: str,
                allow_destructive: bool, work: Path) -> tuple[str, list[dict], str]:
        self.account()  # masks the account id before anything is printed
        prepared: list[dict] = []
        summary = []
        routine = True
        destructive = False
        try:
            for stack in STACKS:
                name = stack.name(site.prefix)
                desc = self.aws.describe_stack(name)
                if desc is None:
                    raise DeployError(f"{name} does not exist; deploy it by hand first")
                role_arn = service_role_arn(desc, site.prefix, name)
                if stack is API:
                    template = self.package_api(
                        root, f"{site.prefix}-cfn-artifacts", f"analytics-api/{run_id}-{attempt}", work
                    )
                else:
                    template = root / stack.template
                params = change_set_parameters(
                    template_parameters(template.read_text(encoding="utf-8")),
                    parameters(desc), stack_digest(root, stack), release,
                )
                cs = change_set_name(site.prefix, stack, run_id, attempt)
                caps = ["CAPABILITY_NAMED_IAM"] + (["CAPABILITY_AUTO_EXPAND"] if stack is API else [])
                self.aws.call(
                    "cloudformation", "create-change-set", "--stack-name", name, "--change-set-name", cs,
                    "--change-set-type", "UPDATE", "--template-body", f"file://{template}",
                    "--parameters", json.dumps(params), "--capabilities", *caps,
                    "--role-arn", role_arn, "--output", "json",
                )
                prepared.append({"stack": stack.key, "name": name, "change_set": cs})
                status, reason = self.wait_change_set(name, cs)
                if status == "FAILED":
                    if any(r in reason for r in _EMPTY_REASONS):
                        self.delete_change_set(name, cs)
                        prepared.pop()
                        summary.append(summarize(name, Verdict()))
                        continue
                    raise DeployError(f"the change set for {name} failed: {sanitize(reason)[:300]}")
                changes, _ = self.describe_changes(name, cs)
                verdict = classify(changes, stack.key)
                routine = routine and verdict.routine
                destructive = destructive or verdict.destructive
                summary.append(summarize(name, verdict))
        except (AwsError, DeployError, OSError, yaml.YAMLError):
            self.discard(prepared)
            raise
        if not prepared:
            route = "none"
        elif destructive and not allow_destructive:
            self.discard(prepared)
            route = "refused"
        else:
            route = "routine" if routine else "approval"
        return route, prepared, "\n".join(summary)

    def discard(self, prepared: list[dict]) -> None:
        for p in prepared:
            try:
                self.delete_change_set(p["name"], p["change_set"])
            except AwsError as err:
                self.out(f"::warning::could not delete the change set on {p['name']} ({err.code})")

    # ── execute ─────────────────────────────────────────────────────────
    def wait_stack(self, name: str) -> str:
        waited = 0
        while True:
            desc = self.aws.describe_stack(name)
            status = str((desc or {}).get("StackStatus") or "")
            if not status.endswith("_IN_PROGRESS"):
                return status
            if waited >= STACK_TIMEOUT:
                raise DeployError(f"{name} still {status} after {STACK_TIMEOUT}s")
            self.sleep(POLL_SECONDS)
            waited += POLL_SECONDS

    def execute(self, prepared: list[dict], *, allow_destructive: bool, recheck: Callable[[], str]) -> str:
        """Runs the change sets in order. Returns `done` or `superseded-current`."""
        for p in prepared:
            name, cs = p["name"], p["change_set"]
            try:
                changes, exec_status = self.describe_changes(name, cs)
            except AwsError as err:
                if err.code != "ChangeSetNotFound":
                    raise
                changes, exec_status = [], "GONE"
            if exec_status != "AVAILABLE":
                # Another run executed a change set here, which deleted this
                # one, or the stack moved on.
                if recheck() == "current":
                    self.out(f"::notice::the change set on {name} was replaced by another run; the stacks are current")
                    return "superseded-current"
                raise DeployError(f"the change set on {name} is {exec_status.lower() or 'gone'}; dispatch Analytics stacks again")
            verdict = classify(changes, p["stack"])
            if verdict.destructive and not allow_destructive:
                raise DeployError(f"the change set on {name} removes or replaces a resource; dispatch with allow_destructive")
            try:
                self.aws.call("cloudformation", "execute-change-set", "--stack-name", name, "--change-set-name", cs, parse=False)
            except AwsError as err:
                if err.code in ("ChangeSetNotFound", "InvalidChangeSetStatus") and recheck() == "current":
                    self.out(f"::notice::the change set on {name} was replaced by another run; the stacks are current")
                    return "superseded-current"
                raise
            status = self.wait_stack(name)
            if status != "UPDATE_COMPLETE":
                raise DeployError(f"{name} ended {status or 'unknown'}, not UPDATE_COMPLETE")
            self.out(f"Updated {name}")
        state = recheck()
        if state != "current":
            raise DeployError(f"after the deploy the check reads {state}, not current")
        return "done"


def superseded(lock_text: str, release: str) -> bool:
    """True when the site's platform.lock no longer names this run's release."""
    doc = yaml.safe_load(lock_text) or {}
    ref = doc.get("platform_ref") if isinstance(doc, dict) else None
    return str(ref or "") != release


# ── CLI ─────────────────────────────────────────────────────────────────────


def _site(config: Path, repository: str) -> Site:
    owner, _, repo = repository.partition("/")
    if not owner or not repo or "/" in repo:
        raise DeployError("--repository must be <owner>/<repo>")
    _, host, admin = read_site_settings(config.read_text(encoding="utf-8"))
    if not host:
        raise DeployError("the site's _config.yml has no usable url")
    return Site(owner=owner, repo=repo, host=host, admin_host=admin)


def _write(path: Path | None, text: str) -> None:
    if path:
        with path.open("a", encoding="utf-8") as fh:
            fh.write(text)


def main(argv: list[str], aws: Aws | None = None, sleep: Callable[[float], None] = time.sleep) -> int:
    parser = argparse.ArgumentParser(prog="analytics_stacks.deploy")
    sub = parser.add_subparsers(dest="cmd", required=True)
    for cmd in ("prepare", "execute", "discard"):
        p = sub.add_parser(cmd)
        p.add_argument("--root", required=True, type=Path)
        p.add_argument("--config", required=True, type=Path)
        p.add_argument("--repository", required=True)
        p.add_argument("--release", required=True)
        p.add_argument("--allow-destructive", default="false", choices=["true", "false"])
        p.add_argument("--github-output", type=Path)
        p.add_argument("--summary", type=Path)
        if cmd == "prepare":
            p.add_argument("--run-id", required=True)
            p.add_argument("--run-attempt", required=True)
        else:
            p.add_argument("--change-sets", required=True, help="prepare's change_sets output (JSON)")
    s = sub.add_parser("superseded")
    s.add_argument("--lock", required=True, type=Path)
    s.add_argument("--release", required=True)
    s.add_argument("--github-output", type=Path)
    args = parser.parse_args(argv)

    if args.cmd == "superseded":
        try:
            gone = superseded(args.lock.read_text(encoding="utf-8"), args.release)
        except (OSError, yaml.YAMLError) as err:
            print(f"::error::could not read platform.lock ({type(err).__name__})")
            return 1
        _write(args.github_output, f"superseded={'true' if gone else 'false'}\n")
        print(f"superseded={'true' if gone else 'false'}")
        return 0

    if not _RELEASE_RE.match(args.release):
        print("::error::the release name is not a plain tag")
        return 1
    deployer = Deployer(aws or Aws(), sleep=sleep)
    allow = args.allow_destructive == "true"
    try:
        site = _site(args.config, args.repository)
        if args.cmd == "prepare":
            if not re.fullmatch(r"\d+", args.run_id) or not re.fullmatch(r"\d+", args.run_attempt):
                raise DeployError("--run-id and --run-attempt must be numbers")
            with tempfile.TemporaryDirectory() as work:
                route, prepared, summary = deployer.prepare(
                    root=args.root, site=site, release=args.release, run_id=args.run_id,
                    attempt=args.run_attempt, allow_destructive=allow, work=Path(work),
                )
            _write(args.summary, f"## Analytics stacks: {route}\n\n{summary}\n")
            _write(args.github_output, f"route={route}\nchange_sets={json.dumps(prepared, separators=(',', ':'))}\n")
            print(f"route={route}")
            if route == "refused":
                print("::error::a change set removes or replaces a resource; it was deleted. Review it, then dispatch "
                      "`Analytics stacks` with allow_destructive: true")
                return 1
            return 0
        prepared = json.loads(args.change_sets)
        by_key = {s.key: s for s in STACKS}
        if not isinstance(prepared, list) or not all(
            isinstance(p, dict) and isinstance(p.get("name"), str) and isinstance(p.get("change_set"), str)
            and p["change_set"].startswith(f"{site.prefix}-analytics-")
            # The stack key picks the routine list (changeset.ROUTINE), so it
            # must be a known stack and name the stack it claims to.
            and isinstance(p.get("stack"), str) and p["stack"] in by_key
            and by_key[p["stack"]].name(site.prefix) == p["name"]
            for p in prepared
        ):
            raise DeployError("--change-sets is not prepare's output for this site")
        if args.cmd == "discard":
            deployer.discard(prepared)
            print(f"Deleted {len(prepared)} change set(s)")
            return 0
        deployer.account()

        def recheck() -> str:
            state, _, _ = run_check(args.root, args.config.read_text(encoding="utf-8"), site.owner, site.repo, deployer.aws)
            return state

        result = deployer.execute(prepared, allow_destructive=allow, recheck=recheck)
        _write(args.summary, f"Analytics stacks: {result}\n")
        print(f"result={result}")
        return 0
    except AwsError as err:
        print(f"::error::analytics stacks: an AWS call failed ({err.call}: {err.code})")
        return 1
    except (DeployError, OSError, ValueError, yaml.YAMLError) as err:
        print(f"::error::analytics stacks: {sanitize(str(err))}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
