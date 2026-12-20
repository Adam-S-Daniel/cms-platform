"""The digest an analytics stack is stamped with.

    PYTHONPATH=<cms-platform>/scripts python3 -P -m analytics_stacks.digest \\
        --root <cms-platform checkout> \\
        infrastructure|api|bootstrap|oauth-proxy|rum

Prints one line: sha256 over the stack's files, each as `<path> <sha256 of its
bytes>`, sorted by path, newline-terminated. Raw bytes, not parsed YAML: no
parser dependency, and the same answer on a workstation and in CI. A
comment-only edit changes the digest; its redeploy is routine.

Every deploy.sh passes the value as the stack's `TemplateDigest`
parameter, and check.py compares a stack's stamp with it.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

from analytics_stacks import ALL_STACKS, Stack


def stack_digest(root: Path, stack: Stack) -> str:
    lines = []
    for rel in sorted(stack.files):
        data = (root / rel).read_bytes()
        lines.append(f"{rel} {hashlib.sha256(data).hexdigest()}\n")
    return hashlib.sha256("".join(lines).encode("utf-8")).hexdigest()


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="analytics_stacks.digest")
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("stack", choices=[s.key for s in ALL_STACKS])
    args = parser.parse_args(argv)
    stack = next(s for s in ALL_STACKS if s.key == args.stack)
    try:
        print(stack_digest(args.root, stack))
    except OSError as err:
        print(f"analytics-stacks: cannot read the {stack.key} stack's files ({type(err).__name__})", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
