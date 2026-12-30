#!/usr/bin/env bash
# =============================================================================
# deploy.sh — Bootstrap AWS account for a platform site's CI/CD
# =============================================================================
#
# One-time setup that creates:
#   1. S3 bucket for CloudFormation/SAM deployment artifacts
#   2. GitHub OIDC identity provider in AWS IAM
#   3. IAM roles for GitHub Actions, production and preview (assumed via
#      OIDC — no long-lived keys)
#
# Prerequisites:
#   • AWS CLI v2  (aws --version)
#   • AWS credentials configured (aws configure or IAM role)
#   • Ruby (its standard-library YAML parser minifies the template) and python3
#
# Usage:
#   bash infrastructure/bootstrap/deploy.sh
#
# If a GitHub OIDC provider already exists in this account:
#   CREATE_OIDC_PROVIDER=false bash infrastructure/bootstrap/deploy.sh
#
# Keep-the-deployed-value rule (cms-platform#1343): for HSTS_MAX_AGE_SECONDS,
# HSTS_SCOPE, CREATE_APEX_DNS_RECORDS, CREATE_OIDC_PROVIDER, GITHUB_ORG,
# MEDIA_ARCHIVE_UPLOADER and ADMIN_DOMAIN an explicit value always wins; UNSET keeps the deployed stack's
# value (a redeploy that forgets one never removes a live apex's DNS records or
# its admin host, or flips an HSTS policy); only a stack that does not exist
# yet (or has no such parameter) gets the default (HSTS 31536000 and
# this-host-only, CREATE_APEX_DNS_RECORDS=false, CREATE_OIDC_PROVIDER=true,
# GITHUB_ORG=Adam-S-Daniel, MEDIA_ARCHIVE_UPLOADER=false, no admin host). A stack that cannot be read stops
# the deploy before anything is changed. ADMIN_DOMAIN tells SET-BUT-EMPTY (an
# explicit removal, the rollback `ADMIN_DOMAIN= bash infrastructure/bootstrap/deploy.sh`)
# from UNSET (keep); for the other six an empty value counts as unset.
#
# Stamps: the script passes TemplateDigest (analytics_stacks.digest over
# template.yaml) and PlatformRelease (this checkout's release tag, else its
# commit) so the daily site stacks check can tell a current stack from a stale
# one. A digest that cannot be computed stops the deploy before any AWS call.
#
# Stack name: BOOTSTRAP_STACK_NAME, default <prefix>-bootstrap. STACK_NAME is
# NOT read as this stack's name: site-params.env exports it for the OAuth proxy
# stack, and a bootstrap stack created under that name would be all Add
# actions, which the destructive-change guard cannot catch. A STACK_NAME equal
# to site-params.env's (SITE_PARAMS_FILE, else ./infrastructure/site-params.env)
# is ignored; one equal to <prefix>-bootstrap is accepted; any other value stops
# the script before any AWS call. It also refuses a bootstrap stack name equal
# to site-params.env's STACK_NAME.
#
# Template size: template.yaml is over the AWS CLI's 51,200-byte inline limit
# as written, because of its comments. The script deploys a minified copy
# (minify-template.rb: a real YAML parse and re-emit that keeps every tag and
# value) and stops, before any AWS call, if that copy is still over the limit.
#
# Destructive-change guard: the script creates a change set instead of
# deploying directly, prints every resource action, and refuses to execute it
# when any resource would be removed or replaced, unless the operator sets
#   ALLOW_DESTRUCTIVE_CHANGES=1 bash infrastructure/bootstrap/deploy.sh
# A refused change set is left in place for review; nothing is changed.
#
# Creating a stack is refused the same way unless the operator sets
#   ALLOW_STACK_CREATE=1 bash infrastructure/bootstrap/deploy.sh
# because a create is all Add actions and a mistyped stack name would pass.
# An update of an existing stack needs no flag.
#
# Admin CSP mode: an explicit ADMIN_CSP_MODE (enforce or report-only) always
# wins. Unset, the script keeps the AdminCspMode the deployed stack already
# has, so a redeploy without it never puts an enforcing site back on
# report-only; only a new stack, or one deployed before the parameter existed,
# gets report-only. Back out of enforcement with
#   ADMIN_CSP_MODE=report-only bash infrastructure/bootstrap/deploy.sh
#
# Public CSP (cms-platform#1067): PUBLIC_CSP_MODE works the same way for the
# public pages' policy. PUBLIC_CSP_CONNECT_SRC (extra connect-src sources, e.g.
# a site's CloudWatch RUM endpoints) and TOOL_APPS_CSP (the whole policy for
# /assets/tools/*) are free text: SET, even to the empty string, the value is
# sent; UNSET, the deployed stack's value is kept, so a redeploy that forgets
# one never strips a site's analytics endpoints or its tool apps' policy.
#
# Deploy role trust (security pass 2026-11-30): DEPLOY_ROLE_TRUST=split gives
# production deploys and pull-request previews separate roles (AWS_ROLE_ARN
# trusts only main, AWS_PREVIEW_ROLE_ARN only pull_request runs);
# DEPLOY_ROLE_TRUST=shared keeps the production role also trusting
# pull_request runs, for a site whose callers still pass AWS_ROLE_ARN to the
# preview workflows. Unset, the deployed stack's value is kept; a stack
# deployed before the parameter existed gets `shared` (its callers predate the
# preview role), and a new stack gets `split`. See
# docs/CONSUMER-PROVISIONING.md, "Deploy roles".
#
# Launch preview bucket: LAUNCH_PREVIEW_BUCKET gives the fixed launch preview a
# private bucket of its own, and LAUNCH_PREVIEW_SLUG (the site's
# launch_preview_slug) serves it from there. Set the bucket first, publish to
# it, then set the slug; docs/OPERATIONS.md has the order. Unset, each keeps
# the deployed stack's value; the empty string clears it (clearing the bucket
# removes resources, so the destructive-change guard refuses it).
#
# Least-privilege deploys (AWS access strategy): set CFN_SERVICE_ROLE_ARN to
# the CloudFormation service role, and the change set is created and run as
# that role instead of the caller. PERMISSIONS_BOUNDARY_ARN is the managed
# policy every role in the stack carries as its boundary; that service role
# creates or updates a role only with it. Unset, the deployed stack's value is
# kept, so a redeploy that forgets it never strips the boundary; set it to the
# empty string to remove it. The first deploy that adds a boundary to existing
# roles must run with admin credentials and no service role, because the
# service role may only touch roles that already carry it.
#
# This script is idempotent — safe to re-run at any time.
# =============================================================================

set -euo pipefail

# Site parameters. Export per site (the scaffolder writes these); only
# GITHUB_REPO + APEX_DOMAIN are required, the rest derive sensibly.
# Unset (or empty) = keep the deployed stack's GitHubOrg, resolved below
# (Adam-S-Daniel for a new stack).
GITHUB_ORG="${GITHUB_ORG:-}"
GITHUB_REPO="${GITHUB_REPO:?set GITHUB_REPO, e.g. example.com}"
APEX_DOMAIN="${APEX_DOMAIN:?set APEX_DOMAIN, e.g. example.com}"
RESOURCE_PREFIX="${RESOURCE_PREFIX:-$(printf '%s' "$APEX_DOMAIN" | tr '.' '-')}"
ARTIFACT_BUCKET="${ARTIFACT_BUCKET:-${RESOURCE_PREFIX}-cfn-artifacts}"
PREVIEW_BUCKET="${PREVIEW_BUCKET:-${RESOURCE_PREFIX}-previews}"
PRODUCTION_BUCKET="${PRODUCTION_BUCKET:-${RESOURCE_PREFIX}-production}"
# Deliberately NOT defaulted to "${RESOURCE_PREFIX}-media-archive": unlike the
# three buckets above, this one is opt-in. Defaulting it would hand every
# existing site a new bucket on its next bootstrap redeploy, which nobody asked
# for. Set it to opt in; see docs/MEDIA-ARCHIVE.md.
MEDIA_ARCHIVE_BUCKET="${MEDIA_ARCHIVE_BUCKET:-}"
# OPTIONAL create-only IAM user for archive uploads from a person's own
# computer (true/false). Unset keeps the deployed stack's value (false for a
# new stack), so a redeploy without it never deletes the user and its key.
MEDIA_ARCHIVE_UPLOADER="${MEDIA_ARCHIVE_UPLOADER:-}"
# OPTIONAL editor host on its own origin, e.g. admin.<apex> (#517). Unset keeps
# the deployed stack's host (none for a new stack); SET to the empty string
# removes it. Read below with `${ADMIN_DOMAIN+set}`, so do not default it here.
# See docs/ADMIN-AUTH-SECURITY.md.
PREVIEW_DOMAIN="${PREVIEW_DOMAIN:-*.${APEX_DOMAIN}}"
DEFAULT_BOOTSTRAP_STACK_NAME="${RESOURCE_PREFIX}-bootstrap"
AWS_REGION="${AWS_REGION:-us-east-1}"
# Unset (or empty) = keep the deployed stack's value, resolved below
# (CREATE_OIDC_PROVIDER true and CREATE_APEX_DNS_RECORDS false for a new stack).
CREATE_OIDC_PROVIDER="${CREATE_OIDC_PROVIDER:-}"
CREATE_APEX_DNS_RECORDS="${CREATE_APEX_DNS_RECORDS:-}"
HOSTED_ZONE_ID="${HOSTED_ZONE_ID:-}"
# Security headers (cms-platform#515). Unset (or empty) = keep the deployed
# stack's value, resolved below; a new stack gets the template's defaults. See
# docs/ADMIN-AUTH-SECURITY.md before widening HSTS_SCOPE or enforcing the CSP.
HSTS_MAX_AGE_SECONDS="${HSTS_MAX_AGE_SECONDS:-}"
HSTS_SCOPE="${HSTS_SCOPE:-}"
# Unset (or empty) = keep the deployed stack's AdminCspMode, resolved below.
ADMIN_CSP_MODE="${ADMIN_CSP_MODE:-}"
# Same for the public pages' policy (cms-platform#1067).
PUBLIC_CSP_MODE="${PUBLIC_CSP_MODE:-}"
# Unset (or empty) = keep the deployed stack's DeployRoleTrust, resolved below.
DEPLOY_ROLE_TRUST="${DEPLOY_ROLE_TRUST:-}"
# Unset (or empty) = deploy as the caller. PERMISSIONS_BOUNDARY_ARN is read
# below: unset keeps the deployed stack's value.
CFN_SERVICE_ROLE_ARN="${CFN_SERVICE_ROLE_ARN:-}"
# LAUNCH_PREVIEW_BUCKET and LAUNCH_PREVIEW_SLUG are read below: unset keeps the
# deployed stack's value.
# The AWS CLI's (and CloudFormation's) limit on a template sent inline.
INLINE_LIMIT_BYTES=51200

# ── Colour output ──────────────────────────────────────────────────────────
BLUE='\033[0;34m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

info() { echo -e "${BLUE}[INFO]${NC}  $*"; }
success() { echo -e "${GREEN}[OK]${NC}    $*"; }
warn() { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() {
  echo -e "${RED}[ERROR]${NC} $*" >&2
  exit 1
}

# ── Validate prerequisites ─────────────────────────────────────────────────
command -v aws >/dev/null 2>&1 || error "AWS CLI not found. Install: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
command -v ruby >/dev/null 2>&1 || error "Ruby not found. It minifies the template before the deploy (the platform's Jekyll toolchain already needs it)."
command -v python3 >/dev/null 2>&1 || error "python3 not found. It reads the change set before anything is executed."

case "$ADMIN_CSP_MODE" in
  "" | enforce | report-only) ;;
  *) error "ADMIN_CSP_MODE=${ADMIN_CSP_MODE} is not enforce or report-only; nothing was deployed. Unset it to keep the deployed stack's mode." ;;
esac
case "$PUBLIC_CSP_MODE" in
  "" | enforce | report-only) ;;
  *) error "PUBLIC_CSP_MODE=${PUBLIC_CSP_MODE} is not enforce or report-only; nothing was deployed. Unset it to keep the deployed stack's mode." ;;
esac
case "$DEPLOY_ROLE_TRUST" in
  "" | split | shared) ;;
  *) error "DEPLOY_ROLE_TRUST=${DEPLOY_ROLE_TRUST} is not split or shared; nothing was deployed. Unset it to keep the deployed stack's value." ;;
esac
case "$CREATE_OIDC_PROVIDER" in
  "" | true | false) ;;
  *) error "CREATE_OIDC_PROVIDER=${CREATE_OIDC_PROVIDER} is not true or false; nothing was deployed. Unset it to keep the deployed stack's value." ;;
esac
case "$CREATE_APEX_DNS_RECORDS" in
  "" | true | false) ;;
  *) error "CREATE_APEX_DNS_RECORDS=${CREATE_APEX_DNS_RECORDS} is not true or false; nothing was deployed. Unset it to keep the deployed stack's value." ;;
esac
case "$HSTS_SCOPE" in
  "" | this-host-only | include-subdomains | include-subdomains-preload) ;;
  *) error "HSTS_SCOPE=${HSTS_SCOPE} is not this-host-only, include-subdomains or include-subdomains-preload; nothing was deployed. Unset it to keep the deployed stack's value." ;;
esac
if [[ -n "$HSTS_MAX_AGE_SECONDS" && ! "$HSTS_MAX_AGE_SECONDS" =~ ^[0-9]+$ ]]; then
  error "HSTS_MAX_AGE_SECONDS=${HSTS_MAX_AGE_SECONDS} is not a whole number of seconds; nothing was deployed. Unset it to keep the deployed stack's value."
fi
if [[ -n "${ADMIN_DOMAIN+set}" && -n "$ADMIN_DOMAIN" && ! "$ADMIN_DOMAIN" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]]; then
  error "ADMIN_DOMAIN=${ADMIN_DOMAIN} is not a host name; nothing was deployed. Unset it to keep the deployed stack's host, or set it to the empty string to remove it."
fi
# The template's AllowedPattern refuses these too, but only after a change set
# is created; say it here, before any AWS call.
if [[ "${PUBLIC_CSP_CONNECT_SRC-}" == *[\;,\"$'\r\n']* ]]; then
  error "PUBLIC_CSP_CONNECT_SRC may not contain ';', ',', '\"' or a line break (it is a list of connect-src sources, not a policy); nothing was deployed."
fi
# frame-ancestors is always added for the tool apps. The first one in a
# policy wins and a comma starts a second policy, so a value naming either
# could switch it off.
if [[ "${TOOL_APPS_CSP-}" == *[,\"$'\r\n']* ]]; then
  error "TOOL_APPS_CSP may not contain ',', '\"' or a line break; nothing was deployed."
fi
if [[ "${TOOL_APPS_CSP-}" == *frame-ancestors* ]]; then
  error "TOOL_APPS_CSP may not name frame-ancestors (it is always added as 'self'); nothing was deployed."
fi

# ── Resolve the bootstrap stack name (before any aws call) ─────────────────
# The name never comes from a STACK_NAME that site-params.env set: that is the
# OAuth proxy stack's name. Read the file's value in a child shell (output and
# errors discarded, so nothing from the file is printed).
SITE_PARAMS_PATH="${SITE_PARAMS_FILE:-}"
if [[ -z "$SITE_PARAMS_PATH" && -f "${PWD}/infrastructure/site-params.env" ]]; then
  SITE_PARAMS_PATH="${PWD}/infrastructure/site-params.env"
fi
SITE_PARAMS_STACK_NAME=""
if [[ -n "$SITE_PARAMS_PATH" ]]; then
  [[ -f "$SITE_PARAMS_PATH" ]] || error "SITE_PARAMS_FILE=${SITE_PARAMS_PATH} does not exist; nothing was deployed."
  # shellcheck disable=SC2016  # expanded by the child shell, not this one.
  SITE_PARAMS_STACK_NAME="$(bash -c 'unset STACK_NAME; set -a; . "$1" >/dev/null 2>&1 || exit 1; printf "%s" "${STACK_NAME-}"' read-site-params "$SITE_PARAMS_PATH")" \
    || error "Could not read ${SITE_PARAMS_PATH} to check its STACK_NAME; nothing was deployed."
fi

if [[ -n "${BOOTSTRAP_STACK_NAME:-}" ]]; then
  : # Set explicitly.
elif [[ -z "${STACK_NAME:-}" ]]; then
  BOOTSTRAP_STACK_NAME="$DEFAULT_BOOTSTRAP_STACK_NAME"
elif [[ -n "$SITE_PARAMS_STACK_NAME" && "$STACK_NAME" == "$SITE_PARAMS_STACK_NAME" ]]; then
  info "Ignoring STACK_NAME=${STACK_NAME}: it is the OAuth proxy stack's name from ${SITE_PARAMS_PATH}."
  BOOTSTRAP_STACK_NAME="$DEFAULT_BOOTSTRAP_STACK_NAME"
elif [[ "$STACK_NAME" == "$DEFAULT_BOOTSTRAP_STACK_NAME" ]]; then
  warn "STACK_NAME=${STACK_NAME} is the default bootstrap stack name, so it is used; set BOOTSTRAP_STACK_NAME instead, this script no longer reads STACK_NAME."
  BOOTSTRAP_STACK_NAME="$STACK_NAME"
else
  error "STACK_NAME=${STACK_NAME} is set, and this script no longer reads STACK_NAME as the bootstrap stack's name (site-params.env exports it for the OAuth proxy stack). Nothing was deployed. Run with STACK_NAME= for the default bootstrap stack ${DEFAULT_BOOTSTRAP_STACK_NAME}, or set BOOTSTRAP_STACK_NAME to the bootstrap stack's name."
fi
if [[ -n "$SITE_PARAMS_STACK_NAME" && "$BOOTSTRAP_STACK_NAME" == "$SITE_PARAMS_STACK_NAME" ]]; then
  error "Refusing: the bootstrap stack name ${BOOTSTRAP_STACK_NAME} is the STACK_NAME in ${SITE_PARAMS_PATH}, the OAuth proxy stack. Nothing was deployed. Set BOOTSTRAP_STACK_NAME to the bootstrap stack's name (default ${DEFAULT_BOOTSTRAP_STACK_NAME})."
fi

# ── Move to script directory ───────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# ── The stamps the daily site stacks check compares ────────────────────────
# Both land on the production deploy role's Description, so a stamp-only change
# is a real update. A digest that cannot be computed stops here, before any
# AWS call (docs/SITE-ANALYTICS.md, "Keeping the stacks current").
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TEMPLATE_DIGEST="$(PYTHONPATH="$REPO_ROOT/scripts" python3 -P -m analytics_stacks.digest --root "$REPO_ROOT" bootstrap)" \
  || error "Could not compute the template digest; nothing was deployed."
[[ "$TEMPLATE_DIGEST" =~ ^[0-9a-f]{64}$ ]] || error "The template digest is malformed; nothing was deployed."
if ! PLATFORM_RELEASE="$(git -C "$SCRIPT_DIR" describe --tags --exact-match HEAD 2>/dev/null)"; then
  PLATFORM_RELEASE="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || PLATFORM_RELEASE="unknown"
fi
[[ "$PLATFORM_RELEASE" =~ ^[A-Za-z0-9._/+-]{1,100}$ ]] || PLATFORM_RELEASE="unknown"

# ── Minify the template so it can be sent inline ───────────────────────────
# Done before ANY aws call, so an over-size template stops here with nothing
# touched. minify-template.rb refuses itself if its output would parse to
# anything other than the original (tags, values, block scalars).
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
DEPLOY_TEMPLATE="${WORK_DIR}/template.yaml"
ruby minify-template.rb template.yaml "$DEPLOY_TEMPLATE" \
  || error "Could not minify template.yaml (see the message above); nothing was deployed."
TEMPLATE_BYTES="$(wc -c <"$DEPLOY_TEMPLATE")"
TEMPLATE_BYTES="${TEMPLATE_BYTES//[[:space:]]/}"
if ((TEMPLATE_BYTES > INLINE_LIMIT_BYTES)); then
  error "The minified template is ${TEMPLATE_BYTES} bytes, over the ${INLINE_LIMIT_BYTES}-byte limit for a template sent inline; nothing was deployed. Shrink template.yaml (comments do not count, everything else does)."
fi

info "Deploying stack: ${BOOTSTRAP_STACK_NAME} to ${AWS_REGION}"
info "Template: ${TEMPLATE_BYTES} bytes minified (inline limit ${INLINE_LIMIT_BYTES})"
info "Platform release: ${PLATFORM_RELEASE}"

# ── Resolve the admin CSP mode ─────────────────────────────────────────────
# Read the deployed value rather than leaning on `deploy`'s UsePreviousValue
# for an omitted parameter: that fails on a stack deployed before AdminCspMode
# existed, and it would leave the mode unknown to this log and to the
# complete, explicit parameter list below.
if [[ -n "$ADMIN_CSP_MODE" ]]; then
  info "Admin CSP mode: ${ADMIN_CSP_MODE} (set by ADMIN_CSP_MODE)"
else
  CSP_STDERR="${WORK_DIR}/csp-stderr.txt"
  if DEPLOYED_CSP_MODE="$(aws cloudformation describe-stacks \
    --stack-name "$BOOTSTRAP_STACK_NAME" \
    --region "$AWS_REGION" \
    --query "Stacks[0].Parameters[?ParameterKey=='AdminCspMode'].ParameterValue" \
    --output text 2>"$CSP_STDERR")"; then
    DEPLOYED_CSP_MODE="${DEPLOYED_CSP_MODE//[[:space:]]/}"
    case "$DEPLOYED_CSP_MODE" in
      enforce | report-only)
        ADMIN_CSP_MODE="$DEPLOYED_CSP_MODE"
        info "Admin CSP mode: ${ADMIN_CSP_MODE} (kept from deployed stack)" ;;
      "" | None)
        ADMIN_CSP_MODE="report-only"
        info "Admin CSP mode: report-only (default: the deployed stack has no AdminCspMode parameter)" ;;
      *) error "Stack ${BOOTSTRAP_STACK_NAME} has an AdminCspMode that is not enforce or report-only; nothing was deployed. Set ADMIN_CSP_MODE to enforce or report-only explicitly." ;;
    esac
  elif [[ "$(<"$CSP_STDERR")" == *"Stack with id "*" does not exist"* ]]; then
    ADMIN_CSP_MODE="report-only"
    info "Admin CSP mode: report-only (default: stack ${BOOTSTRAP_STACK_NAME} does not exist yet)"
  else
    # Never echo the CLI's message: it can carry an ARN (account id).
    error "Could not read the deployed AdminCspMode of stack ${BOOTSTRAP_STACK_NAME}, and guessing could downgrade an enforced CSP; nothing was deployed. Check the AWS session, or set ADMIN_CSP_MODE to enforce or report-only explicitly."
  fi
fi

# ── Resolve the public CSP parameters (cms-platform#1067) ──────────────────
# deployed_parameter <ParameterKey>: prints the deployed stack's value on one
# line; prints nothing when the stack does not exist or has no such parameter.
# Any other failure stops the deploy: guessing could downgrade an enforced
# policy or drop a site's analytics endpoints.
deployed_parameter() {
  local key="$1" value stderr_file="${WORK_DIR}/parameter-stderr.txt"
  if value="$(aws cloudformation describe-stacks \
    --stack-name "$BOOTSTRAP_STACK_NAME" \
    --region "$AWS_REGION" \
    --query "Stacks[0].Parameters[?ParameterKey=='${key}'].ParameterValue" \
    --output text 2>"$stderr_file")"; then
    # Trim the ends only: a list of sources has spaces inside it.
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    [[ "$value" == "None" ]] && value=""
    printf '%s' "$value"
  elif [[ "$(<"$stderr_file")" == *"Stack with id "*" does not exist"* ]]; then
    printf ''
  else
    # Never echo the CLI's message: it can carry an ARN (account id).
    return 1
  fi
}

# ── Keep the deployed value of six more parameters (cms-platform#1343) ─────
# resolve_kept <VARIABLE> <ParameterKey> <default for a new stack> <label>:
# an explicit (non-empty) value wins; otherwise the deployed stack's value is
# kept, and the default applies only when the stack does not exist or does not
# have the parameter. A stack that cannot be read stops the deploy: a guess
# could remove a live apex's DNS records, its admin host or its HSTS policy.
resolve_kept() {
  local var="$1" key="$2" default="$3" label="$4" deployed
  if [[ -n "${!var}" ]]; then
    info "${label}: ${!var} (set by ${var})"
    return 0
  fi
  deployed="$(deployed_parameter "$key")" \
    || error "Could not read the deployed ${key} of stack ${BOOTSTRAP_STACK_NAME}, and guessing could change a live site; nothing was deployed. Check the AWS session, or set ${var} explicitly."
  if [[ -n "$deployed" ]]; then
    printf -v "$var" '%s' "$deployed"
    info "${label}: ${deployed} (kept from deployed stack)"
  else
    printf -v "$var" '%s' "$default"
    info "${label}: ${default} (default: no deployed ${key})"
  fi
}
resolve_kept HSTS_MAX_AGE_SECONDS HstsMaxAgeSeconds 31536000 "HSTS max-age"
resolve_kept HSTS_SCOPE HstsScope this-host-only "HSTS scope"
resolve_kept CREATE_APEX_DNS_RECORDS CreateApexDnsRecords false "Create apex DNS records"
resolve_kept CREATE_OIDC_PROVIDER CreateOIDCProvider true "Create OIDC provider"
resolve_kept GITHUB_ORG GitHubOrg Adam-S-Daniel "GitHub org"
resolve_kept MEDIA_ARCHIVE_UPLOADER MediaArchiveUploader false "Media archive uploader user"
case "$MEDIA_ARCHIVE_UPLOADER" in
  true | false) ;;
  *) error "MEDIA_ARCHIVE_UPLOADER=${MEDIA_ARCHIVE_UPLOADER} is not true or false; nothing was deployed." ;;
esac
case "$CREATE_APEX_DNS_RECORDS$CREATE_OIDC_PROVIDER" in
  truetrue | truefalse | falsetrue | falsefalse) ;;
  *) error "Stack ${BOOTSTRAP_STACK_NAME} has a CreateApexDnsRecords or CreateOIDCProvider that is not true or false; nothing was deployed. Set the variable explicitly." ;;
esac
# ADMIN_DOMAIN is the one that can be SET to nothing: set-but-empty removes the
# host on purpose, unset keeps it.
if [[ -n "${ADMIN_DOMAIN+set}" ]]; then
  info "Admin host: ${ADMIN_DOMAIN:-none} (set by ADMIN_DOMAIN)"
else
  ADMIN_DOMAIN="$(deployed_parameter AdminDomainName)" \
    || error "Could not read the deployed AdminDomainName of stack ${BOOTSTRAP_STACK_NAME}, and guessing could remove the admin host; nothing was deployed. Check the AWS session, or set ADMIN_DOMAIN explicitly (empty for none)."
  info "Admin host: ${ADMIN_DOMAIN:-none} (ADMIN_DOMAIN is unset, so the deployed stack's value is kept; none when there is no stack)"
fi

if [[ -n "$PUBLIC_CSP_MODE" ]]; then
  info "Public CSP mode: ${PUBLIC_CSP_MODE} (set by PUBLIC_CSP_MODE)"
else
  DEPLOYED_PUBLIC_CSP_MODE="$(deployed_parameter PublicCspMode)" \
    || error "Could not read the deployed PublicCspMode of stack ${BOOTSTRAP_STACK_NAME}, and guessing could downgrade an enforced CSP; nothing was deployed. Check the AWS session, or set PUBLIC_CSP_MODE to enforce or report-only explicitly."
  case "$DEPLOYED_PUBLIC_CSP_MODE" in
    enforce | report-only)
      PUBLIC_CSP_MODE="$DEPLOYED_PUBLIC_CSP_MODE"
      info "Public CSP mode: ${PUBLIC_CSP_MODE} (kept from deployed stack)" ;;
    "")
      PUBLIC_CSP_MODE="report-only"
      info "Public CSP mode: report-only (default: no deployed PublicCspMode)" ;;
    *) error "Stack ${BOOTSTRAP_STACK_NAME} has a PublicCspMode that is not enforce or report-only; nothing was deployed. Set PUBLIC_CSP_MODE to enforce or report-only explicitly." ;;
  esac
fi

# ── Resolve the deploy role trust (security pass 2026-11-30) ──────────────
# Never guess `split` for a live stack: its callers may still hand
# AWS_ROLE_ARN to the preview workflows, and every preview and visual review
# would then fail to assume the role.
if [[ -n "$DEPLOY_ROLE_TRUST" ]]; then
  info "Deploy role trust: ${DEPLOY_ROLE_TRUST} (set by DEPLOY_ROLE_TRUST)"
else
  DEPLOYED_ROLE_TRUST="$(deployed_parameter DeployRoleTrust)" \
    || error "Could not read the deployed DeployRoleTrust of stack ${BOOTSTRAP_STACK_NAME}, and guessing could cut off every preview deploy; nothing was deployed. Check the AWS session, or set DEPLOY_ROLE_TRUST to split or shared explicitly."
  case "$DEPLOYED_ROLE_TRUST" in
    split | shared)
      DEPLOY_ROLE_TRUST="$DEPLOYED_ROLE_TRUST"
      info "Deploy role trust: ${DEPLOY_ROLE_TRUST} (kept from deployed stack)" ;;
    "")
      DEPLOYED_REPO="$(deployed_parameter GitHubRepo)" \
        || error "Could not read the GitHubRepo parameter of stack ${BOOTSTRAP_STACK_NAME}, and guessing could cut off every preview deploy; nothing was deployed. Check the AWS session, or set DEPLOY_ROLE_TRUST to split or shared explicitly."
      if [[ -n "$DEPLOYED_REPO" ]]; then
        DEPLOY_ROLE_TRUST="shared"
        info "Deploy role trust: shared (the deployed stack predates the preview role; set DEPLOY_ROLE_TRUST=split once AWS_PREVIEW_ROLE_ARN is set and the site's callers use it)"
      else
        DEPLOY_ROLE_TRUST="split"
        info "Deploy role trust: split (new stack)"
      fi ;;
    *) error "Stack ${BOOTSTRAP_STACK_NAME} has a DeployRoleTrust that is not split or shared; nothing was deployed. Set DEPLOY_ROLE_TRUST to split or shared explicitly." ;;
  esac
fi

if [[ -n "${PERMISSIONS_BOUNDARY_ARN+set}" ]]; then
  info "Role permissions boundary: ${PERMISSIONS_BOUNDARY_ARN:-none} (set by PERMISSIONS_BOUNDARY_ARN)"
else
  PERMISSIONS_BOUNDARY_ARN="$(deployed_parameter PermissionsBoundaryArn)" \
    || error "Could not read the deployed PermissionsBoundaryArn of stack ${BOOTSTRAP_STACK_NAME}, and guessing could strip the boundary from every role; nothing was deployed. Check the AWS session, or set PERMISSIONS_BOUNDARY_ARN explicitly (empty for none)."
  info "Role permissions boundary: PERMISSIONS_BOUNDARY_ARN is unset, so the deployed stack's value is kept (none when there is no stack)"
fi
ROLE_ARGS=()
if [[ -n "$CFN_SERVICE_ROLE_ARN" ]]; then
  ROLE_ARGS=(--role-arn "$CFN_SERVICE_ROLE_ARN")
  info "CloudFormation service role: set by CFN_SERVICE_ROLE_ARN"
fi

if [[ "$DEPLOY_ROLE_TRUST" == "shared" ]]; then
  warn "Deploy role trust is shared: pull_request runs can still assume the production role. Once AWS_PREVIEW_ROLE_ARN is set and the site's preview callers use it, re-run with DEPLOY_ROLE_TRUST=split (docs/CONSUMER-PROVISIONING.md, \"Deploy roles\")."
fi

if [[ -n "${PUBLIC_CSP_CONNECT_SRC+set}" ]]; then
  info "Public CSP extra connect-src: set by PUBLIC_CSP_CONNECT_SRC"
else
  PUBLIC_CSP_CONNECT_SRC="$(deployed_parameter PublicCspConnectSrc)" \
    || error "Could not read the deployed PublicCspConnectSrc of stack ${BOOTSTRAP_STACK_NAME}, and guessing could drop a site's reporting endpoints; nothing was deployed. Check the AWS session, or set PUBLIC_CSP_CONNECT_SRC explicitly (empty for none)."
  info "Public CSP extra connect-src: PUBLIC_CSP_CONNECT_SRC is unset, so the deployed stack's value is kept (none when there is no stack)"
fi

if [[ -n "${TOOL_APPS_CSP+set}" ]]; then
  info "Tool apps CSP: set by TOOL_APPS_CSP"
else
  TOOL_APPS_CSP="$(deployed_parameter ToolAppsCsp)" \
    || error "Could not read the deployed ToolAppsCsp of stack ${BOOTSTRAP_STACK_NAME}, and guessing could replace a site's tool apps policy; nothing was deployed. Check the AWS session, or set TOOL_APPS_CSP explicitly (empty for the public policy)."
  info "Tool apps CSP: TOOL_APPS_CSP is unset, so the deployed stack's value is kept (the public policy when there is no stack)"
fi

if [[ -n "${LAUNCH_PREVIEW_BUCKET+set}" ]]; then
  info "Launch preview bucket: ${LAUNCH_PREVIEW_BUCKET:-none} (set by LAUNCH_PREVIEW_BUCKET)"
else
  LAUNCH_PREVIEW_BUCKET="$(deployed_parameter LaunchPreviewBucketName)" \
    || error "Could not read the deployed LaunchPreviewBucketName of stack ${BOOTSTRAP_STACK_NAME}, and guessing could drop the launch preview's bucket; nothing was deployed. Check the AWS session, or set LAUNCH_PREVIEW_BUCKET explicitly (empty for none)."
  info "Launch preview bucket: ${LAUNCH_PREVIEW_BUCKET:-none} (LAUNCH_PREVIEW_BUCKET is unset, so the deployed stack's value is kept)"
fi
if [[ -n "${LAUNCH_PREVIEW_SLUG+set}" ]]; then
  info "Launch preview slug: ${LAUNCH_PREVIEW_SLUG:-none} (set by LAUNCH_PREVIEW_SLUG)"
else
  LAUNCH_PREVIEW_SLUG="$(deployed_parameter LaunchPreviewSlug)" \
    || error "Could not read the deployed LaunchPreviewSlug of stack ${BOOTSTRAP_STACK_NAME}, and guessing could serve an old launch preview; nothing was deployed. Check the AWS session, or set LAUNCH_PREVIEW_SLUG explicitly (empty for none)."
  info "Launch preview slug: ${LAUNCH_PREVIEW_SLUG:-none} (LAUNCH_PREVIEW_SLUG is unset, so the deployed stack's value is kept)"
fi
# The router would select an origin the distribution does not have, and the
# launch preview's host would answer 5xx.
if [[ -n "$LAUNCH_PREVIEW_SLUG" && -z "$LAUNCH_PREVIEW_BUCKET" ]]; then
  error "LAUNCH_PREVIEW_SLUG needs LAUNCH_PREVIEW_BUCKET: there is no bucket to serve the launch preview from; nothing was deployed."
fi
# Turning both on in one deploy would point the URL at an empty bucket.
if [[ -n "$LAUNCH_PREVIEW_SLUG" ]]; then
  DEPLOYED_LAUNCH_BUCKET="$(deployed_parameter LaunchPreviewBucketName)" \
    || error "Could not read the deployed LaunchPreviewBucketName of stack ${BOOTSTRAP_STACK_NAME}; nothing was deployed. Check the AWS session and re-run."
  [[ "$DEPLOYED_LAUNCH_BUCKET" == "$LAUNCH_PREVIEW_BUCKET" ]] \
    || error "LAUNCH_PREVIEW_SLUG is set but the deployed stack does not have the bucket ${LAUNCH_PREVIEW_BUCKET} yet; nothing was deployed. Deploy with LAUNCH_PREVIEW_SLUG= (empty) first, publish the launch preview there, then set the slug (docs/OPERATIONS.md, \"A bucket of its own\")."
fi
if [[ -n "$LAUNCH_PREVIEW_BUCKET" ]]; then
  for other_bucket in "$PREVIEW_BUCKET" "$PRODUCTION_BUCKET" "$ARTIFACT_BUCKET" "$MEDIA_ARCHIVE_BUCKET"; do
    [[ "$LAUNCH_PREVIEW_BUCKET" != "$other_bucket" ]] \
      || error "LAUNCH_PREVIEW_BUCKET=${LAUNCH_PREVIEW_BUCKET} is already another of this stack's buckets; nothing was deployed."
  done
fi

# ── Auto-detect Route53 hosted zone if not specified ───────────────────────
if [[ -z "$HOSTED_ZONE_ID" ]]; then
  info "Looking up Route53 hosted zone for ${APEX_DOMAIN}…"
  HOSTED_ZONE_ID=$(aws route53 list-hosted-zones-by-name \
    --dns-name "${APEX_DOMAIN}" \
    --query "HostedZones[?Name=='${APEX_DOMAIN}.'].Id" \
    --output text | sed 's|/hostedzone/||')
  [[ -z "$HOSTED_ZONE_ID" ]] && error "No Route53 hosted zone found for ${APEX_DOMAIN}. Set HOSTED_ZONE_ID manually."
  info "Found hosted zone: ${HOSTED_ZONE_ID}"
fi

# ── Create the change set (never executed blind) ───────────────────────────
# Every parameter is passed explicitly (an unset setting keeps the deployed
# value, resolved above), so a mistyped or explicitly emptied setting
# (CREATE_APEX_DNS_RECORDS, ADMIN_DOMAIN) can still remove live resources. The change set is read back below and refused if anything
# would be removed or replaced.
info "Creating change set for ${BOOTSTRAP_STACK_NAME}…"
DEPLOY_STDERR="${WORK_DIR}/deploy-stderr.txt"
if ! CHANGESET_OUTPUT="$(aws cloudformation deploy \
  --template-file "$DEPLOY_TEMPLATE" \
  --stack-name "$BOOTSTRAP_STACK_NAME" \
  --region "$AWS_REGION" \
  --capabilities CAPABILITY_NAMED_IAM \
  --no-execute-changeset \
  --no-fail-on-empty-changeset \
  ${ROLE_ARGS[@]+"${ROLE_ARGS[@]}"} \
  --parameter-overrides \
  "GitHubOrg=${GITHUB_ORG}" \
  "GitHubRepo=${GITHUB_REPO}" \
  "ResourcePrefix=${RESOURCE_PREFIX}" \
  "ArtifactBucketName=${ARTIFACT_BUCKET}" \
  "PreviewBucketName=${PREVIEW_BUCKET}" \
  "ProductionBucketName=${PRODUCTION_BUCKET}" \
  "ProductionDomainName=${APEX_DOMAIN}" \
  "CreateOIDCProvider=${CREATE_OIDC_PROVIDER}" \
  "CreateApexDnsRecords=${CREATE_APEX_DNS_RECORDS}" \
  "HostedZoneId=${HOSTED_ZONE_ID}" \
  "PreviewDomainName=${PREVIEW_DOMAIN}" \
  "MediaArchiveBucketName=${MEDIA_ARCHIVE_BUCKET}" \
  "MediaArchiveUploader=${MEDIA_ARCHIVE_UPLOADER}" \
  "LaunchPreviewBucketName=${LAUNCH_PREVIEW_BUCKET}" \
  "LaunchPreviewSlug=${LAUNCH_PREVIEW_SLUG}" \
  "AdminDomainName=${ADMIN_DOMAIN}" \
  "HstsMaxAgeSeconds=${HSTS_MAX_AGE_SECONDS}" \
  "HstsScope=${HSTS_SCOPE}" \
  "AdminCspMode=${ADMIN_CSP_MODE}" \
  "PublicCspMode=${PUBLIC_CSP_MODE}" \
  "PublicCspConnectSrc=${PUBLIC_CSP_CONNECT_SRC}" \
  "ToolAppsCsp=${TOOL_APPS_CSP}" \
  "DeployRoleTrust=${DEPLOY_ROLE_TRUST}" \
  "PermissionsBoundaryArn=${PERMISSIONS_BOUNDARY_ARN}" \
  "PlatformRelease=${PLATFORM_RELEASE}" \
  "TemplateDigest=${TEMPLATE_DIGEST}" 2>"$DEPLOY_STDERR")"; then
  DEPLOY_ERROR="$(<"$DEPLOY_STDERR")"
  # A stack in a failed state cannot take a change set; say what to do rather
  # than echo the CLI's message (it carries the stack ARN, account id included).
  # The "is in <STATE> state" wording is the CloudFormation error as commonly
  # reported, not checked against a local awscli/botocore copy, so this match
  # is best-effort; the fixed message after it is the guaranteed path.
  FAILED_STATE_RE='is in ([A-Z_]+) state'
  if [[ "$DEPLOY_ERROR" =~ $FAILED_STATE_RE ]]; then
    case "${BASH_REMATCH[1]}" in
      ROLLBACK_COMPLETE | CREATE_FAILED | ROLLBACK_FAILED)
        error "Stack ${BOOTSTRAP_STACK_NAME} is in ${BASH_REMATCH[1]}: its first create failed, and CloudFormation cannot update it. Nothing was executed. Read its events in the CloudFormation console, delete the failed stack first (aws cloudformation delete-stack --stack-name ${BOOTSTRAP_STACK_NAME} --region ${AWS_REGION}, then wait for the delete to finish), then re-run." ;;
      UPDATE_ROLLBACK_FAILED)
        error "Stack ${BOOTSTRAP_STACK_NAME} is in UPDATE_ROLLBACK_FAILED: an update failed and could not roll back. Nothing was executed. Fix the rollback first (fix the resource named in the stack's events, then continue the rollback from the CloudFormation console), then re-run." ;;
      *)
        error "Stack ${BOOTSTRAP_STACK_NAME} is in ${BASH_REMATCH[1]}, so it cannot take a change set now. Nothing was executed. Check its events in the CloudFormation console, then re-run." ;;
    esac
  fi
  # Never echo the CLI's message: it can carry an ARN (account id).
  error "Creating the change set failed for stack ${BOOTSTRAP_STACK_NAME}; nothing was executed. The usual causes are an AWS session without valid credentials or CloudFormation permissions, or a stack in a state that cannot take a change set. To see the stack's state, run by hand (read-only): aws cloudformation describe-stacks --stack-name ${BOOTSTRAP_STACK_NAME} --region ${AWS_REGION} --query 'Stacks[0].StackStatus' --output text"
fi

# --no-execute-changeset prints the new change set's ARN; an empty change set
# prints "No changes to deploy" instead and exits 0.
CHANGESET_ARN_RE='(arn:aws[a-z-]*:cloudformation:[a-z0-9-]+:[0-9]+:changeSet/[^[:space:]]+)'
if [[ "$CHANGESET_OUTPUT" =~ $CHANGESET_ARN_RE ]]; then
  CHANGESET_ARN="${BASH_REMATCH[1]}"
  # Messages name the change set, never its ARN (which carries the account id).
  CHANGESET_NAME="${CHANGESET_ARN#*:changeSet/}"
  CHANGESET_NAME="${CHANGESET_NAME%%/*}"
elif [[ "$CHANGESET_OUTPUT" == *"No changes to deploy"* ]]; then
  CHANGESET_ARN=""
  success "No changes to deploy: stack ${BOOTSTRAP_STACK_NAME} is up to date."
else
  error "Could not find the change set ARN in the AWS CLI output, so nothing was executed."
fi

if [[ -n "$CHANGESET_ARN" ]]; then
  CHANGESET_JSON="$(aws cloudformation describe-change-set \
    --change-set-name "$CHANGESET_ARN" \
    --region "$AWS_REGION" \
    --output json)" \
    || error "Could not read change set ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME}, so nothing was executed."

  # Print one line per resource action; exit 3 if any is destructive, 4 if
  # the response has no Changes list, 5 if it has a NextToken (more pages). Fails closed: only an
  # Add, Modify or Import that replaces nothing counts as safe, so an unknown
  # or missing action (a Remove the guard cannot see, a nested stack's
  # Dynamic) is refused too.
  info "Change set for ${BOOTSTRAP_STACK_NAME}:"
  GUARD_STATUS=0
  python3 -c "
import json, sys
data = json.load(sys.stdin)
changes = data.get('Changes') if isinstance(data, dict) else None
if not isinstance(changes, list):
    sys.exit(4)
# A NextToken means a page this script did not fetch, so it cannot vouch for it.
if data.get('NextToken'):
    sys.exit(5)
destructive = False
for change in changes:
    rc = (change.get('ResourceChange') if isinstance(change, dict) else None) or {}
    action = str(rc.get('Action', '?'))
    replacement = str(rc.get('Replacement', ''))
    line = '  %-8s %s (%s)' % (action, rc.get('LogicalResourceId', '?'), rc.get('ResourceType', '?'))
    if replacement:
        line += ' replacement=' + replacement
    if action not in ('Add', 'Modify', 'Import') or replacement not in ('', 'False'):
        destructive = True
        line += '  <- DESTRUCTIVE'
    print(line)
if not changes:
    print('  (no resource changes)')
sys.exit(3 if destructive else 0)
" <<<"$CHANGESET_JSON" || GUARD_STATUS=$?

  case "$GUARD_STATUS" in
    0) ;;
    3)
      if [[ "${ALLOW_DESTRUCTIVE_CHANGES:-}" == "1" ]]; then
        warn "ALLOW_DESTRUCTIVE_CHANGES=1: executing a change set that removes or replaces resources."
      else
        error "Refusing to execute: the change set above removes or replaces resources (marked DESTRUCTIVE), and nothing was changed. Check BOOTSTRAP_STACK_NAME, CREATE_APEX_DNS_RECORDS and ADMIN_DOMAIN first. If the change is intended, re-run with ALLOW_DESTRUCTIVE_CHANGES=1. The change set is left for review: ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME}."
      fi
      ;;
    5) error "Refusing to execute change set ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME}: it lists more changes than one page (describe-change-set returned a NextToken), and this script does not page through them, so it cannot show that none is destructive. Nothing was executed, and ALLOW_DESTRUCTIVE_CHANGES=1 does not override this. Inspect every page of the change set by hand (CloudFormation console, or describe-change-set with --starting-token) and execute it yourself if it is intended." ;;
    *) error "Could not read change set ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME}, so nothing was executed." ;;
  esac

  # A change set for a new stack leaves it in REVIEW_IN_PROGRESS until executed.
  STACK_STATUS="$(aws cloudformation describe-stacks \
    --stack-name "$BOOTSTRAP_STACK_NAME" \
    --region "$AWS_REGION" \
    --query 'Stacks[0].StackStatus' \
    --output text)" \
    || error "Could not read the status of stack ${BOOTSTRAP_STACK_NAME}, so nothing was executed."
  # Allow-list: only a new stack (REVIEW_IN_PROGRESS) or a status from which
  # CloudFormation can execute an update change set goes on; anything else
  # (empty, None, unknown, *_IN_PROGRESS, *_FAILED) is refused.
  case "$STACK_STATUS" in
    REVIEW_IN_PROGRESS | CREATE_COMPLETE | UPDATE_COMPLETE | UPDATE_ROLLBACK_COMPLETE | IMPORT_COMPLETE | IMPORT_ROLLBACK_COMPLETE) ;;
    *)
      STATUS_TOKEN="unreadable"
      [[ "$STACK_STATUS" =~ ^[A-Z_]+$ ]] && STATUS_TOKEN="$STACK_STATUS"
      error "Refusing to execute: stack ${BOOTSTRAP_STACK_NAME} has status ${STATUS_TOKEN}, from which this script does not execute a change set, and nothing was changed. Check the stack in the CloudFormation console and re-run once it is in a *_COMPLETE state. The change set is left for review: ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME}."
      ;;
  esac
  if [[ "$STACK_STATUS" == "REVIEW_IN_PROGRESS" ]]; then
    # Creating a stack is an explicit act: a create is all Add actions, so
    # the guard above passes a mistyped stack name straight through.
    if [[ "${ALLOW_STACK_CREATE:-}" != "1" ]]; then
      error "Refusing to execute: stack ${BOOTSTRAP_STACK_NAME} does not exist, so this change set would CREATE it, and nothing was changed. A typo in BOOTSTRAP_STACK_NAME (or RESOURCE_PREFIX / APEX_DOMAIN) is the usual cause. For a genuine first bootstrap, re-run with ALLOW_STACK_CREATE=1. The change set is left for review: ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME}."
    fi
    warn "ALLOW_STACK_CREATE=1: creating stack ${BOOTSTRAP_STACK_NAME}."
    WAITER="stack-create-complete"
  else
    WAITER="stack-update-complete"
  fi

  info "Executing change set…"
  aws cloudformation execute-change-set \
    --change-set-name "$CHANGESET_ARN" \
    --region "$AWS_REGION" \
    || error "Executing change set ${CHANGESET_NAME} on stack ${BOOTSTRAP_STACK_NAME} failed."
  info "Waiting for ${WAITER}…"
  aws cloudformation wait "$WAITER" \
    --stack-name "$BOOTSTRAP_STACK_NAME" \
    --region "$AWS_REGION" \
    || error "Stack ${BOOTSTRAP_STACK_NAME} did not reach ${WAITER#stack-}; check its events in the CloudFormation console."
  success "Stack ${BOOTSTRAP_STACK_NAME} deployed."
fi

# ── Fetch outputs ──────────────────────────────────────────────────────────
info "Fetching stack outputs…"
OUTPUTS=$(aws cloudformation describe-stacks \
  --stack-name "$BOOTSTRAP_STACK_NAME" \
  --region "$AWS_REGION" \
  --query 'Stacks[0].Outputs' \
  --output json)

ROLE_ARN=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'RoleArn':
        print(o['OutputValue'])
        break
")

PREVIEW_ROLE_ARN=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'PreviewRoleArn':
        print(o['OutputValue'])
        break
")

BUCKET_NAME=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'ArtifactsBucketName':
        print(o['OutputValue'])
        break
")

CF_DISTRIBUTION_ID=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'PreviewDistributionId':
        print(o['OutputValue'])
        break
")

PREVIEW_URL=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'PreviewURL':
        print(o['OutputValue'])
        break
")

PROD_CF_DISTRIBUTION_ID=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'ProductionDistributionId':
        print(o['OutputValue'])
        break
")

PROD_URL=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'ProductionURL':
        print(o['OutputValue'])
        break
")

# ── Summary ────────────────────────────────────────────────────────────────
echo ""
success "Bootstrap complete!"
echo ""
echo "  ┌─────────────────────────────────────────────────────────────────┐"
echo "  │  Stack outputs                                                  │"
echo "  ├─────────────────────────────────────────────────────────────────┤"
echo "  │                                                                 │"
echo -e "  │  Role ARN:            ${YELLOW}${ROLE_ARN}${NC}"
echo -e "  │  Preview role ARN:    ${YELLOW}${PREVIEW_ROLE_ARN}${NC}"
echo -e "  │  Deploy role trust:   ${YELLOW}${DEPLOY_ROLE_TRUST}${NC}"
echo -e "  │  Artifacts bucket:    ${YELLOW}${BUCKET_NAME}${NC}"
echo -e "  │  Preview CF ID:       ${YELLOW}${CF_DISTRIBUTION_ID}${NC}"
echo -e "  │  Preview URL:         ${YELLOW}${PREVIEW_URL}${NC}"
echo -e "  │  Production CF ID:    ${YELLOW}${PROD_CF_DISTRIBUTION_ID}${NC}"
echo -e "  │  Production URL:      ${YELLOW}${PROD_URL}${NC}"
echo "  │                                                                 │"
echo "  ├─────────────────────────────────────────────────────────────────┤"
echo "  │  Next steps                                                     │"
echo "  ├─────────────────────────────────────────────────────────────────┤"
echo "  │                                                                 │"
echo "  │  1. Add these GitHub Actions secrets:                           │"
echo "  │     Repo → Settings → Secrets → Actions → New secret            │"
echo "  │                                                                 │"
echo -e "  │     Name:  ${YELLOW}AWS_ROLE_ARN${NC}"
echo -e "  │     Value: ${YELLOW}${ROLE_ARN}${NC}"
echo "  │                                                                 │"
echo -e "  │     Name:  ${YELLOW}AWS_PREVIEW_ROLE_ARN${NC}"
echo -e "  │     Value: ${YELLOW}${PREVIEW_ROLE_ARN}${NC}"
echo "  │                                                                 │"
echo -e "  │     Name:  ${YELLOW}PREVIEW_CLOUDFRONT_ID${NC}"
echo -e "  │     Value: ${YELLOW}${CF_DISTRIBUTION_ID}${NC}"
echo "  │                                                                 │"
echo -e "  │     Name:  ${YELLOW}PRODUCTION_CLOUDFRONT_ID${NC}"
echo -e "  │     Value: ${YELLOW}${PROD_CF_DISTRIBUTION_ID}${NC}"
echo "  │                                                                 │"
echo "  │  2. Remove old access key secrets (after verifying OIDC works): │"
echo -e "  │     Delete: ${YELLOW}AWS_ACCESS_KEY_ID${NC}"
echo -e "  │     Delete: ${YELLOW}AWS_SECRET_ACCESS_KEY${NC}"
echo "  │                                                                 │"
echo "  └─────────────────────────────────────────────────────────────────┘"
echo ""
