#!/usr/bin/env bash
# =============================================================================
# deploy.sh — Deploy the Sveltia CMS OAuth Proxy to AWS
# =============================================================================
#
# Prerequisites:
#   • AWS CLI v2  (aws --version)
#   • AWS SAM CLI (sam --version)
#   • AWS credentials configured (aws configure or IAM role)
#   • A GitHub OAuth App created at:
#       https://github.com/settings/developers → "OAuth Apps" → "New OAuth App"
#     Settings to use:
#       Application name:      <your-site> CMS
#       Homepage URL:          https://<your-site>
#       Authorization callback URL: (run this script once to get the URL, then update)
#
# Usage:
#   export GITHUB_CLIENT_ID=your_client_id
#   export GITHUB_CLIENT_SECRET=your_client_secret
#   bash deploy.sh
#
# Credentials (#518): both set replaces the stack's values. Both unset (or
# empty) on an update keeps the values the stack already has, so a code or
# AllowedOrigins change never needs the secret. A new stack needs both. One of
# the two set, a placeholder (the lines above, or the example file's all-x
# values), or a value with surrounding whitespace is refused before anything
# touches AWS.
#
# The secret is stored in SSM Parameter Store at /<STACK_NAME>/github-client-secret
# (#1196), written before the deploy: with credentials set it is replaced; with
# both unset an existing parameter is kept, and a stack from before #1196 has its
# secret moved there from the live function's environment (once).
#
# Cost: $0.00/month under AWS free tier (1M Lambda + 1M API Gateway requests).
# =============================================================================

set -euo pipefail

STACK_NAME="${STACK_NAME:?set STACK_NAME, e.g. example-com-oauth-proxy}"
FUNCTION_NAME="${FUNCTION_NAME:-${STACK_NAME}}"
AWS_REGION="${AWS_REGION:-us-east-1}"
SAM_S3_BUCKET="${SAM_S3_BUCKET:-}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:?set ALLOWED_ORIGINS, e.g. https://example.com}"
# The site's own registered domain. A '*' entry in ALLOWED_ORIGINS is accepted
# only at or beneath it (#535). A site-params.env written before that change may
# not carry it: add `export APEX_DOMAIN="<apex>"` there before redeploying.
APEX_DOMAIN="${APEX_DOMAIN:-}"
# "disabled" says the site deliberately has no preview sign-in, which silences
# the missing preview-* warning below (#524).
PREVIEW_SIGN_IN="${PREVIEW_SIGN_IN:-enabled}"
GITHUB_SCOPE="${GITHUB_SCOPE:-repo,read:user,workflow}"
# Repo identity for the Next-Steps backend snippet (already in site-params.env).
GITHUB_ORG="${GITHUB_ORG:-Adam-S-Daniel}"
GITHUB_REPO="${GITHUB_REPO:-<repo>}"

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

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The stamp the daily site stacks check compares (docs/SITE-ANALYTICS.md,
# "Keeping the stacks current"): a digest of lambda.py and template.yaml. It
# lands on the function's TEMPLATE_DIGEST variable, so a stamp-only change is a
# real update. Computed first: a digest that cannot be computed stops the
# deploy before any AWS call, the client secret's write included.
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TEMPLATE_DIGEST="$(PYTHONPATH="$REPO_ROOT/scripts" python3 -P -m analytics_stacks.digest --root "$REPO_ROOT" oauth-proxy)" \
  || error "Could not compute the template digest; nothing was deployed."
[[ "$TEMPLATE_DIGEST" =~ ^[0-9a-f]{64}$ ]] || error "The template digest is malformed; nothing was deployed."

# ── Validate the OAuth App credentials (#518) ─────────────────────────────
# Deploying a placeholder overwrites the live client secret and breaks every
# sign-in, so refuse the shapes this repo ships as examples: the all-x values
# in infrastructure/site-params.example.env and the Usage lines above. Never
# print a credential's value.
is_placeholder() {
  [[ "$1" =~ ^x+$ || "$1" == "your_client_id" || "$1" == "your_client_secret" ]]
}
for cred_var in GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET; do
  # A real id or secret never has surrounding whitespace, and a blank-looking
  # " " would otherwise count as set and replace the live value.
  if [[ "${!cred_var:-}" =~ ^[[:space:]]|[[:space:]]$ ]]; then
    error "${cred_var} starts or ends with whitespace, which would overwrite the live credential with a value GitHub rejects. Remove the whitespace, or make both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET empty to keep the deployed stack's credentials."
  fi
  if [[ -n "${!cred_var:-}" ]] && is_placeholder "${!cred_var}"; then
    error "${cred_var} is still the example placeholder, which would overwrite the live credential and break every sign-in. Set it to the OAuth App's real value, or leave both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET unset (or empty) to keep the deployed stack's credentials."
  fi
done
if [[ -n "${GITHUB_CLIENT_ID:-}" && -n "${GITHUB_CLIENT_SECRET:-}" ]]; then
  CREDENTIAL_MODE="set"
elif [[ -z "${GITHUB_CLIENT_ID:-}" && -z "${GITHUB_CLIENT_SECRET:-}" ]]; then
  CREDENTIAL_MODE="keep"
else
  only_set="GITHUB_CLIENT_SECRET"
  [[ -n "${GITHUB_CLIENT_ID:-}" ]] && only_set="GITHUB_CLIENT_ID"
  error "Only ${only_set} is set. Set both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to replace the stack's credentials, or leave both unset (or empty) to keep the ones it has."
fi

# The proxy refuses every login when ALLOWED_ORIGINS has no valid entry, so
# catch a bad value here instead of deploying a proxy nobody can sign in to.
# Same grammar as _origin_patterns in lambda.py: https:// origins, optional
# port, `*` allowed inside a host label, and only when every label after the
# one holding it is APEX_DOMAIN or a name beneath it. "The last two labels"
# is not a registrable-domain boundary (`*.co.uk`, `*.github.io`), and this
# script carries no Public Suffix List, so the site's own apex is the bound.
ORIGIN_RE='^https://[a-z0-9*-]+(\.[a-z0-9*-]+)+(:[0-9]{1,5})?$'
APEX_RE='^[a-z0-9-]+(\.[a-z0-9-]+)+$'
# Command substitution drops trailing newlines, so reject whitespace first.
if [[ "$APEX_DOMAIN" =~ ^[[:space:]]|[[:space:]]$ ]]; then
  error "APEX_DOMAIN starts or ends with whitespace and is not a domain name. Remove the whitespace and retry."
fi
APEX_DOMAIN="$(printf '%s' "$APEX_DOMAIN" | tr '[:upper:]' '[:lower:]')"
if [[ -n "$APEX_DOMAIN" && ! "$APEX_DOMAIN" =~ $APEX_RE ]]; then
  error "APEX_DOMAIN '${APEX_DOMAIN}' is not a domain name. Set it to the site's apex, e.g. example.com (no scheme, no '*', no trailing dot)."
fi
VALID_ORIGINS=0
HAS_PREVIEW_ORIGIN=0
IFS=',' read -r -a ORIGIN_ENTRIES <<<"$ALLOWED_ORIGINS"
for raw_entry in "${ORIGIN_ENTRIES[@]}"; do
  entry="${raw_entry#"${raw_entry%%[![:space:]]*}"}"
  entry="${entry%"${entry##*[![:space:]]}"}"
  [[ -z "$entry" ]] && continue
  entry="$(printf '%s' "${entry%/}" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$entry" =~ $ORIGIN_RE ]]; then
    error "ALLOWED_ORIGINS entry '${entry}' is not valid. Use comma-separated https:// origins, e.g. https://example.com,https://preview-*.example.com."
  fi
  host="${entry#https://}"
  if [[ "$host" == *'*'* ]]; then
    # The labels after the last label holding a '*'.
    after_star="${host##*\*}"
    fixed=""
    [[ "$after_star" == *.* ]] && fixed="${after_star#*.}"
    fixed="${fixed%%:*}"
    [[ -n "$APEX_DOMAIN" ]] \
      || error "ALLOWED_ORIGINS entry '${entry}' has a '*', which needs APEX_DOMAIN set to the site's own domain so the wildcard stays inside it. Add export APEX_DOMAIN=\"<apex>\" (e.g. example.com) to infrastructure/site-params.env, then run this again."
    if [[ "$fixed" != "$APEX_DOMAIN" && "$fixed" != *".${APEX_DOMAIN}" ]]; then
      error "ALLOWED_ORIGINS entry '${entry}' is not valid: a '*' may only stand for names inside APEX_DOMAIN (${APEX_DOMAIN}), e.g. https://preview-*.${APEX_DOMAIN}. A wildcard over another domain, or a public suffix such as co.uk or github.io, would hand the token to sites other people control."
    fi
    # What the per-PR preview admins (preview-prN.<apex>, preview-cms-<slug>.<apex>) need.
    if [[ "$host" == "preview-*.${APEX_DOMAIN}" || "$host" == "*.${APEX_DOMAIN}" ]]; then
      HAS_PREVIEW_ORIGIN=1
    fi
  fi
  VALID_ORIGINS=$((VALID_ORIGINS + 1))
done
[[ "$VALID_ORIGINS" -gt 0 ]] || error "ALLOWED_ORIGINS has no origin. Set it to e.g. https://example.com,https://preview-*.example.com"

# Without a preview entry an editor on a preview admin finishes GitHub consent
# and then waits on a popup that never hands back the token (#524).
case "$PREVIEW_SIGN_IN" in
  enabled)
    if [[ "$HAS_PREVIEW_ORIGIN" -eq 0 ]]; then
      warn "ALLOWED_ORIGINS has no https://preview-*.${APEX_DOMAIN:-<apex>} entry, so sign-in on the per-PR preview admins (preview-prN.${APEX_DOMAIN:-<apex>}) will hang after GitHub consent. Add it (with APEX_DOMAIN set), or set PREVIEW_SIGN_IN=disabled if this site deliberately has no preview sign-in."
    fi
    ;;
  disabled)
    [[ "$HAS_PREVIEW_ORIGIN" -eq 0 ]] \
      || error "PREVIEW_SIGN_IN=disabled, but ALLOWED_ORIGINS lists a preview entry. Remove one or the other."
    info "Preview sign-in: disabled (PREVIEW_SIGN_IN=disabled); preview admins cannot sign in"
    ;;
  *)
    error "PREVIEW_SIGN_IN must be 'enabled' (the default) or 'disabled', not '${PREVIEW_SIGN_IN}'."
    ;;
esac

# ── Keep the stack's credentials only on an update (#518) ─────────────────
# sam deploy sends every parameter missing from --parameter-overrides as
# UsePreviousValue on an UPDATE and drops it on a CREATE, so "keep" works only
# when the stack exists. Decide that here, the way sam does: a missing stack
# (or one stuck in REVIEW_IN_PROGRESS, which sam treats as missing) needs both
# credentials, and any other failure stops the deploy rather than guess.
if [[ "$CREDENTIAL_MODE" == "keep" ]]; then
  if STACK_STATUS="$(aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" \
    --region "$AWS_REGION" \
    --query 'Stacks[0].StackStatus' \
    --output text 2>&1)"; then
    if [[ -z "$STACK_STATUS" || "$STACK_STATUS" == "None" || "$STACK_STATUS" == "REVIEW_IN_PROGRESS" ]]; then
      error "GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are unset, and stack ${STACK_NAME} has no deployed credentials to keep. Set both to create it."
    fi
    [[ "$STACK_STATUS" =~ ^[A-Z_]+$ ]] \
      || error "Could not read the status of stack ${STACK_NAME} in ${AWS_REGION}, so the credentials cannot be kept safely. Re-run, or set both credentials."
  elif [[ "$STACK_STATUS" == *"Stack with id ${STACK_NAME} does not exist"* ]]; then
    error "GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are unset, and stack ${STACK_NAME} does not exist in ${AWS_REGION}. Set both to create it."
  else
    error "Could not tell whether stack ${STACK_NAME} exists in ${AWS_REGION}, so the credentials cannot be kept safely. Check the AWS session and network, then re-run."
  fi
  info "Credentials: keeping the stack's existing credentials (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are unset)"
else
  info "Credentials: setting credentials from the environment (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET)"
fi

# ── The client secret lives in Parameter Store, not the environment (#1196) ──
# An SSM SecureString (Standard tier, the AWS-managed key alias/aws/ssm: no
# cost). CloudFormation cannot create one, so it is written here, before sam
# deploy, and the function reads it by name. The value never appears on a
# command line or in output. put-parameter reads it as JSON from a private
# (0600, in a 0700 directory) temp file that is deleted as soon as the call
# returns. It is not piped on stdin: AWS CLI v2 cannot read file:///dev/stdin
# (it failed with "Invalid JSON received" on 2.35.15).
SECRET_PARAM="/${STACK_NAME}/github-client-secret"

# The temp directory is removed on every way out of the script, including an
# error, Ctrl-C and SIGTERM (SIGKILL cannot be caught).
SECRET_TMPDIR=""
remove_secret_tmpdir() {
  [[ -n "$SECRET_TMPDIR" ]] || return 0
  python3 -c 'import shutil, sys; shutil.rmtree(sys.argv[1], ignore_errors=True)' "$SECRET_TMPDIR"
  SECRET_TMPDIR=""
}
trap remove_secret_tmpdir EXIT
trap 'remove_secret_tmpdir; exit 130' INT
trap 'remove_secret_tmpdir; exit 143' TERM

put_secret_param() { # $1 names the shell variable holding the secret
  local dir rc=0
  # python3 makes the 0700 directory and 0600 file (no mktemp: the test PATH is sealed).
  dir="$(SECRET_VALUE="${!1}" python3 -c '
import json, os, sys, tempfile
d = tempfile.mkdtemp(prefix="oauth-proxy-secret-")
fd = os.open(os.path.join(d, "param.json"), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w") as f:
    json.dump({"Name": sys.argv[1], "Type": "SecureString", "Overwrite": True,
               "Value": os.environ["SECRET_VALUE"]}, f)
print(d)' "$SECRET_PARAM")" || error "Could not create a private temp file for the client secret."
  SECRET_TMPDIR="$dir"
  aws ssm put-parameter --region "$AWS_REGION" --cli-input-json "file://$dir/param.json" >/dev/null || rc=$?
  remove_secret_tmpdir
  [[ "$rc" -eq 0 ]] \
    || error "Could not write the client secret to Parameter Store (${SECRET_PARAM}). Check the AWS session and its ssm:PutParameter permission."
}

# Deploys fail forward: once written, the parameter is never rolled back. An
# interrupted sam deploy can still finish in CloudFormation, and a rollback
# racing it could delete the only copy of the secret. A re-run is safe.
SECRET_WRITTEN=0

fail_forward_notice() {
  [[ "$SECRET_WRITTEN" -eq 1 ]] || return 0
  echo "[ERROR] The deploy did not finish. Parameter Store already holds the secret you supplied (or the one migrated from the live function). Check the stack status with \`aws cloudformation describe-stacks --stack-name ${STACK_NAME}\`, then run this script again with the same credentials; it is safe to repeat." >&2
}

if [[ "$CREDENTIAL_MODE" == "set" ]]; then
  info "Credentials: writing the client secret to Parameter Store (${SECRET_PARAM})"
  put_secret_param GITHUB_CLIENT_SECRET
  SECRET_WRITTEN=1
else
  # Keep. The live value is the function's environment variable while it still
  # has one (a stack from before #1196): always copy that, even over an existing
  # parameter (a leftover from a rollback may be stale). Once the function no
  # longer has it, the parameter is the live value and is left alone.
  OLD_CLIENT_SECRET="$(aws lambda get-function-configuration --region "$AWS_REGION" \
    --function-name "$FUNCTION_NAME" \
    --query 'Environment.Variables.GITHUB_CLIENT_SECRET' --output text 2>/dev/null)" \
    || error "Could not read the live function ${FUNCTION_NAME} to check where its client secret is. Check the AWS session, or set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to write it."
  if [[ -n "$OLD_CLIENT_SECRET" && "$OLD_CLIENT_SECRET" != "None" ]]; then
    info "Credentials: migrating the client secret to Parameter Store (${SECRET_PARAM})"
    put_secret_param OLD_CLIENT_SECRET
    SECRET_WRITTEN=1
    unset OLD_CLIENT_SECRET
  elif PARAM_CHECK="$(aws ssm get-parameter --region "$AWS_REGION" --name "$SECRET_PARAM" \
    --query 'Parameter.Name' --output text 2>&1)"; then
    info "Credentials: the client secret is already in Parameter Store, leaving it untouched"
  elif [[ "$PARAM_CHECK" == *ParameterNotFound* ]]; then
    error "The client secret is not in Parameter Store (${SECRET_PARAM}) and the live function has none to migrate. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to write it."
  else
    error "Could not tell whether ${SECRET_PARAM} exists in Parameter Store, so the client secret cannot be kept safely. Check the AWS session and network, then re-run."
  fi
fi

# ── Move to script directory ──────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# ── The release this build comes from (#518) ─────────────────────────────
# /prod/health reports it so a person can name the live build. It is read
# from this checkout, never from the environment: the release tag when HEAD
# is exactly one (the delegating wrapper clones at platform.lock's tag),
# otherwise the commit. The probe compares the handler digest, not this.
if ! PROXY_RELEASE="$(git -C "$SCRIPT_DIR" describe --tags --exact-match HEAD 2>/dev/null)"; then
  PROXY_RELEASE="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || PROXY_RELEASE="unknown"
fi
[[ "$PROXY_RELEASE" =~ ^[A-Za-z0-9._/+-]{1,100}$ ]] || PROXY_RELEASE="unknown"

info "Deploying stack: ${STACK_NAME} to ${AWS_REGION} (platform ${PROXY_RELEASE})"

# ── sam build ────────────────────────────────────────────────────────────
info "Building SAM application…"
if ! sam build \
  --template-file template.yaml \
  --region "$AWS_REGION"; then
  fail_forward_notice
  exit 1
fi

# ── sam deploy ───────────────────────────────────────────────────────────
info "Deploying to AWS…"

DEPLOY_ARGS=(
  --template-file .aws-sam/build/template.yaml
  --stack-name "$STACK_NAME"
  --region "$AWS_REGION"
  --capabilities CAPABILITY_IAM
  --no-confirm-changeset
  --no-fail-on-empty-changeset
  --parameter-overrides
  "AllowedOrigins=${ALLOWED_ORIGINS}"
  "GitHubScope=${GITHUB_SCOPE}"
  "FunctionName=${FUNCTION_NAME}"
  "PlatformRelease=${PROXY_RELEASE}"
  "TemplateDigest=${TEMPLATE_DIGEST}"
)
# Omitted when unset: sam then keeps the stack's value on an update (or uses
# the template's empty default), and no '*' entry got past the check above.
if [[ -n "$APEX_DOMAIN" ]]; then
  DEPLOY_ARGS+=("SiteApex=${APEX_DOMAIN}")
fi
# Omitted in "keep" mode, so CloudFormation keeps the stack's current value.
# The secret is not a parameter any more: it is in Parameter Store (above).
if [[ "$CREDENTIAL_MODE" == "set" ]]; then
  DEPLOY_ARGS+=("GitHubClientId=${GITHUB_CLIENT_ID}")
fi
# The boundary the function's role carries (AWS access strategy). Omitted
# when unset, so an update keeps the deployed value; empty removes it.
if [[ -n "${PERMISSIONS_BOUNDARY_ARN+set}" ]]; then
  DEPLOY_ARGS+=("PermissionsBoundaryArn=${PERMISSIONS_BOUNDARY_ARN}")
fi

# Resolve S3 bucket for artifacts (SAM managed or pre-existing)
if [[ -n "$SAM_S3_BUCKET" ]]; then
  DEPLOY_ARGS+=(--s3-bucket "$SAM_S3_BUCKET")
else
  DEPLOY_ARGS+=(--resolve-s3)
fi

# Run as the CloudFormation service role when one is set. It must precede
# --parameter-overrides, which takes every word after it.
ROLE_ARGS=()
if [[ -n "${CFN_SERVICE_ROLE_ARN:-}" ]]; then
  ROLE_ARGS=(--role-arn "$CFN_SERVICE_ROLE_ARN")
fi

if ! sam deploy ${ROLE_ARGS[@]+"${ROLE_ARGS[@]}"} "${DEPLOY_ARGS[@]}"; then
  fail_forward_notice
  exit 1
fi

# ── Print outputs ────────────────────────────────────────────────────────
info "Fetching stack outputs…"
OUTPUTS=$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$AWS_REGION" \
  --query 'Stacks[0].Outputs' \
  --output json)

API_URL=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'ApiUrl':
        print(o['OutputValue'])
        break
")

CALLBACK_URL=$(echo "$OUTPUTS" | python3 -c "
import json, sys
outputs = json.load(sys.stdin)
for o in outputs:
    if o['OutputKey'] == 'CallbackEndpoint':
        print(o['OutputValue'])
        break
")

# ── Summary ──────────────────────────────────────────────────────────────
# Display-only: if GITHUB_REPO already contains "owner/repo", print it as-is;
# otherwise prefix it with GITHUB_ORG. Avoids mangled "org/owner/repo" output.
if [[ "$GITHUB_REPO" == */* ]]; then
  REPO_DISPLAY="${GITHUB_REPO}"
else
  REPO_DISPLAY="${GITHUB_ORG}/${GITHUB_REPO}"
fi

echo ""
success "Deployment complete!"
echo ""
echo "  ┌─────────────────────────────────────────────────────────────────┐"
echo "  │  Next steps                                                     │"
echo "  ├─────────────────────────────────────────────────────────────────┤"
echo "  │                                                                 │"
echo -e "  │  1. Update your GitHub OAuth App callback URL to:              │"
echo -e "  │     ${YELLOW}${CALLBACK_URL}${NC}"
echo "  │                                                                 │"
echo "  │  2. Update admin/config.yml in your repo:                       │"
echo "  │                                                                 │"
echo "  │     backend:                                                    │"
echo "  │       name: github                                              │"
echo -e "  │       repo: ${YELLOW}${REPO_DISPLAY}${NC}"
echo "  │       branch: main                                              │"
echo -e "  │       base_url: ${YELLOW}${API_URL}${NC}"
echo "  │       auth_endpoint: prod/auth                                  │"
echo "  │                                                                 │"
echo "  └─────────────────────────────────────────────────────────────────┘"
echo ""
