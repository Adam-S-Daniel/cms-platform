"""Each analytics template takes the two stamps, and each stamp lands on a
resource property: a change set that changes only parameters counts as
"no changes" and would never write the stamp."""

from __future__ import annotations

from pathlib import Path

from analytics_stacks import ALL_STACKS, API, BOOTSTRAP, INFRASTRUCTURE, OAUTH_PROXY, RUM, STACKS
from analytics_stacks.changeset import DEPENDENT, ROUTINE, SAM_BUILT
from analytics_stacks.deploy import _CfnLoader

import yaml

ROOT = Path(__file__).resolve().parents[3]


def load(stack) -> dict:
    return yaml.load((ROOT / stack.template).read_text(), Loader=_CfnLoader)  # noqa: S506


def test_both_templates_take_the_stamps_with_safe_defaults() -> None:
    for stack in (INFRASTRUCTURE, API):
        params = load(stack)["Parameters"]
        assert params["TemplateDigest"]["Default"] == ""
        assert params["TemplateDigest"]["AllowedPattern"] == "^$|^[0-9a-f]{64}$"
        assert "Default" in params["PlatformRelease"]


def test_infrastructure_stamps_land_on_the_rollup_role_description() -> None:
    role = load(INFRASTRUCTURE)["Resources"]["AnalyticsRollupRole"]["Properties"]
    desc = role["Description"]["Sub"]
    assert "${PlatformRelease}" in desc and "${TemplateDigest}" in desc


def test_api_stamps_land_on_the_function_environment() -> None:
    env = load(API)["Resources"]["AnalyticsApiFunction"]["Properties"]["Environment"]["Variables"]
    assert env["TEMPLATE_DIGEST"] == {"Ref": "TemplateDigest"}
    assert env["PLATFORM_RELEASE"] == {"Ref": "PlatformRelease"}


def test_templates_fit_an_inline_template_body() -> None:
    # The deploy passes --template-body, limited to 51,200 bytes; the API's
    # packaged copy adds only a code location.
    for stack in (INFRASTRUCTURE, API):
        assert (ROOT / stack.template).stat().st_size < 45_000


# SAM writes AWS::Serverless::Function; the change set lists what it expands to.
EXPANDS_TO = {"AWS::Serverless::Function": "AWS::Lambda::Function"}


def test_every_routine_entry_names_a_resource_of_that_type_in_its_stack() -> None:
    """A renamed or retyped resource would silently drop off the list (and
    wait for approval); a stale entry could later match a new resource."""
    by_key = {s.key: s for s in STACKS}
    for (key, logical), (rtype, _) in ROUTINE.items():
        resource = load(by_key[key])["Resources"][logical]
        assert EXPANDS_TO.get(resource["Type"], resource["Type"]) == rtype, (key, logical)
    assert set(DEPENDENT) | SAM_BUILT <= set(by_key)


# The three stacks a person deploys by hand carry the same stamps
# (cms-platform#1343), each on a resource property.
def test_hand_deployed_templates_take_the_stamps_with_safe_defaults() -> None:
    for stack in (BOOTSTRAP, RUM, OAUTH_PROXY):
        params = load(stack)["Parameters"]
        assert params["TemplateDigest"]["Default"] == "", stack.key
        assert params["TemplateDigest"]["AllowedPattern"] == "^$|^[0-9a-f]{64}$", stack.key
    for stack in (BOOTSTRAP, RUM):
        release = load(stack)["Parameters"]["PlatformRelease"]
        assert release["Default"] == "" and release["AllowedPattern"] == "^$|^[A-Za-z0-9._/+-]{1,100}$", stack.key
    # The oauth-proxy's release parameter predates the stamp and keeps its default.
    assert load(OAUTH_PROXY)["Parameters"]["PlatformRelease"]["Default"] == "unknown"


def test_bootstrap_stamps_land_on_the_production_deploy_role_description() -> None:
    desc = load(BOOTSTRAP)["Resources"]["GitHubActionsRole"]["Properties"]["Description"]["Sub"]
    assert "${PlatformRelease}" in desc and "${TemplateDigest}" in desc
    # IAM's role Description: up to 1000 characters of letters, marks, spaces,
    # symbols, numbers and punctuation, with every substitution at its longest.
    longest = desc.replace("${PlatformRelease}", "x" * 100).replace("${TemplateDigest}", "0" * 64)
    assert len(longest) <= 1000 and longest.isprintable() and longest.isascii()


def test_rum_stamps_land_on_the_guest_role_description() -> None:
    desc = load(RUM)["Resources"]["RumGuestRole"]["Properties"]["Description"]["Sub"]
    assert "${PlatformRelease}" in desc and "${TemplateDigest}" in desc
    longest = desc.replace("${PlatformRelease}", "x" * 100).replace("${TemplateDigest}", "0" * 64)
    assert len(longest) <= 1000 and longest.isprintable() and longest.isascii()


def test_oauth_proxy_stamps_land_on_the_function_environment() -> None:
    env = load(OAUTH_PROXY)["Globals"]["Function"]["Environment"]["Variables"]
    assert env["TEMPLATE_DIGEST"] == {"Ref": "TemplateDigest"}
    assert env["PLATFORM_RELEASE"] == {"Ref": "PlatformRelease"}


def test_every_identity_parameter_a_check_compares_exists_in_its_template() -> None:
    for stack in ALL_STACKS:
        params = load(stack)["Parameters"]
        for key in stack.identity:
            assert key in params, (stack.key, key)
        assert "PermissionsBoundaryArn" in params, stack.key
