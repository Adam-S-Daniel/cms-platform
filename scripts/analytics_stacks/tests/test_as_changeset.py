"""The routine / approval / destructive classifier (analytics_stacks.changeset)."""

from __future__ import annotations

import json
import re
from pathlib import Path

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


# The knock-on CloudFormation lists after an in-place update (review of #1333).
API = "AWS::ApiGatewayV2::Api"
PERM = "AWS::Lambda::Permission"


def ref(name: str, cause: str, *, source: str = "ResourceAttribute", recreation: str = "Never") -> dict:
    d = detail(name, evaluation="Dynamic", recreation=recreation)
    d["ChangeSource"] = source
    d["CausingEntity"] = cause
    return d


def code_only(*extra: dict) -> list[dict]:
    return [
        change("AnalyticsApiFunction", FN, detail("Code"), detail("Environment")),
        change("AnalyticsHttpApi", API, ref("Body", "AnalyticsApiFunction.Arn")),
        change("AnalyticsApiFunctionHitPermission", PERM,
               ref("FunctionName", "AnalyticsApiFunction", source="ResourceReference", recreation="Always"),
               replacement="Conditional"),
        *extra,
    ]


def test_a_code_change_and_its_references_are_routine() -> None:
    v = classify(code_only())
    assert v.routine and not v.destructive, v.reasons
    assert any("references AnalyticsApiFunction" in r[3] for r in v.rows)


def test_a_policy_change_reaches_the_function_role_and_stays_routine() -> None:
    v = classify([
        change("AnalyticsApiRole", ROLE, detail("Policies")),
        change("AnalyticsApiFunction", FN, detail("Code"), ref("Role", "AnalyticsApiRole.Arn")),
        change("AnalyticsHttpApi", API, ref("Body", "AnalyticsApiFunction.Arn")),
    ])
    assert v.routine and not v.destructive, v.reasons


DEPENDENT_NOT_ROUTINE = {
    "cause not in the change set": [change("AnalyticsHttpApi", API, ref("Body", "AnalyticsApiFunction.Arn"))],
    "cause replaced": [
        change("AnalyticsApiFunction", FN, detail("Code"), replacement="True"),
        change("AnalyticsHttpApi", API, ref("Body", "AnalyticsApiFunction.Arn")),
    ],
    "cause not routine": [
        change("AnalyticsApiRole", ROLE, detail("AssumeRolePolicyDocument")),
        change("AnalyticsApiFunction", FN, detail("Code"), ref("Role", "AnalyticsApiRole.Arn")),
    ],
    "another attribute": code_only(change("AnalyticsHttpApi2", API, ref("Body", "AnalyticsApiFunction.FunctionUrl"))),
    "a direct detail beside the reference": code_only(
        change("AnalyticsHttpApi2", API, ref("Body", "AnalyticsApiFunction.Arn"), detail("CorsConfiguration"))),
    "a static reference detail": code_only(change("AnalyticsHttpApi2", API, detail("Body"))),
    "replacement true": code_only(
        change("AnalyticsHttpApi2", API, ref("Body", "AnalyticsApiFunction.Arn"), replacement="True")),
    "its own cause": [change("AnalyticsApiFunction", FN, ref("Code", "AnalyticsApiFunction.Arn"))],
    "a trust policy naming the function": code_only(
        change("SomeRole", ROLE, ref("AssumeRolePolicyDocument", "AnalyticsApiFunction.Arn"))),
    "a bucket naming the function": code_only(
        change("SomeBucket", "AWS::S3::Bucket", ref("BucketName", "AnalyticsApiFunction", recreation="Always"),
               replacement="Conditional")),
    "a stage behind an api that is replaced": code_only(
        change("AnalyticsHttpApi2", API, ref("Body", "AnalyticsApiFunction.Arn"), replacement="True"),
        change("Stage2", "AWS::ApiGatewayV2::Stage",
               ref("ApiId", "AnalyticsHttpApi2", source="ResourceReference", recreation="Always"),
               replacement="Conditional")),
    "a direct modification evaluated dynamic": code_only(
        change("AnalyticsHttpApi2", API, ref("Body", "AnalyticsApiFunction.Arn", source="DirectModification"))),
}


@pytest.mark.parametrize("key", sorted(DEPENDENT_NOT_ROUTINE))
def test_dependent_not_routine(key: str) -> None:
    assert not classify(DEPENDENT_NOT_ROUTINE[key]).routine


def test_a_reference_chain_through_an_api_updated_in_place_stays_routine() -> None:
    v = classify(code_only(change("AnalyticsHttpApiApiGatewayDefaultStage", "AWS::ApiGatewayV2::Stage",
                                  ref("ApiId", "AnalyticsHttpApi", source="ResourceReference", recreation="Always"),
                                  replacement="Conditional")))
    assert v.routine and not v.destructive, v.reasons


def meta(**over: str) -> dict:
    d = {"Target": {"Attribute": "Metadata", "RequiresRecreation": "Never", "Path": "/Metadata/SamResourceId"},
         "Evaluation": "Static", "ChangeSource": "DirectModification"}
    d.update(over)
    return d


def full_sam_expansion() -> list[dict]:
    """What a code-only deploy plausibly lists, from the SAM translation of
    analytics-api/template.yaml: the function, its four event permissions,
    the HTTP API, its default stage and the API mapping naming both."""
    perms = [change(f"AnalyticsApiFunction{e}Permission", PERM,
                    ref("FunctionName", "AnalyticsApiFunction", source="ResourceReference", recreation="Always"),
                    ref("SourceArn", "AnalyticsHttpApi", source="ResourceReference", recreation="Always"),
                    replacement="Conditional") for e in ("Hit", "Summary", "Report", "Health")]
    return [
        change("AnalyticsApiFunction", FN, detail("Code"), detail("Environment")),
        *perms,
        change("AnalyticsHttpApi", API, ref("Body", "AnalyticsApiFunction.Arn")),
        change("AnalyticsHttpApiApiGatewayDefaultStage", "AWS::ApiGatewayV2::Stage",
               ref("ApiId", "AnalyticsHttpApi", source="ResourceReference", recreation="Always"),
               replacement="Conditional"),
        change("AnalyticsHttpApiApiMapping", "AWS::ApiGatewayV2::ApiMapping",
               ref("ApiId", "AnalyticsHttpApi", source="ResourceReference", recreation="Always"),
               ref("Stage", "AnalyticsHttpApiApiGatewayDefaultStage", source="ResourceReference", recreation="Always"),
               replacement="Conditional"),
    ]


def test_the_full_sam_expansion_of_a_code_only_deploy_is_routine() -> None:
    v = classify(full_sam_expansion())
    assert v.routine and not v.destructive, v.reasons


def test_the_first_ci_deploy_after_a_sam_build_drops_its_metadata_routinely() -> None:
    v = classify([change("AnalyticsApiFunction", FN, detail("Code"), meta(), scope=["Properties", "Metadata"])])
    assert v.routine and not v.destructive, v.reasons


@pytest.mark.parametrize("changes", [
    [change("AnalyticsApiFunction", FN, meta(Evaluation="Dynamic"), scope=["Metadata"])],
    [change("AnalyticsApiFunction", FN, detail("Code"), scope=["Properties", "Tags"])],
])
def test_a_label_change_must_be_static_and_nothing_outside_properties_or_metadata(changes: list[dict]) -> None:
    assert not classify(changes).routine


# The first real run (jodidaniel.com, 2026-12-16), sanitized: both change sets
# held only the stamps, the repackaged code and `sam build`'s label going away.
FIXTURES = Path(__file__).resolve().parent / "fixtures"


def fixture(name: str) -> list[dict]:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))["Changes"]


@pytest.mark.parametrize("name", ["first-run-infrastructure.json", "first-run-api.json"])
def test_the_first_real_change_sets_are_routine(name: str) -> None:
    v = classify(fixture(name))
    assert v.routine and not v.destructive, v.reasons


def test_the_fixtures_carry_no_account_id_arn_or_site_name() -> None:
    for f in FIXTURES.glob("*.json"):
        text = f.read_text(encoding="utf-8")
        assert "arn:aws:" not in text.replace("arn:aws:example", ""), f.name
        assert "jodidaniel" not in text and "adamdaniel" not in text, f.name
        assert not re.search(r"\b(?!123456789012)\d{12}\b", text), f.name


def shadowed(name: str, path: str, before: str | None, after: str, **over) -> list[dict]:
    """A Static ParameterReference detail and its Dynamic DirectModification twin."""
    def d(evaluation: str, source: str) -> dict:
        t = {"Attribute": "Properties", "Name": name, "Path": path, "RequiresRecreation": "Never", "AfterValue": after}
        if before is not None:
            t["BeforeValue"] = before
        out = {"Target": t, "Evaluation": evaluation, "ChangeSource": source}
        if source == "ParameterReference":
            out["CausingEntity"] = "TemplateDigest"
        return out
    ref, twin = d("Static", "ParameterReference"), d("Dynamic", "DirectModification")
    for key, value in over.items():
        twin["Target"][key] = value
    return [ref, twin]


def test_a_parameter_shadow_is_routine() -> None:
    v = classify([change("AnalyticsRollupRole", ROLE, *shadowed("Description", "/Properties/Description", "", "x"))])
    assert v.routine, v.reasons


SHADOW_NOT_ROUTINE = {
    "no matching parameter reference": [change(
        "AnalyticsRollupRole", ROLE, shadowed("Description", "/Properties/Description", "", "x")[1])],
    "a different after value": [change(
        "AnalyticsRollupRole", ROLE, *shadowed("Description", "/Properties/Description", "", "x", AfterValue="y"))],
    "a different before value": [change(
        "AnalyticsRollupRole", ROLE, *shadowed("Description", "/Properties/Description", "a", "x", BeforeValue="b"))],
    "a different path": [change(
        "AnalyticsRollupRole", ROLE,
        *shadowed("Description", "/Properties/Description", "", "x", Path="/Properties/AssumeRolePolicyDocument"))],
    "a shadow of a property off the routine list": [change(
        "AnalyticsRollupRole", ROLE,
        *shadowed("AssumeRolePolicyDocument", "/Properties/AssumeRolePolicyDocument", "a", "b"))],
    "a twin that may require recreation": [change(
        "AnalyticsApiFunction", FN,
        *shadowed("Environment", "/Properties/Environment/Variables/X", "a", "b", RequiresRecreation="Always"))],
    "a shadow on a type off the routine list": [change(
        "Bucket", "AWS::S3::Bucket", *shadowed("BucketName", "/Properties/BucketName", "a", "a"))],
}


@pytest.mark.parametrize("key", sorted(SHADOW_NOT_ROUTINE))
def test_parameter_shadow_not_routine(key: str) -> None:
    assert not classify(SHADOW_NOT_ROUTINE[key]).routine


CERT = "AWS::CertificateManager::Certificate"


def test_the_sam_label_alone_is_routine_on_any_type() -> None:
    v = classify([change("AnalyticsApiCertificate", CERT, meta(), scope=["Metadata"]),
                  change("AnalyticsApiRole", ROLE, meta(), scope=["Metadata"]),
                  change("AnalyticsHttpApi", API, meta(), scope=["Metadata"])])
    assert v.routine and not v.destructive, v.reasons


LABEL_NOT_ROUTINE = {
    "another metadata key": [change("AnalyticsApiCertificate", CERT,
                                    meta(Target={"Attribute": "Metadata", "RequiresRecreation": "Never",
                                                 "Path": "/Metadata/AWS::CloudFormation::Init"}),
                                    scope=["Metadata"])],
    "a metadata key under the label": [change("AnalyticsApiCertificate", CERT,
                                              meta(Target={"Attribute": "Metadata", "RequiresRecreation": "Never",
                                                           "Path": "/Metadata/SamResourceId/x"}),
                                              scope=["Metadata"])],
    "the label beside a certificate property": [change("AnalyticsApiCertificate", CERT, meta(),
                                                       detail("DomainName", recreation="Always"),
                                                       scope=["Metadata", "Properties"], replacement="True")],
    "the label beside an in-place certificate property": [change("AnalyticsApiCertificate", CERT, meta(),
                                                                 detail("Tags"), scope=["Metadata", "Properties"])],
    "the label on a resource being replaced": [change("AnalyticsApiCertificate", CERT, meta(),
                                                      scope=["Metadata"], replacement="True")],
    "a label that may require recreation beside code": [change(
        "AnalyticsApiFunction", FN, detail("Code"),
        meta(Target={"Attribute": "Metadata", "RequiresRecreation": "Always", "Path": "/Metadata/SamResourceId"}),
        scope=["Metadata", "Properties"])],
    "metadata scope with no label": [change("AnalyticsApiFunction", FN, detail("Code"),
                                            scope=["Metadata", "Properties"])],
    "a label from a dynamic source": [change("AnalyticsApiRole", ROLE,
                                             meta(ChangeSource="ResourceAttribute"), scope=["Metadata"])],
}


@pytest.mark.parametrize("key", sorted(LABEL_NOT_ROUTINE))
def test_sam_label_not_routine(key: str) -> None:
    assert not classify(LABEL_NOT_ROUTINE[key]).routine


@pytest.mark.parametrize("replacement", ["True", "Conditional"])
def test_a_label_on_a_resource_that_may_be_replaced_is_destructive(replacement: str) -> None:
    v = classify([change("AnalyticsApiCertificate", CERT, meta(), scope=["Metadata"], replacement=replacement)])
    assert not v.routine and v.destructive


def test_the_summary_names_the_label() -> None:
    v = classify(fixture("first-run-api.json"))
    out = summarize("example-com-analytics-api", v)
    assert "Metadata/SamResourceId" in out and "| ? |" not in out and "?, " not in out
