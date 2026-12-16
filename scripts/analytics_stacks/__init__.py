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
    key: str  # "infrastructure" or "api"
    suffix: str  # stack name = <prefix><suffix>
    folder: str  # the stack's code folder, repo-relative
    template: str  # repo-relative template path
    files: tuple[str, ...]  # what the digest covers, repo-relative
    # Parameters that name the GitHub identity and prefix the stack serves.
    identity: tuple[str, ...]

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
# Deploy order: the API reads the bucket the infrastructure stack owns.
STACKS: tuple[Stack, ...] = (INFRASTRUCTURE, API)

# Files in a stack's code folder that never reach AWS. Anything else there
# that is not a test must be in the stack's `files`
# (tests/test_as_digest.py fails otherwise).
NOT_DEPLOYED = frozenset({"deploy.sh"})

# The two parameters a deploy sets; every other one keeps its previous value.
DIGEST_PARAMETER = "TemplateDigest"
RELEASE_PARAMETER = "PlatformRelease"

# Fixed names from aws-estate's infrastructure/site-deploy-bootstrap.yml.
SERVICE_ROLE_NAME = "cfn-site-stacks"
BOUNDARY_NAME = "boundary-site-stacks"
