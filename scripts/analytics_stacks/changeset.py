"""Classify an analytics stack change set (cms-platform#1331, section C).

A change set is ROUTINE, and applies with no approval, only when every change
is a `Modify` of a logical id already in the stack, with `Replacement: False`,
every detail `Evaluation: Static`, and touches only:

  - AWS::IAM::Role       Policies or Description (permission policies only,
                         never the trust policy or the boundary);
  - AWS::Lambda::Function Code or Environment.

Anything else waits for the owner at the site's `aws` environment: any `Add`
or `Remove`, a `True` or `Conditional` replacement, `Dynamic` evaluation, a
trust policy or boundary, the bucket or its policy, lifecycle rules,
AWS::Logs::*, Route 53, ACM, API Gateway. Grants are why these stacks change,
and the boundary caps any grant.

A change set is DESTRUCTIVE when it removes a resource or may replace one;
that also needs a dispatch with `allow_destructive: true`.

summarize() renders logical ids, actions, replacement flags and property
names only: never physical ids, ARNs or values.
"""

from __future__ import annotations

from dataclasses import dataclass, field

ROUTINE_PROPERTIES: dict[str, frozenset[str]] = {
    "AWS::IAM::Role": frozenset({"Policies", "Description"}),
    "AWS::Lambda::Function": frozenset({"Code", "Environment"}),
}


@dataclass
class Verdict:
    routine: bool = True
    destructive: bool = False
    reasons: list[str] = field(default_factory=list)
    rows: list[tuple[str, str, str, str, str]] = field(default_factory=list)


def _property_name(target: dict) -> str:
    name = target.get("Name")
    if isinstance(name, str) and name:
        return name
    path = target.get("Path")
    if isinstance(path, str):
        parts = [p for p in path.split("/") if p]
        if len(parts) >= 2 and parts[0] == "Properties":
            return parts[1]
    return ""


def classify(changes: list[dict]) -> Verdict:
    """`changes` is DescribeChangeSet's `Changes`, every page joined."""
    v = Verdict()

    def refuse(reason: str) -> None:
        v.routine = False
        if reason not in v.reasons:
            v.reasons.append(reason)

    for change in changes:
        if not isinstance(change, dict) or change.get("Type") != "Resource":
            refuse("a change that is not a resource change")
            continue
        rc = change.get("ResourceChange") or {}
        logical = str(rc.get("LogicalResourceId") or "?")
        rtype = str(rc.get("ResourceType") or "?")
        action = str(rc.get("Action") or "?")
        replacement = str(rc.get("Replacement") or ("False" if action != "Modify" else "?"))
        details = rc.get("Details") or []
        names = sorted({_property_name(d.get("Target") or {}) or "?" for d in details if isinstance(d, dict)})
        v.rows.append((logical, rtype, action, replacement, ", ".join(names) or "-"))

        if action == "Remove" or (action == "Modify" and replacement in {"True", "Conditional"}):
            v.destructive = True
        if action != "Modify":
            refuse(f"{logical}: {action}")
            continue
        if replacement != "False":
            refuse(f"{logical}: replacement {replacement}")
        allowed = ROUTINE_PROPERTIES.get(rtype)
        if allowed is None:
            refuse(f"{logical}: a {rtype} change")
            continue
        scope = rc.get("Scope") or []
        if not scope or any(s != "Properties" for s in scope):
            refuse(f"{logical}: a change outside its properties ({', '.join(map(str, scope)) or 'none listed'})")
        if not details:
            refuse(f"{logical}: a change with no details")
        for d in details:
            if not isinstance(d, dict):
                refuse(f"{logical}: an unreadable change detail")
                continue
            target = d.get("Target") or {}
            name = _property_name(target)
            if d.get("Evaluation") != "Static":
                refuse(f"{logical}: {name or 'a property'} evaluated {d.get('Evaluation') or 'unknown'}")
            if target.get("Attribute") != "Properties":
                refuse(f"{logical}: a change to its {target.get('Attribute') or 'unknown attribute'}")
            if name not in allowed:
                refuse(f"{logical}: {name or 'an unnamed property'}")
            if target.get("RequiresRecreation") not in (None, "Never"):
                refuse(f"{logical}: {name or 'a property'} may require recreation")
    return v


def summarize(stack_name: str, v: Verdict) -> str:
    """Markdown for the job summary. Logical ids and property names only."""
    if not v.rows:
        return f"### `{stack_name}`\n\nNo changes.\n"
    kind = "routine" if v.routine else "needs approval"
    if v.destructive:
        kind += ", destructive"
    out = [f"### `{stack_name}`: {kind}", "", "| Logical id | Type | Action | Replacement | Properties |", "|---|---|---|---|---|"]
    out += [f"| `{a}` | `{b}` | {c} | {d} | {e} |" for a, b, c, d, e in v.rows]
    if v.reasons:
        out += ["", "Not routine because:", *[f"- {r}" for r in v.reasons]]
    return "\n".join(out) + "\n"
