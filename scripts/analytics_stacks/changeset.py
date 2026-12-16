"""Classify an analytics stack change set (cms-platform#1331, section C).

A change set is ROUTINE, and applies with no approval, only when every change
is a `Modify` of a logical id already in the stack, with `Replacement: False`,
every detail `Evaluation: Static`, and touches only (plus the function's
`sam build` Metadata, METADATA_OK):

  - AWS::IAM::Role       Policies or Description (permission policies only,
                         never the trust policy or the boundary);
  - AWS::Lambda::Function Code or Environment.

Anything else waits for the owner at the site's `aws` environment: any `Add`
or `Remove`, a `True` or `Conditional` replacement, `Dynamic` evaluation, a
trust policy or boundary, the bucket or its policy, lifecycle rules,
AWS::Logs::*, Route 53, ACM, API Gateway. Grants are why these stacks change,
and the boundary caps any grant.

One exception covers the knock-on CloudFormation lists after such a change:
a resource that only REFERENCES a routinely modified one (the HTTP API's
`Body` naming `${AnalyticsApiFunction.Arn}`, the function's `Role` naming
`AnalyticsApiRole.Arn`, the event permissions naming the function) shows up as
a `Modify` whose every detail is `Dynamic`, from `ResourceAttribute` or
`ResourceReference`, caused by `<LogicalId>` or `<LogicalId>.Arn`. CloudFormation
cannot tell the new value, so it may mark the reference `Conditional`; but a
role or function updated in place keeps its name and ARN, so the reference
resolves to what it already holds. Such a resource is routine, not
destructive, when every cause is a resource in the SAME change set that is
itself a routine, unreplaced change. Any other detail on it, a `True`
replacement or any other cause still needs approval.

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
# `sam build` (analytics-api/deploy.sh, the hand deploy) stamps the function
# with `Metadata: {SamResourceId: ...}`; CI's `cloudformation package` does
# not, so the first CI change set after a hand deploy drops it. Resource
# metadata changes nothing the function does.
METADATA_OK = frozenset({"AWS::Lambda::Function"})


@dataclass
class Verdict:
    routine: bool = True
    destructive: bool = False
    reasons: list[str] = field(default_factory=list)
    rows: list[tuple[str, str, str, str, str]] = field(default_factory=list)
    # classify_one only: the logical id, when its change is routine and
    # replaces nothing, so its name and ARN hold (a cause others may name).
    in_place: str | None = None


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


STABLE_ATTRIBUTES = frozenset({"", "Arn"})
# The only (type, property) pairs a reference knock-on may touch: what the
# analytics-api template (and SAM's expansion of it) wires by reference.
# A trust policy, a bucket or anything else naming a changed resource still
# waits for approval.
DEPENDENT_PROPERTIES: dict[str, frozenset[str]] = {
    "AWS::ApiGatewayV2::Api": frozenset({"Body"}),
    "AWS::ApiGatewayV2::Stage": frozenset({"ApiId"}),
    "AWS::ApiGatewayV2::ApiMapping": frozenset({"ApiId", "Stage"}),
    "AWS::Lambda::Permission": frozenset({"FunctionName", "SourceArn"}),
    "AWS::Lambda::Function": frozenset({"Role"}),
}
DEPENDENT_SOURCES = frozenset({"ResourceAttribute", "ResourceReference"})


def _cause(detail: dict, rtype: str) -> str | None:
    """The logical id a dependent detail names, or None if not that shape."""
    if _property_name(detail.get("Target") or {}) not in DEPENDENT_PROPERTIES.get(rtype, ()):
        return None
    if detail.get("Evaluation") != "Dynamic" or detail.get("ChangeSource") not in DEPENDENT_SOURCES:
        return None
    if (detail.get("Target") or {}).get("Attribute") != "Properties":
        return None
    entity = detail.get("CausingEntity")
    if not isinstance(entity, str) or not entity:
        return None
    logical, _, attribute = entity.partition(".")
    if not logical or attribute not in STABLE_ATTRIBUTES:
        return None
    return logical


def classify(changes: list[dict]) -> Verdict:
    """`changes` is DescribeChangeSet's `Changes`, every page joined.

    `stable` grows to a fixed point: the logical ids whose own change is
    routine and replaces nothing, so their name and ARN hold. A dependent
    detail caused by one of them is a no-op.
    """
    stable: set[str] = set()
    while True:
        verdicts = [classify_one(c, stable) for c in changes]
        grown = {v.in_place for v in verdicts if v.routine and v.in_place}
        if grown <= stable:
            break
        stable |= grown
    v = Verdict()
    for one in verdicts:
        v.rows += one.rows
        v.destructive = v.destructive or one.destructive
        if not one.routine:
            v.routine = False
            v.reasons += [r for r in one.reasons if r not in v.reasons]
    return v


def classify_one(change: dict, stable: set[str] = frozenset()) -> Verdict:
    """One change on its own, given the logical ids known `stable`."""
    v = Verdict()

    def refuse(reason: str) -> None:
        v.routine = False
        if reason not in v.reasons:
            v.reasons.append(reason)

    if not isinstance(change, dict) or change.get("Type") != "Resource":
        refuse("a change that is not a resource change")
        return v
    rc = change.get("ResourceChange") or {}
    logical = str(rc.get("LogicalResourceId") or "?")
    rtype = str(rc.get("ResourceType") or "?")
    action = str(rc.get("Action") or "?")
    replacement = str(rc.get("Replacement") or ("False" if action != "Modify" else "?"))
    details = rc.get("Details") or []
    names = sorted({_property_name(d.get("Target") or {}) or "?" for d in details if isinstance(d, dict)})
    v.rows.append((logical, rtype, action, replacement, ", ".join(names) or "-"))

    if action != "Modify":
        v.destructive = action == "Remove"
        refuse(f"{logical}: {action}")
        return v
    scope = rc.get("Scope") or []
    scopes_ok = {"Properties", "Metadata"} if rtype in METADATA_OK else {"Properties"}
    if not scope or any(s not in scopes_ok for s in scope):
        refuse(f"{logical}: a change outside its properties ({', '.join(map(str, scope)) or 'none listed'})")
    if not details:
        refuse(f"{logical}: a change with no details")
    if any(not isinstance(d, dict) for d in details):
        refuse(f"{logical}: an unreadable change detail")
        details = []
    causes = {_cause(d, rtype) for d in details}
    own = [d for d in details if _cause(d, rtype) is None]
    if details and not own and v.routine and replacement in {"False", "Conditional"} and causes <= stable - {logical}:
        # Only references to resources updated in place: a no-op.
        v.rows[0] = (logical, rtype, action, f"{replacement} (references {', '.join(sorted(causes))})", v.rows[0][4])
        # Its only replacement trigger is a reference to a resource proven to
        # keep its id, so it keeps its own: a cause in turn (the API mapping
        # naming the default stage).
        v.in_place = logical
        return v
    if replacement in {"True", "Conditional"}:
        v.destructive = True
        refuse(f"{logical}: replacement {replacement}")
    elif replacement != "False":
        refuse(f"{logical}: replacement {replacement}")
    allowed = ROUTINE_PROPERTIES.get(rtype)
    if allowed is None:
        refuse(f"{logical}: a {rtype} change")
        return v
    for d in details:
        target = d.get("Target") or {}
        name = _property_name(target)
        cause = _cause(d, rtype)
        if cause is not None and cause in stable and cause != logical:
            continue
        if target.get("Attribute") == "Metadata" and rtype in METADATA_OK:
            if d.get("Evaluation") != "Static" or target.get("RequiresRecreation") not in (None, "Never"):
                refuse(f"{logical}: a metadata change that is not static")
            continue
        if d.get("Evaluation") != "Static":
            refuse(f"{logical}: {name or 'a property'} evaluated {d.get('Evaluation') or 'unknown'}")
        if target.get("Attribute") != "Properties":
            refuse(f"{logical}: a change to its {target.get('Attribute') or 'unknown attribute'}")
        if name not in allowed:
            refuse(f"{logical}: {name or 'an unnamed property'}")
        if target.get("RequiresRecreation") not in (None, "Never"):
            refuse(f"{logical}: {name or 'a property'} may require recreation")
    v.in_place = logical if v.routine and replacement == "False" else None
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
