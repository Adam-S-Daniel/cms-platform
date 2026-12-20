"""Keep a site's two analytics stacks current (docs/SITE-ANALYTICS.md,
"Keeping the stacks current"; cms-platform#1331).

A platform release can carry analytics scripts that need a newer
`<prefix>-analytics` or `<prefix>-analytics-api` stack than the one deployed.
Each stack is stamped with a digest of the files it was built from
(`TemplateDigest`, digest.py). check.py compares that stamp with the digest of
the platform commit a reusable runs at; deploy.py brings a stale stack up to
date through change sets, unattended only when every change is routine
(changeset.py).

The modules never print an ARN, a physical resource id or the account id:
site repositories are public.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Stack:
    key: str  # "infrastructure", "api", "bootstrap", "oauth-proxy" or "rum"
    suffix: str  # stack name = <prefix><suffix>
    folder: str  # the stack's code folder, repo-relative
    template: str  # repo-relative template path
    files: tuple[str, ...]  # what the digest covers, repo-relative
    # Parameters that name the GitHub identity, prefix or host the stack serves
    # (check.expected_identity says what each must equal).
    identity: tuple[str, ...]
    # Never deployed by GitHub: a person runs the stack's deploy.sh by hand.
    by_hand: bool = False
    # Files in `folder` that never reach AWS. Anything else there that is not a
    # test must be in `files` (tests/test_as_digest.py fails otherwise).
    not_deployed: frozenset[str] = frozenset({"deploy.sh"})

    def name(self, prefix: str) -> str:
        return f"{prefix}{self.suffix}"


INFRASTRUCTURE = Stack(
    key="infrastructure",
    suffix="-analytics",
    folder="infrastructure/analytics",
    template="infrastructure/analytics/template.yaml",
    files=("infrastructure/analytics/template.yaml",),
    identity=("GitHubOrg", "GitHubRepo", "ResourcePrefix"),
)
API = Stack(
    key="api",
    suffix="-analytics-api",
    folder="analytics-api",
    template="analytics-api/template.yaml",
    files=("analytics-api/lambda.py", "analytics-api/template.yaml"),
    identity=("GitHubRepository", "ResourcePrefix"),
)
# The three stacks a person deploys by hand (cms-platform#1343): the daily
# site stacks check reads them, no GitHub workflow changes them.
BOOTSTRAP = Stack(
    key="bootstrap",
    suffix="-bootstrap",
    folder="infrastructure/bootstrap",
    template="infrastructure/bootstrap/template.yaml",
    files=("infrastructure/bootstrap/template.yaml",),
    identity=("GitHubOrg", "GitHubRepo", "ResourcePrefix", "ProductionDomainName"),
    by_hand=True,
    not_deployed=frozenset({"deploy.sh", "deploy.sh.delegating", "minify-template.rb"}),
)
OAUTH_PROXY = Stack(
    key="oauth-proxy",
    suffix="-oauth-proxy",
    folder="oauth-proxy",
    template="oauth-proxy/template.yaml",
    files=("oauth-proxy/lambda.py", "oauth-proxy/template.yaml"),
    identity=("SiteApex", "FunctionName"),
    by_hand=True,
    not_deployed=frozenset({"deploy.sh", "deploy.sh.delegating", "github-app-manifest.json"}),
)
RUM = Stack(
    key="rum",
    suffix="-rum",
    folder="infrastructure/rum",
    template="infrastructure/rum/template.yaml",
    files=("infrastructure/rum/template.yaml",),
    identity=("AppMonitorName", "Domain"),
    by_hand=True,
)
# Deploy order: the API reads the bucket the infrastructure stack owns. These
# two are the ones the GitHub deploy and the rollup gate handle.
STACKS: tuple[Stack, ...] = (INFRASTRUCTURE, API)
# Every stack the daily site stacks check reads. The infrastructure stack
# reads the bootstrap stack's distribution id, so bootstrap goes first.
ALL_STACKS: tuple[Stack, ...] = (BOOTSTRAP, OAUTH_PROXY, RUM, INFRASTRUCTURE, API)

# The two parameters a deploy sets; every other one keeps its previous value.
DIGEST_PARAMETER = "TemplateDigest"
RELEASE_PARAMETER = "PlatformRelease"

# Fixed names from aws-estate's infrastructure/site-deploy-bootstrap.yml.
# The shared role and boundary are being retired (cms-platform#1343): each
# site now has its own, `cfn-site-<prefix>` and `boundary-site-<prefix>`, and
# the RUM guest role has `boundary-rum-guest-<prefix>`.
SERVICE_ROLE_NAME = "cfn-site-stacks"
BOUNDARY_NAME = "boundary-site-stacks"
SITE_ROLE_PREFIX = "cfn-site-"
SITE_BOUNDARY_PREFIX = "boundary-site-"
RUM_BOUNDARY_PREFIX = "boundary-rum-guest-"


def site_role(prefix: str) -> str:
    return f"{SITE_ROLE_PREFIX}{prefix}"


def site_boundary(prefix: str) -> str:
    return f"{SITE_BOUNDARY_PREFIX}{prefix}"


def rum_boundary(prefix: str) -> str:
    return f"{RUM_BOUNDARY_PREFIX}{prefix}"
