# Site analytics in /admin

A cookieless visitor-analytics page at `/admin/analytics/`, for the people who
can publish the site. The numbers come from CloudFront's own access logs, so
the public pages carry no script, no cookie and no banner, and every site is
measured the same way. A daily job turns the logs into small files of counts;
a small API hands those files to a signed-in editor.

Everything here is opt-in. A site that does not deploy the two stacks and set
`cms.analytics` changes nothing: no logging, no page, no link, and the daily
caller is a green no-op.

Approved plan: the Claude Doc "Admin site analytics: proposal" (2026-12-14),
with raw logs kept 90 days and access for everyone with push access.

## Design

```
CloudFront (production distribution)
  | standard logging v2, JSON, only the fields the rollup reads
  v
s3://<prefix>-analytics-logs/logs/YYYY/MM/DD/...       (private; expires after 90 days)
  | analytics-rollup.yml, daily, OIDC role <prefix>-analytics-rollup
  v
s3://<prefix>-analytics-logs/rollups/YYYY-MM-DD.json   (counts only)
s3://<prefix>-analytics-logs/rollups/index.json
  | analytics-api (Lambda <prefix>-analytics-api), GET only, GitHub check
  v
https://analytics-api.<apex>  <--  /admin/analytics/ (the editor's GitHub token)
```

| Piece | Where | What it is |
|---|---|---|
| Logging + bucket + rollup role | `infrastructure/analytics/template.yaml`, `deploy.sh` | Stack `<prefix>-analytics` |
| API | `analytics-api/` (SAM: `template.yaml`, `lambda.py`, `deploy.sh`) | Stack `<prefix>-analytics-api` |
| Rollup | `.github/workflows/analytics-rollup.yml` + `scripts/analytics_rollup/` | Reusable workflow; thin caller `examples/site/.github/workflows/analytics-rollup.yml` |
| Page | `theme/admin/analytics/` (`index.html`, `analytics.js`, `analytics.css`) and `theme/admin/analytics-nav-link.js` | Ships in the gem |
| Setting | `cms.analytics.api_url` in `_config.yml` | Injected as `window.CMS_ANALYTICS_API_URL` by both render paths |

### Why a stack of its own, not the bootstrap template

The approved plan put the bucket, the logging and the rollup role in
`infrastructure/bootstrap/template.yaml` behind an `EnableAnalytics`
condition. Measured on 2026-12-14, those resources alone take the minified
bootstrap template from 45,845 to 49,994 bytes, before their parameters and
outputs. `deploy.sh` sends that template inline, the AWS CLI's limit is
51,200 bytes, and `e2e/bootstrap-template-minify.test.js` holds it under
48,000 to leave room for fixes. So they live in `infrastructure/analytics/`,
which also keeps every role in that stack boundary-ready from the start.
Deploying that stack is the opt-in; it needs no condition.

### Logging

CloudFront standard logging v2 is three CloudFormation resources:
`AWS::Logs::DeliverySource` (log type `ACCESS_LOGS`, the distribution's ARN),
`AWS::Logs::DeliveryDestination` (the bucket ARN plus the `logs` prefix,
`OutputFormat: json`) and `AWS::Logs::Delivery` (`RecordFields`,
`S3SuffixPath: {yyyy}/{MM}/{dd}`). The template cites the AWS pages for each.
Facts that shaped it:

- The logging API lives in us-east-1, and a distribution can have one
  delivery source.
- A prefix on the destination ARN replaces CloudFront's default
  `AWSLogs/<account>/CloudFront/` path.
- `OutputFormat` is fixed when the destination is created.
- JSON, not Parquet: Parquet conversion is a paid CloudWatch vended-logs
  option, and these sites log far less than 1 GB a month.
- `RecordFields` names only `date`, `time`, `c-ip`, `cs-method`,
  `cs-uri-stem`, `sc-status`, `cs(Referer)`, `cs(User-Agent)`,
  `x-host-header`, `sc-content-type` and `c-country`. No cookies, query
  strings or request ids are ever written.
- The bucket policy is set by the template. AWS adds one itself only for a
  principal holding `s3:PutBucketPolicy`. It lets
  `delivery.logs.amazonaws.com` write `logs/*` only, conditioned on
  `aws:SourceAccount` and the stack's one delivery source, and it denies any
  request made without TLS.
- SSE-S3, not KMS: vended-log delivery to a KMS bucket needs a customer
  managed key with a `delivery.logs` key-policy statement.

Logging is on the production distribution only. The preview and admin
distributions are never logged, and the rollup counts only requests whose
host is the apex or `www.<apex>`.

### Rollup

`analytics-rollup.yml` runs daily (06:17 UTC in the caller) and on dispatch.
With no `date` input it rolls up the two days before today. CloudFront can
deliver a file up to 24 hours late, so each day is written twice, and the
second pass picks up late files. Each day is read from its own folder and the
next one, and only records whose `date` field is that day count.

What it counts, per UTC day:

| Field | Meaning |
|---|---|
| `page_views` | GET of an HTML page (status 2xx or 304), by a person, on the site's host, outside `/admin` |
| `uniques` | Distinct (IP, user agent) pairs among those views. The digest is salted per run and never written. |
| `bot_page_views` | The same views by a known crawler, a monitor or a scripted client. Kept apart from every other number. |
| `pages` | Top pages (paths; `/x/index.html` counts as `/x/`) |
| `referrers` | Referrer domains, minus the site's own and the admin host |
| `countries` | CloudFront's `c-country` (ISO code; `unknown` when absent) |
| `devices` | desktop, mobile or tablet, from the user agent |
| `browsers` | Browser family, from the user agent |
| `not_found` | 404 paths requested by people (a broken-link list) |

Every list folds values seen fewer than 3 times that day, and anything past
the top 100, into `other`. `index.json` keeps each day's three headline counts
for the last 400 days.

The reusable checks the platform out at `platform_ref`, as the other
reusables do, and runs `scripts/analytics_rollup` with `python3 -P`, so
nothing is imported from the site checkout. Tests: `python3 -m pytest
scripts/analytics_rollup -q`, on fixture logs that use `example.com` hosts and
documentation IP ranges.

### API

`analytics-api/lambda.py` answers two paths only:
`GET /rollups/index.json` and `GET /rollups/<YYYY-MM-DD>.json`. A path is
matched by an anchored regex and a real date parse. Anything else, including
`..`, an encoded slash, a trailing slash or another prefix, is a 404 before
GitHub or S3 is asked.

It is served only at `https://analytics-api.<apex>`. The execute-api host is
turned off. Both sites enforce the admin Content-Security-Policy (checked
2026-12-14), whose `connect-src` allows `https://*.<apex>` and no
`execute-api` host, so a custom domain under the apex is what lets the page
call the API with no CSP change. The stack makes the certificate, the API
domain and the Route 53 record.

## Authorization

The page sends the editor's existing GitHub token as
`Authorization: Bearer <token>`: the token from the reviews dashboards'
sign-in, or Decap's own session (`theme/admin/reviews/health.js` is the
model). The Lambda then checks it with GitHub:

1. `GET https://api.github.com/user`. A 401 or 403 answer means 401.
2. `GET https://api.github.com/repos/<owner>/<repo>`. The answer must carry
   `permissions.push == true`; anything else is 403. A 404 means the token
   cannot see a private repo.

That is the set of people who can publish through `/admin`. When GitHub
cannot answer, the API returns 502, and nothing is cached.

- The token is never logged, stored or returned. The function logs a fixed
  status line per request, and `test_lambda.py` asserts that the token never
  reaches the log.
- A verified token is remembered for 5 minutes, in this container's memory
  only, keyed by `sha256(token)`, with at most 256 entries. Refusals are
  never cached. So a page load costs two GitHub calls, not two per file.
- CORS allows exactly one origin: `https://admin.<apex>` when the site has an
  admin host (`ADMIN_DOMAIN`), otherwise `https://<apex>`. A request from any
  other origin gets 403 and no CORS headers. No wildcard, no credentials.
- No AWS credentials ever reach the browser, and there is no Cognito.

## Privacy

- Raw logs hold visitor IPs and user agents. They stay in the private bucket:
  no public access on any axis, ACLs off (BucketOwnerEnforced), SSE-S3,
  TLS-only. They expire after 90 days.
- Only counts leave the bucket. A rollup holds no IP, no user agent, no
  referrer URL (only its domain) and no per-visitor row. Rare values are
  grouped as `other`.
- Nothing about visitors reaches a GitHub repository, a CI log or a workflow
  summary. The job prints a status and counts, never an S3 key, a path, an
  IP or a referrer. A traceback's file paths are cut from the log, the
  bucket name is masked, and the S3 CLI runs with `--only-show-errors`.

## IAM grants

Each grant names its resources; none is `*`. Every new role takes the
`PermissionsBoundaryArn` parameter (default empty). `analytics-api/test_templates.py`
locks each grant below.

| Role | Trust | May |
|---|---|---|
| `<prefix>-analytics-rollup` | GitHub OIDC: `aud` `sts.amazonaws.com`; `sub` `repo:<owner>/<repo>:ref:refs/heads/main`; `job_workflow_ref` like `Adam-S-Daniel/cms-platform/.github/workflows/analytics-rollup.yml@refs/tags/v*` | `s3:ListBucket` on the bucket for `logs/*` and `rollups/*`; `s3:GetObject` on `logs/*` and `rollups/*`; `s3:PutObject` on `rollups/*` |
| `<prefix>-analytics-api` | `lambda.amazonaws.com`, this account | `s3:GetObject` on `rollups/*`; `logs:CreateLogStream` and `logs:PutLogEvents` on `/aws/lambda/<prefix>-analytics-api` (30-day retention) |

`job_workflow_ref` is a documented IAM condition key for GitHub's provider
([condition keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html#condition-keys-wif)).
It means only this reusable, called at a release tag, can assume the role. A
repository created after 2026-07-15, or one opted in to GitHub's immutable
subject format, has a different `sub` (`repo:<owner>@<id>/<repo>@<id>:...`).
Both current sites predate that format.

## Cost

- CloudFront charges nothing to turn standard logging on.
- Delivering the logs to S3 costs at most cents a month at these sites'
  traffic: CloudWatch vended-log delivery is priced per GB, and they write
  well under 1 GB.
- S3 storage, Lambda, API Gateway and Actions minutes cost cents, or fall
  within the free tier.
- No Athena, no Parquet, no KMS key and nothing always-on.

## Rollout

Every deploy waits for Adam's go. None happens in the platform pull request
or the release.

1. Platform pull request (this change), then a release and the consumer bumps.
   The bump seeds `analytics-rollup.yml` into each site, and it stays a no-op
   there.
2. Wait for the AWS access strategy's CloudFormation service role
   (`cfn-site-stacks`) and boundary policy (`boundary-site-stacks`)
   (aws-estate PR #8; not deployed as of 2026-12-14). Both deploy scripts take
   them:
   - `CFN_SERVICE_ROLE_ARN` (or `--role-arn`) is passed to CloudFormation's
     `--role-arn` only when it is set.
   - `PERMISSIONS_BOUNDARY_ARN` goes to every role in the stack.
3. The first deploy that adds a permissions boundary to a site's stack must
   run under the `admin` profile, because the site's existing roles carry no
   boundary and the service role can change only roles that do. After that,
   deploys run under `site-operator`, with `CFN_SERVICE_ROLE_ARN` set to the
   `cfn-site-stacks` role ARN and `PERMISSIONS_BOUNDARY_ARN` set to the
   `boundary-site-stacks` policy ARN. Both analytics stacks are new, and every
   role in them is created with the boundary.
4. jodidaniel.com first, then adamdaniel.ai:

   ```bash
   GITHUB_REPO=<repo> APEX_DOMAIN=<apex> \
   CFN_SERVICE_ROLE_ARN=<cfn-site-stacks arn> PERMISSIONS_BOUNDARY_ARN=<boundary-site-stacks arn> \
     bash infrastructure/analytics/deploy.sh
   GITHUB_REPO=<repo> APEX_DOMAIN=<apex> ADMIN_DOMAIN=admin.<apex> \
   CFN_SERVICE_ROLE_ARN=<...> PERMISSIONS_BOUNDARY_ARN=<...> \
     bash analytics-api/deploy.sh
   ```

5. In the site repository:
   - Set the secret `ANALYTICS_ROLLUP_ROLE_ARN` to the analytics stack's
     `AnalyticsRollupRoleArn` output.
   - Set the variable `ANALYTICS_BUCKET` only if the bucket is not
     `<apex with dots as hyphens>-analytics-logs`.
   - Add the following to `_config.yml`:

   ```yaml
   cms:
     analytics:
       api_url: https://analytics-api.<apex>
   ```

   The next deploy then shows "Analytics" in the editor's top bar. Reliable
   log delivery starts about four hours after logging is turned on, so the
   first rollup appears the next morning.
6. After about two weeks of data, decide whether CloudWatch RUM on
   adamdaniel.ai stays (`infrastructure/rum/`).

## Testing

| Command | What it covers |
|---|---|
| `python3 -m pytest analytics-api -q` | The handler: paths, authorization, cache, CORS, the token kept out of the log. Plus every IAM grant in both templates. Runs in its own step of `python-unit-tests`, because `oauth-proxy/` also has a `lambda` module and a `test_lambda.py`, and two such modules cannot share one pytest session. |
| `python3 -m pytest scripts/analytics_rollup -q` | Rollup aggregates on fixture logs, the `other` folding, gzip and array files, the index, settings parsing, and a log that holds counts only |
| `cfn-lint infrastructure/analytics/template.yaml analytics-api/template.yaml` | Both templates, in the `cfn-lint` lane |
