"""Read which optional analytics modules a site turned on.

    PYTHONPATH=.cms-platform/scripts python3 -m analytics_modules.config _config.yml

Prints one `<kind>=<implementation>` line per kind in KINDS, the value empty
when the kind is not turned on, for the workflow to append to
$GITHUB_OUTPUT. Only names from KINDS are ever printed, so nothing else from
the file reaches the job.

`cms.analytics.modules` is optional; left out (or empty) means no modules.
Anything else that is not a mapping of known kinds to known implementation
names is refused with exit 1 and a message built from KINDS: a typo must not
silently turn a module off. So is a module whose REQUIRES entry is not turned
on beside it.
"""

from __future__ import annotations

import sys

import yaml

from analytics_modules import KINDS, REQUIRES


class ConfigError(ValueError):
    pass


def _accepted(kind: str) -> str:
    return ", ".join(sorted(KINDS[kind]))


def _shown(value: object) -> str:
    text = repr(value)
    return text if len(text) <= 40 else text[:37] + "..."


def read(text: str) -> dict[str, str]:
    """{kind: implementation or ""} for every kind in KINDS."""
    chosen = {kind: "" for kind in KINDS}
    cfg = yaml.safe_load(text) or {}
    cms = cfg.get("cms") if isinstance(cfg, dict) else None
    analytics = cms.get("analytics") if isinstance(cms, dict) else None
    if not isinstance(analytics, dict):
        return chosen  # analytics is off; the rollup job says so
    modules = analytics.get("modules")
    if modules is None:
        return chosen
    if not isinstance(modules, dict):
        raise ConfigError(
            "cms.analytics.modules must be a mapping of kind to implementation "
            f"(kinds: {', '.join(KINDS)}); got {_shown(modules)}"
        )
    for kind, value in modules.items():
        if kind not in KINDS:
            raise ConfigError(
                f"cms.analytics.modules has an unknown kind {_shown(kind)}; the kinds are: {', '.join(KINDS)}"
            )
        if value is None:
            continue  # `report:` with nothing after it: the same as leaving it out
        # A YAML 1.1 boolean (`off`, `no`) or a number is not a name.
        if not isinstance(value, str) or value not in KINDS[kind]:
            raise ConfigError(
                f"cms.analytics.modules.{kind} must be one of: {_accepted(kind)} "
                f"(or left out to turn it off); got {_shown(value)}"
            )
        chosen[kind] = value
    for (kind, value), (needed_kind, needed) in REQUIRES.items():
        if chosen[kind] == value and chosen[needed_kind] != needed:
            raise ConfigError(
                f"cms.analytics.modules.{kind}: {value} needs {needed_kind}: {needed}, which is not turned on"
            )
    return chosen


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: python3 -m analytics_modules.config <_config.yml>", file=sys.stderr)
        return 2
    try:
        with open(argv[0], encoding="utf-8") as fh:
            chosen = read(fh.read())
    except (OSError, yaml.YAMLError) as err:
        print(f"analytics-modules: cannot read the site config ({type(err).__name__})", file=sys.stderr)
        return 1
    except ConfigError as err:
        print(f"analytics-modules: {err}", file=sys.stderr)
        return 1
    for kind, implementation in chosen.items():
        print(f"{kind}={implementation}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
