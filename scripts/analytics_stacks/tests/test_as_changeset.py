"""The routine / approval / destructive classifier (analytics_stacks.changeset)."""

from __future__ import annotations

import pytest

from analytics_stacks.changeset import classify, summarize


def detail(name: str, *, evaluation: str = "Static", attribute: str = "Properties", recreation: str = "Never") -> dict:
    return {
        "Target": {"Attribute": attribute, "Name": name, "RequiresRecreation": recreation,
                   "Path": f"/Properties/{name}", "BeforeValue": "x", "AfterValue": "y"},
        "Evaluation": evaluation,
        "ChangeSource": "DirectModification",
    }


def change(logical: str, rtype: str, *details: dict, action: str = "Modify", replacement: str | None = "False",
           scope: list[str] | None = None) -> dict:
    rc = {
        "Action": action, "LogicalResourceId": logical, "PhysicalResourceId": "arn:aws:iam::123456789012:role/secret",
        "ResourceType": rtype, "Scope": ["Properties"] if scope is None else scope, "Details": list(details),
    }
    if replacement is not None:
        rc["Replacement"] = replacement
    return {"Type": "Resource", "ResourceChange": rc}


ROLE = "AWS::IAM::Role"
FN = "AWS::Lambda::Function"


@pytest.mark.parametrize(
    "changes",
    [
        [change("AnalyticsRollupRole", ROLE, detail("Description"))],
        [change("AnalyticsRollupRole", ROLE, detail("Policies"), detail("Description"))],
        [change("AnalyticsApiFunction", FN, detail("Code"))],
        [change("AnalyticsApiFunction", FN, detail("Environment"), detail("Code")),
         change("AnalyticsApiRole", ROLE, detail("Policies"))],
    ],
)
def test_routine(changes: list[dict]) -> None:
    v = classify(changes)
    assert v.routine and not v.destructive, v.reasons


def test_path_names_the_property_when_name_is_absent() -> None:
    d = detail("Policies")
    del d["Target"]["Name"]
    d["Target"]["Path"] = "/Properties/Policies/0/PolicyDocument/Statement/1"
    assert classify([change("R", ROLE, d)]).routine


NOT_ROUTINE = {
    "add": [change("New", ROLE, action="Add", replacement=None)],
    "remove": [change("Old", ROLE, action="Remove", replacement=None)],
    "replacement true": [change("R", ROLE, detail("Description"), replacement="True")],
    "replacement conditional": [change("R", ROLE, detail("Description"), replacement="Conditional")],
    "dynamic evaluation": [change("F", FN, detail("Environment", evaluation="Dynamic"))],
    "trust policy": [change("R", ROLE, detail("AssumeRolePolicyDocument"))],
    "boundary": [change("R", ROLE, detail("PermissionsBoundary"))],
    "role name": [change("R", ROLE, detail("RoleName", recreation="Always"))],
    "max session": [change("R", ROLE, detail("MaxSessionDuration"))],
    "bucket": [change("AnalyticsLogBucket", "AWS::S3::Bucket", detail("BucketName"))],
    "lifecycle rules": [change("AnalyticsLogBucket", "AWS::S3::Bucket", detail("LifecycleConfiguration"))],
    "bucket policy": [change("P", "AWS::S3::BucketPolicy", detail("PolicyDocument"))],
    "log delivery": [change("D", "AWS::Logs::Delivery", detail("RecordFields"))],
    "log group": [change("G", "AWS::Logs::LogGroup", detail("RetentionInDays"))],
    "route 53": [change("Rec", "AWS::Route53::RecordSet", detail("Name"))],
    "acm": [change("C", "AWS::CertificateManager::Certificate", detail("DomainName"))],
    "api gateway": [change("A", "AWS::ApiGatewayV2::Api", detail("Description"))],
    "function runtime": [change("F", FN, detail("Runtime"))],
    "function role": [change("F", FN, detail("Role"))],
    "tags scope": [change("R", ROLE, detail("Description"), scope=["Properties", "Tags"])],
    "no details": [change("R", ROLE)],
    "metadata attribute": [change("R", ROLE, detail("Description", attribute="Metadata"))],
    "conditional recreation": [change("F", FN, detail("Code", recreation="Conditionally"))],
    "not a resource change": [{"Type": "HookInvocation"}],
    "mixed with routine": [change("F", FN, detail("Code")), change("New", ROLE, action="Add", replacement=None)],
}


@pytest.mark.parametrize("changes", NOT_ROUTINE.values(), ids=NOT_ROUTINE.keys())
def test_not_routine(changes: list[dict]) -> None:
    v = classify(changes)
    assert not v.routine
    assert v.reasons


@pytest.mark.parametrize("key", ["remove", "replacement true", "replacement conditional"])
def test_destructive(key: str) -> None:
    assert classify(NOT_ROUTINE[key]).destructive


@pytest.mark.parametrize("key", ["add", "trust policy", "bucket", "dynamic evaluation"])
def test_not_destructive(key: str) -> None:
    assert not classify(NOT_ROUTINE[key]).destructive


def test_summary_names_logical_ids_and_properties_never_physical_ids_or_values() -> None:
    v = classify([change("AnalyticsRollupRole", ROLE, detail("Policies"), detail("AssumeRolePolicyDocument"))])
    text = summarize("example-com-analytics", v)
    assert "`AnalyticsRollupRole`" in text and "Policies" in text and "AssumeRolePolicyDocument" in text
    assert "needs approval" in text
    assert "arn:" not in text and "123456789012" not in text and "secret" not in text


def test_empty_summary() -> None:
    assert "No changes" in summarize("x", classify([]))
