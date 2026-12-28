"""A scripted stand-in for the AWS CLI (analytics_stacks.aws.Aws's `run`)."""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence

from analytics_stacks.aws import Result

ACCOUNT = "123456789012"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/cfn-site-example-com"
BOUNDARY = f"arn:aws:iam::{ACCOUNT}:policy/boundary-site-example-com"


def ok(body: object = None) -> Result:
    return Result(0, "" if body is None else json.dumps(body), "")


def err(code: str, message: str = "") -> Result:
    return Result(254, "", f"An error occurred ({code}) when calling the X operation: {message} arn:aws:iam::{ACCOUNT}:role/x")


def stack(name: str, params: dict[str, str], status: str = "UPDATE_COMPLETE", role: str | None = ROLE) -> dict:
    d = {
        "StackName": name,
        "StackId": f"arn:aws:cloudformation:us-east-1:{ACCOUNT}:stack/{name}/abc",
        "StackStatus": status,
        "Parameters": [{"ParameterKey": k, "ParameterValue": v} for k, v in params.items()],
    }
    if role:
        d["RoleARN"] = role
    return d


class FakeAws:
    """Answers each call with the first handler whose key prefixes the args."""

    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.handlers: list[tuple[tuple[str, ...], Callable[[list[str]], Result]]] = []

    def on(self, *prefix: str, answer: Result | Callable[[list[str]], Result]) -> None:
        fn = answer if callable(answer) else (lambda _args, a=answer: a)
        self.handlers.insert(0, (prefix, fn))

    def __call__(self, args: Sequence[str]) -> Result:
        args = list(args)
        self.calls.append(args)
        for prefix, fn in self.handlers:
            if tuple(args[: len(prefix)]) == prefix or _matches(prefix, args):
                return fn(args)
        raise AssertionError(f"unexpected AWS call: {args}")

    def made(self, *words: str) -> list[list[str]]:
        return [c for c in self.calls if all(w in c for w in words)]


def _matches(prefix: tuple[str, ...], args: list[str]) -> bool:
    # ("cloudformation", "describe-stacks", "--stack-name", "x") matches the
    # call whatever the order of the flags after the operation.
    if tuple(args[:2]) != prefix[:2]:
        return False
    rest = prefix[2:]
    return all(rest[i + 1] == args[args.index(rest[i]) + 1] for i in range(0, len(rest), 2) if rest[i] in args) and all(
        rest[i] in args for i in range(0, len(rest), 2)
    )
