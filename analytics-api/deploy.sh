#!/usr/bin/env bash
# =============================================================================
# deploy.sh — the site analytics API (docs/SITE-ANALYTICS.md)
# =============================================================================
#
# Deploys analytics-api/template.yaml: one Lambda (<prefix>-analytics-api)
# behind an HTTP API on its own host, analytics-api.<apex>, that serves the
# rollups to editors with push access to the site repository.
#
# Prerequisites: AWS CLI v2, AWS SAM CLI, and the site's analytics stack
# (infrastructure/analytics/deploy.sh), whose bucket this API reads.
#
# Usage:
#   GITHUB_REPO=example.com APEX_DOMAIN=example.com ADMIN_DOMAIN=admin.example.com \
#     bash analytics-api/deploy.sh [--role-arn <arn>]
#
# Settings (environment):
#   GITHUB_ORG (default Adam-S-Daniel), GITHUB_REPO, APEX_DOMAIN — required
#   RESOURCE_PREFIX   default: the apex with dots as hyphens
#   ADMIN_DOMAIN      the site's admin host (#517). Set: CORS allows only
#                     https://<ADMIN_DOMAIN>. Unset: only https://<apex>.
#   API_DOMAIN        default analytics-api.<apex>
#   HOSTED_ZONE_ID    default: looked up for the apex (read-only)
#   ANALYTICS_API_STACK_NAME  default <prefix>-analytics-api
#   SAM_S3_BUCKET     default <prefix>-cfn-artifacts (the bootstrap stack's)
#   PERMISSIONS_BOUNDARY_ARN  boundary for the function's role
#   CFN_SERVICE_ROLE_ARN      CloudFormation service role; --role-arn wins.
#                             Passed to `--role-arn` only when set.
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
ADMIN_DOMAIN="${ADMIN_DOMAIN:-}"
API_DOMAIN="${API_DOMAIN:-analytics-api.${APEX_DOMAIN}}"
HOSTED_ZONE_ID="${HOSTED_ZONE_ID:-}"
ANALYTICS_API_STACK_NAME="${ANALYTICS_API_STACK_NAME:-${RESOURCE_PREFIX}-analytics-api}"
SAM_S3_BUCKET="${SAM_S3_BUCKET:-${RESOURCE_PREFIX}-cfn-artifacts}"
AWS_REGION="${AWS_REGION:-us-east-1}"
PERMISSIONS_BOUNDARY_ARN="${PERMISSIONS_BOUNDARY_ARN:-}"
CFN_ROLE_ARN="${ROLE_ARN_FLAG:-${CFN_SERVICE_ROLE_ARN:-}}"

info() { echo "[INFO]  $*"; }
error() { echo "[ERROR] $*" >&2; exit 1; }

command -v aws >/dev/null 2>&1 || error "AWS CLI not found."
command -v sam >/dev/null 2>&1 || error "AWS SAM CLI not found."

ARN_RE='^arn:aws[a-z-]*:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+$'
if [[ -n "$CFN_ROLE_ARN" && ! "$CFN_ROLE_ARN" =~ $ARN_RE ]]; then
  error "The CloudFormation service role is not an IAM role ARN; nothing was deployed."
fi
# The admin CSP allows connect-src https://*.<apex>; a host elsewhere would be
# blocked in the browser even though the deploy succeeds.
[[ "$API_DOMAIN" == *".${APEX_DOMAIN}" ]] \
  || error "API_DOMAIN must be a host under ${APEX_DOMAIN} (the admin CSP allows only those); nothing was deployed."

if [[ -n "$ADMIN_DOMAIN" ]]; then
  ALLOWED_ORIGINS="https://${ADMIN_DOMAIN}"
else
  ALLOWED_ORIGINS="https://${APEX_DOMAIN}"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# The stamp the nightly check compares (docs/SITE-ANALYTICS.md, "Keeping the
# stacks current"): a digest of the files this stack is built from, and the
# platform release they came from. A hand deploy stamps the stack the same
# way the Analytics stacks workflow does.
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
command -v python3 >/dev/null 2>&1 || error "python3 not found (it computes the template digest)."
TEMPLATE_DIGEST="$(PYTHONPATH="$REPO_ROOT/scripts" python3 -P -m analytics_stacks.digest --root "$REPO_ROOT" api)" \
  || error "Could not compute the template digest; nothing was deployed."
[[ "$TEMPLATE_DIGEST" =~ ^[0-9a-f]{64}$ ]] || error "The template digest is malformed; nothing was deployed."

if [[ -z "$HOSTED_ZONE_ID" ]]; then
  info "Looking up the Route 53 hosted zone for ${APEX_DOMAIN}…"
  HOSTED_ZONE_ID="$(aws route53 list-hosted-zones-by-name --dns-name "$APEX_DOMAIN" \
    --query "HostedZones[?Name=='${APEX_DOMAIN}.'].Id" --output text | sed 's|/hostedzone/||')"
  [[ "$HOSTED_ZONE_ID" =~ ^Z[A-Z0-9]+$ ]] || error "No hosted zone found for ${APEX_DOMAIN}; set HOSTED_ZONE_ID."
fi

if ! RELEASE="$(git -C "$SCRIPT_DIR" describe --tags --exact-match HEAD 2>/dev/null)"; then
  RELEASE="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || RELEASE="unknown"
fi
[[ "$RELEASE" =~ ^[A-Za-z0-9._/+-]{1,100}$ ]] || RELEASE="unknown"

info "Building…"
sam build --template-file template.yaml --region "$AWS_REGION"

ROLE_ARGS=()
if [[ -n "$CFN_ROLE_ARN" ]]; then
  ROLE_ARGS=(--role-arn "$CFN_ROLE_ARN")
  info "Deploying through the CloudFormation service role"
fi

# --role-arn goes before --parameter-overrides, which takes every word after it.
DEPLOY_ARGS=(
  "${ROLE_ARGS[@]}"
  --template-file .aws-sam/build/template.yaml
  --stack-name "$ANALYTICS_API_STACK_NAME"
  --region "$AWS_REGION"
  --s3-bucket "$SAM_S3_BUCKET"
  --capabilities CAPABILITY_NAMED_IAM
  --no-confirm-changeset
  --no-fail-on-empty-changeset
  --parameter-overrides
  "ResourcePrefix=${RESOURCE_PREFIX}"
  "GitHubRepository=${GITHUB_ORG}/${GITHUB_REPO}"
  "AllowedOrigins=${ALLOWED_ORIGINS}"
  "ApiDomainName=${API_DOMAIN}"
  "HostedZoneId=${HOSTED_ZONE_ID}"
  "PermissionsBoundaryArn=${PERMISSIONS_BOUNDARY_ARN}"
  "PlatformRelease=${RELEASE}"
  "TemplateDigest=${TEMPLATE_DIGEST}"
)
info "Deploying stack ${ANALYTICS_API_STACK_NAME} to ${AWS_REGION} (platform ${RELEASE}, origins ${ALLOWED_ORIGINS})"
sam deploy "${DEPLOY_ARGS[@]}"

info "Done. Set this in the site's _config.yml, then deploy the site:"
info "  cms:"
info "    analytics:"
info "      api_url: https://${API_DOMAIN}"
