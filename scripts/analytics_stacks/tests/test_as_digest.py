"""The digest each analytics stack is stamped with (analytics_stacks.digest)."""

from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

import pytest

from analytics_stacks import NOT_DEPLOYED, STACKS
from analytics_stacks.digest import stack_digest

ROOT = Path(__file__).resolve().parents[3]


def _code_files(folder: Path) -> set[str]:
    out = set()
    for f in folder.rglob("*"):
        rel = f.relative_to(folder)
        if not f.is_file() or any(p in {"__pycache__", ".aws-sam", ".pytest_cache"} for p in rel.parts):
            continue
        if f.name.startswith("test_") or f.name == "conftest.py" or f.name in NOT_DEPLOYED:
            continue
        out.add(f.relative_to(ROOT).as_posix())
    return out


@pytest.mark.parametrize("stack", STACKS, ids=lambda s: s.key)
def test_every_deployed_file_in_the_folder_is_in_the_digest(stack) -> None:
    # A new file the stack deploys, left out of the list, would change what
    # runs in AWS without making the stack read as stale.
    assert set(stack.files) == _code_files(ROOT / stack.folder)
    assert stack.template in stack.files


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


def test_the_two_stacks_have_different_digests() -> None:
    assert len({stack_digest(ROOT, s) for s in STACKS}) == 2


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
