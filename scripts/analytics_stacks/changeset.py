"""Classify an analytics stack change set (cms-platform#1331, section C).

A change set is ROUTINE, and applies with no approval, only when every change
is a `Modify` of a logical id already in the stack, with `Replacement: False`,
every detail `Evaluation: Static`, and touches only what ROUTINE allows for
that (stack, logical id) pair (cms-platform#1343, R1):

  - the analytics rollup role and the analytics API role: Policies or
    Description (permission policies only, never the trust policy or the
    boundary);
  - the analytics API function: Code or Environment.

The list names resources, not types, on purpose. A role is safe to widen
unattended only because of who can assume it: `RumGuestRole` (anyone, through
Cognito's unauthenticated identities) and `GitHubActionsPreviewRole` (any
pull request) never are, whatever their type shares with the roles above. A
resource, or a stack, missing from ROUTINE always waits for approval.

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
resolves to what it already holds. Such a resource, of a (type, property)
its stack lists in DEPENDENT, is routine, not
destructive, when every cause is a resource in the SAME change set that is
itself a routine, unreplaced change. Any other detail on it, a `True`
replacement or any other cause still needs approval.

Two shapes CloudFormation lists that change nothing are passed over, on any
resource (both seen on jodidaniel.com's first run, 2026-12-16; the fixtures in
tests/fixtures/ are those change sets, sanitized):

  - A parameter's shadow. A property whose value comes from a parameter is
    listed twice: a `Static` `ParameterReference` detail and a `Dynamic`
    `DirectModification` detail on the same path. The `Dynamic` one is
    skipped only when a `Static` `ParameterReference` detail on the same
    path carries the identical before and after values and the same
    `RequiresRecreation`; that detail is then held to the rules above like
    any other.
  - The `sam build` label. `analytics-api/deploy.sh` (the hand deploy) builds
    with `sam build`, which writes `Metadata: {SamResourceId: <id>}` on every
    resource; CI's `cloudformation package` does not, so the first CI change
    set after a hand deploy drops it everywhere. A `Static` change to exactly
    `/Metadata/SamResourceId`, `RequiresRecreation: Never`, is skipped; any
    other Metadata is not. In a stack whose hand deploy runs `sam build`
    (SAM_BUILT), a resource whose only change is that label, with
    `Replacement: False`, is routine whatever its type (a widening of section
    C's list, flagged to the owner: the label is read only by the SAM CLI).

A change set is DESTRUCTIVE when it removes a resource or may replace one;
that also needs a dispatch with `allow_destructive: true`.

summarize() renders logical ids, actions, replacement flags and property
names only: never physical ids, ARNs or values.
"""

from __future__ import annotations

from dataclasses import dataclass, field

ROLE_GRANTS = frozenset({"Policies", "Description"})
FUNCTION_CODE = frozenset({"Code", "Environment"})
# (stack key, logical id) -> (resource type, properties a routine change may
# touch). Stack keys are analytics_stacks.Stack.key. The type is checked too,
# so a template that reuses a logical id for another kind of resource waits.
ROUTINE: dict[tuple[str, str], tuple[str, frozenset[str]]] = {
    ("infrastructure", "AnalyticsRollupRole"): ("AWS::IAM::Role", ROLE_GRANTS),
    ("api", "AnalyticsApiRole"): ("AWS::IAM::Role", ROLE_GRANTS),
    ("api", "AnalyticsApiFunction"): ("AWS::Lambda::Function", FUNCTION_CODE),
}
# Stacks whose hand deploy runs `sam build`, so a CI change set may drop its
# label (header).
SAM_BUILT = frozenset({"api"})
SAM_LABEL_PATH = "/Metadata/SamResourceId"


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


def _metadata_name(target: dict) -> str:
    """`Metadata/<key>` for a Metadata detail, for the summary only."""
    path = target.get("Path")
    if target.get("Attribute") == "Metadata" and isinstance(path, str) and path.startswith("/Metadata/"):
        return path.strip("/")
    return ""


def _is_sam_label(d: dict) -> bool:
    """`sam build`'s SamResourceId label, and nothing else (see the header)."""
    t = d.get("Target") or {}
    return (
        t.get("Attribute") == "Metadata"
        and t.get("Path") == SAM_LABEL_PATH
        and d.get("Evaluation") == "Static"
        and d.get("ChangeSource") == "DirectModification"
        and t.get("RequiresRecreation") in (None, "Never")
    )


def _is_parameter_shadow(d: dict, details: list[dict]) -> bool:
    """A Dynamic DirectModification twin of a Static ParameterReference detail."""
    t = d.get("Target") or {}
    path = t.get("Path")
    if (d.get("Evaluation") != "Dynamic" or d.get("ChangeSource") != "DirectModification"
            or t.get("Attribute") != "Properties" or not isinstance(path, str) or not path
            or "AfterValue" not in t):
        return False
    for other in details:
        o = other.get("Target") or {}
        if (other is not d and other.get("Evaluation") == "Static"
                and other.get("ChangeSource") == "ParameterReference"
                and o.get("Attribute") == "Properties" and o.get("Path") == path
                and "AfterValue" in o and o.get("AfterValue") == t.get("AfterValue")
                and o.get("BeforeValue") == t.get("BeforeValue")
                and o.get("RequiresRecreation") == t.get("RequiresRecreation")):
            return True
    return False


STABLE_ATTRIBUTES = frozenset({"", "Arn"})
# Per stack, the only (type, property) pairs a reference knock-on may touch:
# what the analytics-api template (and SAM's expansion of it) wires by
# reference. A trust policy, a bucket or anything else naming a changed
# resource still waits for approval, and so does any knock-on in a stack not
# listed here.
DEPENDENT: dict[str, dict[str, frozenset[str]]] = {
    "api": {
        "AWS::ApiGatewayV2::Api": frozenset({"Body"}),
        "AWS::ApiGatewayV2::Stage": frozenset({"ApiId"}),
        "AWS::ApiGatewayV2::ApiMapping": frozenset({"ApiId", "Stage"}),
        "AWS::Lambda::Permission": frozenset({"FunctionName", "SourceArn"}),
        "AWS::Lambda::Function": frozenset({"Role"}),
    },
}
DEPENDENT_SOURCES = frozenset({"ResourceAttribute", "ResourceReference"})


def _cause(detail: dict, stack: str, rtype: str) -> str | None:
    """The logical id a dependent detail names, or None if not that shape."""
    if _property_name(detail.get("Target") or {}) not in DEPENDENT.get(stack, {}).get(rtype, ()):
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


def classify(changes: list[dict], stack: str) -> Verdict:
    """`changes` is DescribeChangeSet's `Changes`, every page joined; `stack`
    is the key of the stack they belong to (ROUTINE is keyed by it).

    `stable` grows to a fixed point: the logical ids whose own change is
    routine and replaces nothing, so their name and ARN hold. A dependent
    detail caused by one of them is a no-op.
    """
    stable: set[str] = set()
    while True:
        verdicts = [classify_one(c, stack, stable) for c in changes]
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


def classify_one(change: dict, stack: str, stable: set[str] = frozenset()) -> Verdict:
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
    names = sorted({_property_name(d.get("Target") or {}) or _metadata_name(d.get("Target") or {}) or "?"
                    for d in details if isinstance(d, dict)})
    v.rows.append((logical, rtype, action, replacement, ", ".join(names) or "-"))

    if action != "Modify":
        v.destructive = action == "Remove"
        refuse(f"{logical}: {action}")
        return v
    scope = rc.get("Scope") or []
    if not details:
        refuse(f"{logical}: a change with no details")
    if any(not isinstance(d, dict) for d in details):
        refuse(f"{logical}: an unreadable change detail")
        details = []
    # The two shapes that change nothing (header): drop them, then judge the rest.
    labels = [d for d in details if _is_sam_label(d)] if stack in SAM_BUILT else []
    details = [d for d in details if d not in labels and not _is_parameter_shadow(d, details)]
    scopes_ok = {"Properties", "Metadata"} if labels else {"Properties"}
    if not scope or any(s not in scopes_ok for s in scope) or ("Metadata" in scope and not labels):
        refuse(f"{logical}: a change outside its properties ({', '.join(map(str, scope)) or 'none listed'})")
    if labels and "Properties" not in scope and not details and replacement == "False":
        if v.routine:
            v.in_place = logical
        return v
    if labels and not details:
        v.destructive = replacement in {"True", "Conditional"}
        refuse(f"{logical}: a label change that is not in place (replacement {replacement})")
        return v
    causes = {_cause(d, stack, rtype) for d in details}
    own = [d for d in details if _cause(d, stack, rtype) is None]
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
    listed = ROUTINE.get((stack, logical))
    if listed is None or listed[0] != rtype:
        refuse(f"{logical}: not on the routine list for this stack")
        return v
    allowed = listed[1]
    for d in details:
        target = d.get("Target") or {}
        name = _property_name(target)
        cause = _cause(d, stack, rtype)
        if cause is not None and cause in stable and cause != logical:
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
