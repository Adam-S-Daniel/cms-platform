"""Each analytics template takes the two stamps, and each stamp lands on a
resource property: a change set that changes only parameters counts as
"no changes" and would never write the stamp."""

from __future__ import annotations

from pathlib import Path

from analytics_stacks import API, INFRASTRUCTURE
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
