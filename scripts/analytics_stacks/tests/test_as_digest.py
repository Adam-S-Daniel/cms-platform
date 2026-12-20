"""The digest each analytics stack is stamped with (analytics_stacks.digest)."""

from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

import pytest

from analytics_stacks import ALL_STACKS, STACKS, Stack
from analytics_stacks.digest import stack_digest

ROOT = Path(__file__).resolve().parents[3]


def _code_files(stack: Stack) -> set[str]:
    folder = ROOT / stack.folder
    out = set()
    for f in folder.rglob("*"):
        rel = f.relative_to(folder)
        if not f.is_file() or any(p in {"__pycache__", ".aws-sam", ".pytest_cache"} for p in rel.parts):
            continue
        if f.name.startswith("test_") or f.name == "conftest.py" or f.name in stack.not_deployed:
            continue
        out.add(f.relative_to(ROOT).as_posix())
    return out


@pytest.mark.parametrize("stack", ALL_STACKS, ids=lambda s: s.key)
def test_every_deployed_file_in_the_folder_is_in_the_digest(stack) -> None:
    # A new file the stack deploys, left out of the list, would change what
    # runs in AWS without making the stack read as stale. Each stack names the
    # files in its folder that never reach AWS (deploy.sh, the delegating
    # wrapper, the minifier, the GitHub App manifest).
    assert set(stack.files) == _code_files(stack)
    assert stack.template in stack.files
    # Every file the stack lists exists, and nothing it leaves out is a stale name.
    assert all((ROOT / f).is_file() for f in stack.files)
    assert all((ROOT / stack.folder / name).is_file() for name in stack.not_deployed), stack.key


def test_the_two_stack_lists_agree() -> None:
    # STACKS (the rollup gate and the GitHub deploy) stays the analytics pair,
    # and the hand-deployed three never join it: no GitHub workflow changes them.
    assert [s.key for s in STACKS] == ["infrastructure", "api"]
    assert [s.key for s in ALL_STACKS] == ["bootstrap", "oauth-proxy", "rum", "infrastructure", "api"]
    assert {s.key for s in ALL_STACKS if s.by_hand} == {"bootstrap", "oauth-proxy", "rum"}
    assert not {s.key for s in STACKS} & {s.key for s in ALL_STACKS if s.by_hand}


def test_digest_is_sha256_over_sorted_path_and_file_digest_lines(tmp_path: Path) -> None:
    stack = next(s for s in STACKS if s.key == "api")
    for rel, body in (("analytics-api/lambda.py", b"print(1)\n"), ("analytics-api/template.yaml", b"a: 1\n")):
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_bytes(body)
    lines = "".join(
        f"{rel} {hashlib.sha256(body).hexdigest()}\n"
        for rel, body in (("analytics-api/lambda.py", b"print(1)\n"), ("analytics-api/template.yaml", b"a: 1\n"))
    )
    assert stack_digest(tmp_path, stack) == hashlib.sha256(lines.encode()).hexdigest()


def test_a_comment_only_edit_changes_the_digest(tmp_path: Path) -> None:
    stack = next(s for s in STACKS if s.key == "infrastructure")
    t = tmp_path / stack.template
    t.parent.mkdir(parents=True)
    t.write_bytes(b"Resources: {}\n")
    before = stack_digest(tmp_path, stack)
    t.write_bytes(b"# a comment\nResources: {}\n")
    assert stack_digest(tmp_path, stack) != before


def test_every_stack_has_its_own_digest() -> None:
    assert len({stack_digest(ROOT, s) for s in ALL_STACKS}) == len(ALL_STACKS)


def test_cli_prints_the_digest() -> None:
    out = subprocess.run(
        [sys.executable, "-P", "-m", "analytics_stacks.digest", "--root", str(ROOT), "api"],
        env={"PYTHONPATH": str(ROOT / "scripts")}, capture_output=True, text=True, check=True,
    )
    assert out.stdout.strip() == stack_digest(ROOT, next(s for s in STACKS if s.key == "api"))


@pytest.mark.parametrize(
    ("script", "stack"),
    [("infrastructure/analytics/deploy.sh", "infrastructure"), ("analytics-api/deploy.sh", "api")],
)
def test_deploy_scripts_stamp_both_parameters(script: str, stack: str) -> None:
    text = (ROOT / script).read_text()
    assert f"-m analytics_stacks.digest --root \"$REPO_ROOT\" {stack}" in text
    assert '"TemplateDigest=${TEMPLATE_DIGEST}"' in text
    assert '"PlatformRelease=${RELEASE}"' in text


@pytest.mark.parametrize(
    ("script", "stack", "release"),
    [
        ("infrastructure/bootstrap/deploy.sh", "bootstrap", "PLATFORM_RELEASE"),
        ("infrastructure/rum/deploy.sh", "rum", "PLATFORM_RELEASE"),
        ("oauth-proxy/deploy.sh", "oauth-proxy", "PROXY_RELEASE"),
    ],
)
def test_hand_deploy_scripts_stamp_the_stack(script: str, stack: str, release: str) -> None:
    text = (ROOT / script).read_text()
    assert f'-m analytics_stacks.digest --root "$REPO_ROOT" {stack})"' in text
    assert "python3 -P -m" in text
    assert '"TemplateDigest=${TEMPLATE_DIGEST}"' in text
    assert f'"PlatformRelease=${{{release}}}"' in text
    # A digest failure stops the deploy: the call is followed by an error exit.
    assert "Could not compute the template digest; nothing was deployed." in text
