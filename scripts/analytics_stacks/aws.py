"""The AWS CLI calls the check and the deploy make, with their errors reduced
to an error code.

The CLI's own error text can carry an ARN (and so the account id), and site
repositories are public, so it is never printed: a failure raises AwsError
with the error code only (`AccessDenied`, `ValidationError`, ...). A test
passes its own `run` in place of the CLI.
"""

from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Callable, Sequence

Runner = Callable[[Sequence[str]], "Result"]

_CODE_RE = re.compile(r"An error occurred \(([A-Za-z0-9_.]+)\)")
_NOT_FOUND_RE = re.compile(r"does not exist")


class Result:
    def __init__(self, returncode: int, stdout: str, stderr: str) -> None:
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


class AwsError(RuntimeError):
    """A failed CLI call. `code` is the AWS error code, never the message."""

    def __init__(self, call: str, code: str, not_found: bool = False) -> None:
        super().__init__(f"{call} failed ({code})")
        self.call = call
        self.code = code
        self.not_found = not_found


def cli(args: Sequence[str]) -> Result:
    proc = subprocess.run(["aws", *args], capture_output=True, text=True, check=False)  # noqa: S603, S607
    return Result(proc.returncode, proc.stdout, proc.stderr)


class Aws:
    def __init__(self, run: Runner = cli) -> None:
        self._run = run

    def call(self, *args: str, parse: bool = True) -> object:
        res = self._run(list(args))
        if res.returncode != 0:
            match = _CODE_RE.search(res.stderr or "")
            code = match.group(1) if match else "CLIError"
            raise AwsError(" ".join(args[:2]), code, bool(_NOT_FOUND_RE.search(res.stderr or "")))
        if not parse:
            return res.stdout
        try:
            return json.loads(res.stdout) if res.stdout.strip() else {}
        except json.JSONDecodeError as err:
            raise AwsError(" ".join(args[:2]), "UnreadableOutput") from err

    def describe_stack(self, name: str) -> dict | None:
        """The stack's DescribeStacks entry, or None when it does not exist."""
        try:
            out = self.call("cloudformation", "describe-stacks", "--stack-name", name, "--output", "json")
        except AwsError as err:
            if err.code == "ValidationError" and err.not_found:
                return None
            raise
        stacks = out.get("Stacks") if isinstance(out, dict) else None
        if not isinstance(stacks, list) or len(stacks) != 1 or not isinstance(stacks[0], dict):
            raise AwsError("cloudformation describe-stacks", "UnexpectedShape")
        return stacks[0]
