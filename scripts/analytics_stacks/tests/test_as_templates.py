"""Each analytics template takes the two stamps, and each stamp lands on a
resource property: a change set that changes only parameters counts as
"no changes" and would never write the stamp."""

from __future__ import annotations

from pathlib import Path

from analytics_stacks import API, INFRASTRUCTURE, STACKS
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
