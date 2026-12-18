"""
Locks the grants in the two analytics templates (docs/SITE-ANALYTICS.md):
  - infrastructure/analytics/template.yaml: log bucket, logging v2, rollup role
  - analytics-api/template.yaml: the API function's role

Every IAM statement is compared whole, so a widened action, a `*` resource or
a loosened trust condition fails here before review. Parses the YAML with the
CloudFormation short-form tags kept as {"!Tag": value}.
"""

import os

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class CfnLoader(yaml.SafeLoader):
    pass


def _tag(loader, suffix, node):
    if isinstance(node, yaml.ScalarNode):
        value = loader.construct_scalar(node)
    elif isinstance(node, yaml.SequenceNode):
        value = loader.construct_sequence(node, deep=True)
    else:
        value = loader.construct_mapping(node, deep=True)
    return {"!" + suffix: value}


CfnLoader.add_multi_constructor("!", _tag)


def load(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return yaml.load(fh, Loader=CfnLoader)  # nosec B506  # SafeLoader subclass


INFRA = load("infrastructure/analytics/template.yaml")
API = load("analytics-api/template.yaml")
BUCKET = "${AnalyticsLogBucket.Arn}"
ACCOUNT_ARN = "arn:${{AWS::Partition}}:{}:${{AWS::Region}}:${{AWS::AccountId}}"


def as_list(v):
    return v if isinstance(v, list) else [v]


def walk(node):
    yield node
    if isinstance(node, dict):
        for v in node.values():
            yield from walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v)


def test_no_template_grants_a_bare_star_resource_or_action_on_allow():
    for tpl in (INFRA, API):
        for node in walk(tpl):
            if isinstance(node, dict) and node.get("Effect") == "Allow":
                assert "*" not in as_list(node.get("Resource"))
                assert all(a != "*" and not a.endswith(":*") for a in as_list(node["Action"]))


def test_log_bucket_is_private_encrypted_and_expires_raw_logs_at_90_days():
    props = INFRA["Resources"]["AnalyticsLogBucket"]["Properties"]
    assert props["BucketName"] == {"!Sub": "${ResourcePrefix}-analytics-logs"}
    assert props["OwnershipControls"] == {"Rules": [{"ObjectOwnership": "BucketOwnerEnforced"}]}
    assert set(props["PublicAccessBlockConfiguration"].values()) == {True}
    assert len(props["PublicAccessBlockConfiguration"]) == 4
    sse = props["BucketEncryption"]["ServerSideEncryptionConfiguration"][0]
    assert sse["ServerSideEncryptionByDefault"]["SSEAlgorithm"] == "AES256"
    rules = {r["Id"]: r for r in props["LifecycleConfiguration"]["Rules"]}
    assert set(rules) == {"ExpireRawLogs", "ExpireArchiveSalts", "ExpireAthenaResults"}
    raw = rules["ExpireRawLogs"]
    assert (raw["Prefix"], raw["ExpirationInDays"], raw["Status"]) == ("logs/", 90, "Enabled")
    # The scrambled archive's month salts: once gone, pseudonyms cannot be
    # linked back to addresses. archive/ itself never expires.
    salts = rules["ExpireArchiveSalts"]
    assert (salts["Prefix"], salts["ExpirationInDays"], salts["Status"]) == ("archive-salts/", 40, "Enabled")
    # Query results can hold archive rows.
    results = rules["ExpireAthenaResults"]
    assert (results["Prefix"], results["ExpirationInDays"], results["Status"]) == ("athena-results/", 7, "Enabled")


def test_bucket_policy_is_tls_only_and_lets_log_delivery_write_logs_only():
    deny, write = INFRA["Resources"]["AnalyticsLogBucketPolicy"]["Properties"]["PolicyDocument"]["Statement"]
    assert deny["Effect"] == "Deny" and deny["Principal"] == "*"
    assert deny["Condition"] == {"Bool": {"aws:SecureTransport": "false"}}
    assert write["Principal"] == {"Service": "delivery.logs.amazonaws.com"}
    assert write["Action"] == "s3:PutObject"
    assert write["Resource"] == {"!Sub": BUCKET + "/logs/*"}
    assert set(write["Condition"]["StringEquals"]) == {"aws:SourceAccount", "s3:x-amz-acl"}
    assert write["Condition"]["ArnLike"]["aws:SourceArn"]["!Sub"].endswith(
        ":delivery-source:${ResourcePrefix}-cf-access-logs"
    )


def test_logging_v2_is_json_on_the_production_distribution():
    res = INFRA["Resources"]
    src = res["AnalyticsDeliverySource"]["Properties"]
    assert src["LogType"] == "ACCESS_LOGS"
    assert src["ResourceArn"]["!Sub"].endswith(":distribution/${ProductionDistributionId}")
    dest = res["AnalyticsDeliveryDestination"]["Properties"]
    assert dest["OutputFormat"] == "json"
    assert dest["DestinationResourceArn"] == {"!Sub": BUCKET + "/logs"}
    delivery = res["AnalyticsDelivery"]
    assert delivery["DependsOn"] == "AnalyticsLogBucketPolicy"
    fields = delivery["Properties"]["RecordFields"]
    # What scripts/analytics_rollup reads, and nothing that carries cookies,
    # query strings or request ids.
    assert set(fields) == {
        "date", "time", "c-ip", "cs-method", "cs-uri-stem", "sc-status", "cs(Referer)",
        "cs(User-Agent)", "x-host-header", "sc-content-type", "c-country",
    }


def test_rollup_role_trust_pins_repo_branch_and_reusable_workflow():
    role = INFRA["Resources"]["AnalyticsRollupRole"]["Properties"]
    assert role["RoleName"] == {"!Sub": "${ResourcePrefix}-analytics-rollup"}
    [stmt] = role["AssumeRolePolicyDocument"]["Statement"]
    assert stmt["Action"] == "sts:AssumeRoleWithWebIdentity"
    assert stmt["Condition"] == {
        "StringEquals": {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
            "token.actions.githubusercontent.com:sub": {"!Sub": "repo:${GitHubOrg}/${GitHubRepo}:ref:refs/heads/main"},
        },
        "StringLike": {
            "token.actions.githubusercontent.com:job_workflow_ref":
                "Adam-S-Daniel/cms-platform/.github/workflows/analytics-rollup.yml@refs/tags/v*",
        },
    }


def test_rollup_role_grants_exactly_the_rollup_and_module_prefixes():
    [policy] = INFRA["Resources"]["AnalyticsRollupRole"]["Properties"]["Policies"]
    assert policy["PolicyDocument"]["Statement"] == [
        {
            "Effect": "Allow",
            "Action": "s3:ListBucket",
            "Resource": {"!GetAtt": "AnalyticsLogBucket.Arn"},
            "Condition": {"StringLike": {"s3:prefix": ["logs/*", "rollups/*", "archive/*", "archive-salts/*", "reports/*", "trends/*", "athena-results/*"]}},
        },
        {
            "Effect": "Allow",
            "Action": "s3:GetObject",
            "Resource": [
                {"!Sub": BUCKET + "/logs/*"},
                {"!Sub": BUCKET + "/rollups/*"},
                {"!Sub": BUCKET + "/archive/*"},
                {"!Sub": BUCKET + "/archive-salts/*"},
            ],
        },
        {"Effect": "Allow", "Action": "s3:PutObject", "Resource": {"!Sub": BUCKET + "/rollups/*"}},
        # Write-once: a PutObject without If-None-Match is refused, and no
        # statement deletes from archive/ or archive-salts/.
        {
            "Sid": "ModulesArchiveWriteOnce",
            "Effect": "Allow",
            "Action": "s3:PutObject",
            "Resource": [{"!Sub": BUCKET + "/archive/*"}, {"!Sub": BUCKET + "/archive-salts/*"}],
            "Condition": {"Null": {"s3:if-none-match": "false"}},
        },
        {
            "Sid": "ModulesReports",
            "Effect": "Allow",
            "Action": ["s3:PutObject", "s3:DeleteObject"],
            "Resource": {"!Sub": BUCKET + "/reports/*"},
        },
        {
            "Sid": "ModulesTrends",
            "Effect": "Allow",
            "Action": ["s3:PutObject", "s3:DeleteObject"],
            "Resource": {"!Sub": BUCKET + "/trends/*"},
        },
        {
            "Sid": "ModulesAthenaQuery",
            "Effect": "Allow",
            "Action": ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:StopQueryExecution"],
            "Resource": {"!Sub": ACCOUNT_ARN.format("athena") + ":workgroup/${AnalyticsWorkGroup}"},
        },
        # Read-only, on this site's own database and table.
        {
            "Sid": "ModulesAthenaTable",
            "Effect": "Allow",
            "Action": ["glue:GetDatabase", "glue:GetTable"],
            "Resource": [
                {"!Sub": ACCOUNT_ARN.format("glue") + ":catalog"},
                {"!Sub": ACCOUNT_ARN.format("glue") + ":database/${AnalyticsDatabase}"},
                {"!Sub": ACCOUNT_ARN.format("glue") + ":table/${AnalyticsDatabase}/requests"},
            ],
        },
        {
            "Sid": "ModulesAthenaResults",
            "Effect": "Allow",
            "Action": ["s3:GetObject", "s3:PutObject"],
            "Resource": {"!Sub": BUCKET + "/athena-results/*"},
        },
        {
            "Sid": "ModulesAthenaBucketLocation",
            "Effect": "Allow",
            "Action": "s3:GetBucketLocation",
            "Resource": {"!GetAtt": "AnalyticsLogBucket.Arn"},
        },
    ]


def test_athena_reads_the_scrambled_archive_only():
    res = INFRA["Resources"]
    database = res["AnalyticsDatabase"]["Properties"]["DatabaseInput"]["Name"]
    assert database == {"!Sub": ["${P}_analytics", {"P": {"!Join": ["_", {"!Split": ["-", {"!Ref": "ResourcePrefix"}]}]}}]}
    [table] = [r for r in res.values() if r["Type"] == "AWS::Glue::Table"]
    assert table["Properties"]["DatabaseName"] == {"!Ref": "AnalyticsDatabase"}
    table = table["Properties"]["TableInput"]
    archive = "s3://${AnalyticsLogBucket}/archive/scrambled-ips/v1/"
    assert table["StorageDescriptor"]["Location"] == {"!Sub": archive}
    assert table["Parameters"]["storage.location.template"] == {"!Sub": archive + "${!month}/"}
    assert [k["Name"] for k in table["PartitionKeys"]] == ["month"]


def test_workgroup_settings_cannot_be_overridden_and_cap_a_query():
    props = INFRA["Resources"]["AnalyticsWorkGroup"]["Properties"]
    assert props["Name"] == {"!Sub": "${ResourcePrefix}-analytics"}
    conf = props["WorkGroupConfiguration"]
    assert conf["EnforceWorkGroupConfiguration"] is True
    assert conf["BytesScannedCutoffPerQuery"] == 1024**3
    assert conf["ResultConfiguration"] == {
        "OutputLocation": {"!Sub": "s3://${AnalyticsLogBucket}/athena-results/"},
        "ExpectedBucketOwner": {"!Ref": "AWS::AccountId"},
        "EncryptionConfiguration": {"EncryptionOption": "SSE_S3"},
    }


def test_every_new_role_takes_the_permissions_boundary():
    boundary = {"!If": ["HasPermissionsBoundary", {"!Ref": "PermissionsBoundaryArn"}, {"!Ref": "AWS::NoValue"}]}
    for tpl in (INFRA, API):
        assert tpl["Parameters"]["PermissionsBoundaryArn"]["Default"] == ""
        roles = [r for r in tpl["Resources"].values() if r["Type"] == "AWS::IAM::Role"]
        assert roles
        for r in roles:
            assert r["Properties"]["PermissionsBoundary"] == boundary


def test_api_role_reads_rollups_reports_and_trends_and_writes_its_own_log_group_only():
    res = API["Resources"]
    role = res["AnalyticsApiRole"]["Properties"]
    assert role["RoleName"] == {"!Sub": "${ResourcePrefix}-analytics-api"}
    [policy] = role["Policies"]
    assert policy["PolicyDocument"]["Statement"] == [
        {
            "Effect": "Allow",
            "Action": "s3:GetObject",
            "Resource": [
                {"!Sub": "arn:${AWS::Partition}:s3:::${ResourcePrefix}-analytics-logs/rollups/*"},
                {"!Sub": "arn:${AWS::Partition}:s3:::${ResourcePrefix}-analytics-logs/reports/*"},
                {"!Sub": "arn:${AWS::Partition}:s3:::${ResourcePrefix}-analytics-logs/trends/*"},
            ],
        },
        {
            "Effect": "Allow",
            "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
            "Resource": {"!Sub": "${AnalyticsApiLogGroup.Arn}"},
        },
    ]
    fn = res["AnalyticsApiFunction"]["Properties"]
    assert fn["FunctionName"] == {"!Sub": "${ResourcePrefix}-analytics-api"}
    assert fn["Role"] == {"!GetAtt": "AnalyticsApiRole.Arn"}
    assert "Policies" not in fn
    log_group = res["AnalyticsApiLogGroup"]["Properties"]
    assert log_group["LogGroupName"] == {"!Sub": "/aws/lambda/${ResourcePrefix}-analytics-api"}
    assert log_group["RetentionInDays"] > 0


def test_api_is_reachable_only_on_its_own_host_under_the_apex():
    api = API["Resources"]["AnalyticsHttpApi"]["Properties"]
    assert api["DisableExecuteApiEndpoint"] is True
    assert api["Domain"]["DomainName"] == {"!Ref": "ApiDomainName"}
    assert "CorsConfiguration" not in api  # the function decides CORS
    events = API["Resources"]["AnalyticsApiFunction"]["Properties"]["Events"]
    assert sorted((e["Properties"]["Path"], e["Properties"]["Method"]) for e in events.values()) == [
        ("/reports/{file}", "GET"), ("/reports/{file}", "OPTIONS"),
        ("/rollups/{file}", "GET"), ("/rollups/{file}", "OPTIONS"),
        ("/trends/{file}", "GET"), ("/trends/{file}", "OPTIONS"),
    ]
