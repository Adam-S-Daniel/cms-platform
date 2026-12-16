#!/usr/bin/env bash
# =============================================================================
# deploy.sh — opt-in visitor analytics infrastructure for a platform site
# =============================================================================
#
# Creates (template.yaml, docs/SITE-ANALYTICS.md):
#   1. a private log bucket, <prefix>-analytics-logs (logs/ raw, 90 days;
#      rollups/ aggregates)
#   2. CloudFront standard logging v2 on the PRODUCTION distribution, as JSON
#   3. the rollup workflow's GitHub OIDC role, <prefix>-analytics-rollup
#
# Prerequisites: AWS CLI v2; the site's bootstrap stack (it supplies the
# production distribution id); a GitHub OIDC provider in the account.
#
# Usage:
#   GITHUB_REPO=example.com APEX_DOMAIN=example.com \
#     bash infrastructure/analytics/deploy.sh [--role-arn <arn>]
#
# CloudFormation service role (AWS access strategy): set CFN_SERVICE_ROLE_ARN
# or pass --role-arn; the flag wins. Either is handed to `--role-arn`, so
# CloudFormation, not the caller, creates the resources. Unset, the stack is
# deployed with the caller's own credentials.
# PERMISSIONS_BOUNDARY_ARN: the managed policy every role in the stack carries
# as its boundary (that service role creates roles only with it).
#
# Stack name: ANALYTICS_STACK_NAME, default <prefix>-analytics. The
# production distribution id comes from PRODUCTION_DISTRIBUTION_ID or, unset,
# from the bootstrap stack's outputs (BOOTSTRAP_STACK_NAME, default
# <prefix>-bootstrap; a read-only describe-stacks).
#
# Idempotent — safe to re-run.
# =============================================================================

set -euo pipefail

ROLE_ARN_FLAG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --role-arn)
      [[ $# -ge 2 && -n "$2" ]] || { echo "[ERROR] --role-arn needs a value" >&2; exit 1; }
      ROLE_ARN_FLAG="$2"; shift 2 ;;
    --role-arn=*) ROLE_ARN_FLAG="${1#--role-arn=}"; shift ;;
    *) echo "[ERROR] unknown argument: $1 (only --role-arn <arn> is accepted)" >&2; exit 1 ;;
  esac
done

GITHUB_ORG="${GITHUB_ORG:-Adam-S-Daniel}"
GITHUB_REPO="${GITHUB_REPO:?set GITHUB_REPO, e.g. example.com}"
APEX_DOMAIN="${APEX_DOMAIN:?set APEX_DOMAIN, e.g. example.com}"
RESOURCE_PREFIX="${RESOURCE_PREFIX:-$(printf '%s' "$APEX_DOMAIN" | tr '.' '-')}"
ANALYTICS_STACK_NAME="${ANALYTICS_STACK_NAME:-${RESOURCE_PREFIX}-analytics}"
BOOTSTRAP_STACK_NAME="${BOOTSTRAP_STACK_NAME:-${RESOURCE_PREFIX}-bootstrap}"
AWS_REGION="${AWS_REGION:-us-east-1}"
PERMISSIONS_BOUNDARY_ARN="${PERMISSIONS_BOUNDARY_ARN:-}"
CFN_ROLE_ARN="${ROLE_ARN_FLAG:-${CFN_SERVICE_ROLE_ARN:-}}"
PRODUCTION_DISTRIBUTION_ID="${PRODUCTION_DISTRIBUTION_ID:-}"

info() { echo "[INFO]  $*"; }
error() { echo "[ERROR] $*" >&2; exit 1; }

command -v aws >/dev/null 2>&1 || error "AWS CLI not found."

ARN_RE='^arn:aws[a-z-]*:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+$'
if [[ -n "$CFN_ROLE_ARN" && ! "$CFN_ROLE_ARN" =~ $ARN_RE ]]; then
  error "The CloudFormation service role is not an IAM role ARN; nothing was deployed."
fi

# CloudFront's logging API lives in us-east-1 (template.yaml cites the docs).
[[ "$AWS_REGION" == "us-east-1" ]] || error "AWS_REGION must be us-east-1 for CloudFront logging; nothing was deployed."

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# The stamp the nightly check compares (docs/SITE-ANALYTICS.md, "Keeping the
# stacks current"): a digest of the files this stack is built from, and the
# platform release they came from. A hand deploy stamps the stack the same
# way the Analytics stacks workflow does.
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
command -v python3 >/dev/null 2>&1 || error "python3 not found (it computes the template digest)."
TEMPLATE_DIGEST="$(PYTHONPATH="$REPO_ROOT/scripts" python3 -P -m analytics_stacks.digest --root "$REPO_ROOT" infrastructure)" \
  || error "Could not compute the template digest; nothing was deployed."
[[ "$TEMPLATE_DIGEST" =~ ^[0-9a-f]{64}$ ]] || error "The template digest is malformed; nothing was deployed."

if ! RELEASE="$(git -C "$SCRIPT_DIR" describe --tags --exact-match HEAD 2>/dev/null)"; then
  RELEASE="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || RELEASE="unknown"
fi
[[ "$RELEASE" =~ ^[A-Za-z0-9._/+-]{1,100}$ ]] || RELEASE="unknown"

if [[ -z "$PRODUCTION_DISTRIBUTION_ID" ]]; then
  info "Reading the production distribution id from stack ${BOOTSTRAP_STACK_NAME}…"
  # Never echo the CLI's error: it can carry an ARN (account id).
  PRODUCTION_DISTRIBUTION_ID="$(aws cloudformation describe-stacks \
    --stack-name "$BOOTSTRAP_STACK_NAME" --region "$AWS_REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='ProductionDistributionId'].OutputValue" \
    --output text 2>/dev/null)" \
    || error "Could not read stack ${BOOTSTRAP_STACK_NAME}; set PRODUCTION_DISTRIBUTION_ID or BOOTSTRAP_STACK_NAME. Nothing was deployed."
  PRODUCTION_DISTRIBUTION_ID="${PRODUCTION_DISTRIBUTION_ID//[[:space:]]/}"
fi
[[ "$PRODUCTION_DISTRIBUTION_ID" =~ ^[A-Z0-9]+$ ]] \
  || error "No usable production distribution id; set PRODUCTION_DISTRIBUTION_ID. Nothing was deployed."

ROLE_ARGS=()
if [[ -n "$CFN_ROLE_ARN" ]]; then
  ROLE_ARGS=(--role-arn "$CFN_ROLE_ARN")
  info "Deploying through the CloudFormation service role"
fi

info "Deploying stack ${ANALYTICS_STACK_NAME} to ${AWS_REGION} (platform ${RELEASE})"
aws cloudformation deploy \
  --template-file template.yaml \
  --stack-name "$ANALYTICS_STACK_NAME" \
  --region "$AWS_REGION" \
  --capabilities CAPABILITY_NAMED_IAM \
  --no-fail-on-empty-changeset \
  "${ROLE_ARGS[@]}" \
  --parameter-overrides \
  "GitHubOrg=${GITHUB_ORG}" \
  "GitHubRepo=${GITHUB_REPO}" \
  "ResourcePrefix=${RESOURCE_PREFIX}" \
  "ProductionDistributionId=${PRODUCTION_DISTRIBUTION_ID}" \
  "PermissionsBoundaryArn=${PERMISSIONS_BOUNDARY_ARN}" \
  "PlatformRelease=${RELEASE}" \
  "TemplateDigest=${TEMPLATE_DIGEST}"

info "Done. Next (docs/SITE-ANALYTICS.md, Rollout):"
info "  - repository secret ANALYTICS_ROLLUP_ROLE_ARN = the stack's AnalyticsRollupRoleArn output"
info "  - repository variable ANALYTICS_BUCKET = ${RESOURCE_PREFIX}-analytics-logs"
info "  - deploy analytics-api/deploy.sh, then set cms.analytics.api_url in _config.yml"
