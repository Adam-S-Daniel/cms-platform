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
| Page | `theme/admin/analytics/` (`index.html`, `analytics.js`, `reports.js`, `trends.js`, `analytics.css`) and `theme/admin/analytics-nav-link.js` | Ships in the gem |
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

`analytics-rollup.yml` runs daily (06:17 UTC, dispatched by the fleet scheduler from the
site's `.github/scheduler.yml`) and on dispatch.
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

The reusable checks its scripts out at the commit it was called at, resolved
from `job.workflow_sha` as `oauth-proxy-build.yml` does (#424; its
`platform_ref` input is accepted but unused, and a checkout must never go
back to it, #283), and runs `scripts/analytics_rollup` with `python3 -P`, so
nothing is imported from the site checkout. Tests: `python3 -m pytest
scripts/analytics_rollup -q`, on fixture logs that use `example.com` hosts and
documentation IP ranges.

### API

`analytics-api/lambda.py` answers `GET /rollups/index.json`,
`GET /rollups/<YYYY-MM-DD>.json`, the report module's files under `/reports/`
and the trends module's under `/trends/` (`index`, `monthly`, `pages` and
`referrers`, a fixed list). A path is matched by an anchored regex, and a day
by a real date parse. Anything else, including
`..`, an encoded slash, a trailing slash or another prefix, is a 404 before
GitHub or S3 is asked.

It is served only at `https://analytics-api.<apex>`. The execute-api host is
turned off. Both sites enforce the admin Content-Security-Policy (checked
2026-12-14), whose `connect-src` allows `https://*.<apex>` and no
`execute-api` host, so a custom domain under the apex is what lets the page
call the API with no CSP change. The stack makes the certificate, the API
domain and the Route 53 record.

The API's route is throttled (burst 20, 10 a second, in
`analytics-api/template.yaml`), and the first request for each file also
costs a CORS preflight (the answer is kept 10 minutes). A throttled request comes back as 429, or 503 when the
function has no free capacity, without CORS headers, so the browser reports
a bare network error. The page therefore keeps at most four API requests
open at once, across its own day files and the report and trends sections,
and tries a refused or unanswered request again after 0.5, 1, 2 and 4
seconds. Only a request that fails every try shows "Analytics are
unavailable". Before this (Dec 2026), one refused request out of a page's
thirty-odd replaced jodidaniel.com's whole page with that notice.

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

## Optional modules

`scripts/analytics_modules/` holds parts a site can add on top of the daily
counts. Each module is one kind with named implementations, turned on in the
site's `_config.yml`:

```yaml
cms:
  analytics:
    api_url: https://analytics-api.<apex>
    modules:
      log_archive: scrambled-ips
      report: goaccess
      trends: athena
```

A kind left out is off. `analytics_modules/__init__.py` (`KINDS`) lists every
kind and implementation, and `config.py` refuses a name it doesn't know, or a module without the one it needs
(`REQUIRES`: `trends: athena` needs `log_archive: scrambled-ips`). The
modules run in their own job of `analytics-rollup.yml` (`modules`), so a
module that fails never stops the daily counts, and each module's steps stand
alone: removing one means deleting its steps, its file and its `KINDS` entry.
A second implementation of a kind (another report engine, say) is a new file
that writes the same output, and the site switches by name. One coupling is
deliberate: `report: goaccess` reads the archive's own layout
(`archive/scrambled-ips/v1/`) when that archive is on, so a new archive
implementation needs a matching reader in the report module. Turning
`cms.analytics` off altogether stops both jobs and leaves `archive/`,
`reports/` and `trends/` in the bucket; turning only `report` or `trends` off
removes its folder.

### log_archive: scrambled-ips

Keeps a copy of each day's logs after the raw logs expire, with every address
replaced. Each record keeps 11 fields (`scramble.FIELDS`: date, time, the
address as a pseudonym, method, path, status, referrer reduced to
`scheme://host/path`, user agent, host, content type, country). The
pseudonym is an IPv6
address in `fd00::/8` made with HMAC-SHA256 under a salt for that month. One
visitor keeps the same pseudonym for a month, so visits can still be counted,
and no pseudonym can be traced back once the month's salt is gone.

- Files: `archive/scrambled-ips/v1/YYYY/MM/YYYY-MM-DD.jsonl.gz`, one a day,
  written once and never replaced (the role can only add, with
  `If-None-Match`). Kept with no expiry.
- Salts: `archive-salts/scrambled-ips/YYYY-MM`, 32 random bytes made by the
  job, kept 40 days by the bucket's lifecycle and then deleted. A day whose
  month's salt is gone is skipped with a warning, never archived with a new
  salt.
- Each run archives every missing day from 88 to 2 days back, so the first
  run archives all that the raw logs still hold.
- To remove it: drop `log_archive` from `_config.yml`, then, if wanted, delete
  `archive/` from the bucket by hand. Nothing deletes it on its own.

### report: goaccess

[GoAccess](https://goaccess.io/) builds reports each night from the archive
(windows of 7, 30, 90 and 365 days) or, without the archive, from the raw logs
scrambled in memory first with a salt kept only for that run (7, 30 and 60
days, the longest the 90-day raw logs always cover). Every report is made
four ways and once for all of them: people, crawlers (known bots and plain
headless browsers), tests (Playwright and other test drivers, local
referrers, the e2e canary, and pages a test run names after itself:
`e2e-…-<run number>`) and scanners (clients asking for attack paths, a
WordPress plugin's or theme's own `readme.txt`, or many missing pages).
Reports end two days back, the newest day whose logs are complete.

- Files: `reports/index.json`, `reports/<N>d-<segment>.json` in a neutral
  shape (`report_schema.py`) that `/admin/analytics/` draws itself, and
  `reports/<N>d-<segment>.html`, GoAccess's own page. It must not open inside
  the admin site: the admin's content security policy allows no inline
  script, and the editor's GitHub token lives on that origin. "Open the full
  report" asks the API for `reports/<N>d-<segment>.link`, which answers a
  pre-signed S3 address good for 10 minutes (`VIEW_LINK_SECONDS`), and opens
  it in a new tab on the bucket's own host (`<bucket>.s3.amazonaws.com`), an
  origin that holds nothing else. A reload after 10 minutes shows S3's
  "expired" error; open it again from `/admin/analytics/`. The API's own
  `reports/<N>d-<segment>.html` answer stays an attachment with
  `Content-Security-Policy: sandbox`, for anyone who opens that address
  directly.
- The address panel and the full referring-URL panel are turned off, so no
  report lists even the scrambled addresses or one person's referring page.
  Referring sites are listed by domain.
- Turning it off removes `reports/` on the next run.

**Where GoAccess comes from.** `scripts/analytics_modules/goaccess/Dockerfile`
pins the image the upstream project publishes
(`docker.io/allinurl/goaccess`) by tag and digest. Nothing builds that file:
the workflow pulls the image on its `FROM` line, and a pull by digest gets
those exact bytes or fails. The pulled image is kept in the repository's
actions/cache under its digest, so Docker Hub is asked once per release, not
every night or every CI run: `report_goaccess pull --archive` loads the cached
copy when its digest matches and pulls (retrying with no runner login, then
backing off) only when it does not. Docker Hub refused CI pulls for an hour on
2026-12-16. Dependabot's docker ecosystem keeps the pin
current, 7 days after each release (`.github/dependabot.yml`; docker takes no
longer wait for a major release). The manifest-path allowlist names that
Dockerfile by exact path, so a bump auto-merges once `self-ci` passes, and
`self-ci` runs the end-to-end report test against the pinned image. Like any
platform change, a bump reaches the sites with the next release and consumer
bump.

**How GoAccess runs.** GoAccess parses text that anyone can put in a request
(paths, user agents, referrers), and the image's own libraries (Alpine's musl,
ncurses, OpenSSL, libmaxminddb) change only when upstream publishes a new
release. So it runs with nothing to reach (`report_goaccess.SANDBOX_FLAGS`):
no network, no Linux capabilities, `no-new-privileges`, a read-only root, the
job's user rather than root, 64 processes and 2 GB of memory at most, the feed
mounted read-only, and one empty scratch folder to write to. The job's AWS
credentials are removed from the step that starts it, and Docker passes the
container no environment. Its two output files are read only if they are
plain files under a size limit, and its JSON is treated as untrusted when
converted.

### trends: athena

Counts per month over the whole archive, for questions about months or years.
[Athena](https://docs.aws.amazon.com/athena/) runs SQL over files in S3, so
nothing is always on. It needs `log_archive: scrambled-ips`: the table covers
that archive only, and the raw logs, which hold real addresses, are never put
in Athena.

- **The stack** (`infrastructure/analytics/template.yaml`) adds the Glue
  database `<prefix_with_underscores>_analytics`, its table `requests` over
  `archive/scrambled-ips/v1/`, and the Athena workgroup `<prefix>-analytics`.
  The table gives each CloudFront field a plain column name (`cs(User-Agent)`
  is `user_agent`) and works its `month` partitions out from the folder names
  (partition projection), so it needs no crawler. The workgroup's settings win
  over a query's own: results go to `athena-results/` in the site's bucket,
  encrypted, and a query that would scan more than 1 GB is stopped.
- **The job.** `trends_athena.py` runs one query that groups identical
  requests, then classifies the groups in Python with `segments.py`, the code
  the GoAccess reports use, and counts a page view by the rollup's own rule
  (`page_view_path`). No rule is repeated in SQL. Every night rebuilds every
  file, so a changed rule applies to all of history. A table that stops
  matching the archive answers with nothing rather than an error, so the job
  lists the archive first and fails if an archived day, or any value for a
  column, is missing from the result.
- **Files** under `trends/`: `index.json`; `monthly.json` (page views and
  visitors per month and segment); `pages.json` (the top 100 pages by people's
  views, each with its first month and views per month) and `referrers.json`
  (the same for the top 50 referring domains). Every list runs along the same
  `months`, and the shape is the same for every site, so two sites' files can
  be laid side by side.
- **Not the same as the daily numbers above it on the page.** Those count test
  runs and scanners with an ordinary browser's user agent as people; trends,
  like the reports, take them out. All segments together equal the rollup's
  people and crawler views. A visitor is one pseudonym and browser in a month,
  and pseudonyms change monthly, so months can't be added up into one number
  of visitors.
- The page draws a chart once there are two months; before that it shows the
  numbers.
- Turning it off removes `trends/` on the next run. The table and workgroup
  stay in the stack and cost nothing.

#### Ad-hoc SQL in the Athena console

1. Sign in to AWS with the `admin` profile's role (`readonly` and
   `site-operator` can't start a query), open
   [Athena's query editor](https://us-east-1.console.aws.amazon.com/athena/home?region=us-east-1#/query-editor)
   (us-east-1) and choose the workgroup `<prefix>-analytics` at the top right.
   Not `primary`, which has neither the result folder nor the scan limit.
2. Choose the database `<prefix_with_underscores>_analytics` on the left.
3. Run a query. `month` is `YYYY/MM`; naming it makes Athena read only those
   folders. Nothing is sorted into segments here: these count every client.

```sql
-- Requests and clients per month
SELECT month, count(*) AS requests, count(DISTINCT client) AS clients
FROM requests GROUP BY month ORDER BY month;

-- One post's successful page requests per day since it went up
SELECT day, count(*) AS views
FROM requests
WHERE path = '/blog/2026/12/01/example/' AND method = 'GET' AND status IN ('200', '304')
GROUP BY day ORDER BY day;

-- Referring sites in one month
SELECT url_extract_host(referrer) AS site, count(*) AS requests
FROM requests
WHERE month = '2026/12' AND referrer <> '-'
GROUP BY 1 ORDER BY requests DESC LIMIT 50;
```

Results stay in `athena-results/` for 7 days. They can hold archive rows (a
pseudonym with a user agent), so don't paste them anywhere public.

## Privacy

- Raw logs hold visitor IPs and user agents. They stay in the private bucket:
  no public access on any axis, ACLs off (BucketOwnerEnforced), SSE-S3,
  TLS-only. They expire after 90 days.
- The scrambled archive (optional, above) is kept with no expiry. It holds no
  address, only a monthly pseudonym that can't be traced back once that
  month's salt is deleted after 40 days, and referrers cut to their path.
- Only counts leave the bucket. A rollup holds no IP, no user agent, no
  referrer URL (only its domain) and no per-visitor row. Rare values are
  grouped as `other`. GoAccess reports (optional, above) also list pages,
  referring sites by domain, and browser and system names, each with counts,
  but never an address, a full referring URL or a per-visitor row.
- Trends (optional, above) hold counts per month. A page or referring domain
  seen fewer than 3 times in a month is left out of that month and counted in
  `other`. The months are whole, so a page's monthly count also includes days
  when the daily file had folded it into `other`. The query result behind them does hold pseudonyms and user agents,
  as the archive does: it stays in the same private bucket for 7 days, where
  the API can't read it, and the job deletes its copy.
- Nothing about visitors reaches a GitHub repository, a CI log or a workflow
  summary. The job prints a status and counts, never an S3 key, a path, an
  IP or a referrer. A traceback's file paths are cut from the log, the
  bucket name is masked, and the S3 CLI runs with `--only-show-errors`; in
  the module steps its error text is dropped too, since it names keys.
  GoAccess's own error text is never printed, and nothing is saved as a run
  artifact.

## IAM grants

Each grant names its resources; none is `*`. Every new role takes the
`PermissionsBoundaryArn` parameter (default empty). `analytics-api/test_templates.py`
locks each grant below.

| Role | Trust | May |
|---|---|---|
| `<prefix>-analytics-rollup` | GitHub OIDC: `aud` `sts.amazonaws.com`; `sub` `repo:<owner>/<repo>:ref:refs/heads/main`; `job_workflow_ref` like `Adam-S-Daniel/cms-platform/.github/workflows/analytics-rollup.yml@refs/tags/v*` | `s3:ListBucket` on the bucket for `logs/*`, `rollups/*`, `archive/*`, `archive-salts/*`, `reports/*`, `trends/*` and `athena-results/*`; `s3:GetObject` on `logs/*`, `rollups/*`, `archive/*` and `archive-salts/*`; `s3:PutObject` on `rollups/*`; `s3:PutObject` on `archive/*` and `archive-salts/*` only with `If-None-Match` (add, never replace); `s3:PutObject` and `s3:DeleteObject` on `reports/*` and on `trends/*`; `athena:StartQueryExecution`, `athena:GetQueryExecution` and `athena:StopQueryExecution` on the workgroup `<prefix>-analytics`; `glue:GetDatabase` and `glue:GetTable` on the account's catalog, the site's database and its `requests` table; `s3:GetObject` and `s3:PutObject` on `athena-results/*`; `s3:GetBucketLocation` on the bucket |
| `<prefix>-analytics-api` | `lambda.amazonaws.com`, this account | `s3:GetObject` on `rollups/*`, `reports/*` and `trends/*`; `logs:CreateLogStream` and `logs:PutLogEvents` on `/aws/lambda/<prefix>-analytics-api` (30-day retention) |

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
- No Parquet, no KMS key and nothing always-on.
- Athena (`trends: athena`) bills per query: $5 per TB scanned, 10 MB at
  least, so a nightly query over a few MB a year costs under a cent a month,
  plus S3 list and read requests. Glue's catalog is free at this size. One
  query can cost half a cent at most, because the workgroup stops it at 1 GB.
- The modules add a few Actions minutes a night (GoAccess over a year of
  these sites' logs takes seconds) and the archive's storage, a few MB a
  year.

## Rollout

Every first deploy waits for Adam's go. None happens in a platform pull
request or a release. Once a site has the analytics stack secrets, later
redeploys follow each bump (Keeping the stacks current): routine ones
unattended, the rest at the `aws` environment.

1. The platform release and the consumer bumps. The bump seeds
   `analytics-rollup.yml` into each site, and it stays a no-op there until a site
   sets `cms.analytics`.
2. The AWS access strategy's CloudFormation service role (`cfn-site-<prefix>`)
   and boundary policy (`boundary-site-<prefix>`) exist (aws-estate). Both deploy
   scripts take them:
   - `CFN_SERVICE_ROLE_ARN` (or `--role-arn`) is passed to CloudFormation's
     `--role-arn` only when it is set.
   - `PERMISSIONS_BOUNDARY_ARN` goes to every role in the stack.
3. The first deploy that adds a permissions boundary to a site's stack must
   run under the `admin` profile, because the site's existing roles carry no
   boundary and the service role can change only roles that do. After that,
   deploys run under `site-operator`, with `CFN_SERVICE_ROLE_ARN` set to the
   `cfn-site-<prefix>` role ARN and `PERMISSIONS_BOUNDARY_ARN` set to the
   `boundary-site-<prefix>` policy ARN. Both analytics stacks are new, and every
   role in them is created with the boundary.
4. jodidaniel.com first, then adamdaniel.ai:

   ```bash
   GITHUB_REPO=<repo> APEX_DOMAIN=<apex> \
   CFN_SERVICE_ROLE_ARN=<cfn-site-<prefix> arn> PERMISSIONS_BOUNDARY_ARN=<boundary-site-<prefix> arn> \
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
7. Modules. The stacks must be built from the release that adds the
   modules (the new grants and the salt lifecycle rule). Once the site has
   the two analytics stack secrets (Keeping the stacks current, below), the
   bump deploys them; until then, redeploy both stacks by hand. Then add
   `modules:` under `cms.analytics` in `_config.yml` (see Optional modules).
   The next nightly run, or a dispatch, archives the days the raw logs still
   hold and writes the first reports. The nightly `currency` job skips the
   modules while either stack is out of date.

8. Trends. In this order:
   1. aws-estate's `site-deploy-bootstrap` stack must hold the Athena and Glue
      grants (the service role makes the database, table and workgroup; the
      boundary lets the rollup role use them). The owner redeploys it under
      the `admin` profile.
   2. Bump the site to the release that adds `trends`. Its stacks then need
      new resources, so the `Analytics stacks` run waits at the site's `aws`
      environment: approve it. Approved before step 1, the update is refused
      and rolled back; dispatch the workflow again after step 1.
   3. Add `trends: athena` under `modules:`. It can go in with the bump: until
      the stacks are current, the nightly `currency` job is red and the
      modules wait.

## Keeping the stacks current

A release can carry analytics scripts that need a newer stack than the one
deployed. Both stacks stay versioned with the rest of cms-platform (one tag),
and each is stamped with what it was built from (#1331).

**The stamp.** `scripts/analytics_stacks/digest.py`: sha256 over the stack's
files, each as `<path> <sha256 of its bytes>`, sorted. `<prefix>-analytics`
covers `infrastructure/analytics/template.yaml`; `<prefix>-analytics-api`
covers `analytics-api/template.yaml` and `analytics-api/lambda.py`. A test
fails if another deployed file lands in either folder without joining its
list. Both templates take `TemplateDigest` and `PlatformRelease`, and each
lands on a resource (the rollup role's `Description`; the API function's
`TEMPLATE_DIGEST` and `PLATFORM_RELEASE` environment), because a change set
that changes only parameters counts as "no changes". Both `deploy.sh` scripts
stamp the stack too.

**The check.** `scripts/analytics_stacks/check.py`, with the describe-only
role `gha-analytics-check-<prefix>`, compares each stack's `TemplateDigest`
with the digest of the platform commit the reusable runs at (resolved from
`job.workflow_sha`):

| State | Meaning | Fix |
|---|---|---|
| `current` | both stamps match | none |
| `stale` | a stamp is empty or differs | approve the waiting `Analytics stacks` run, or dispatch it |
| `blocked` | a stack is missing, not in a settled `*_COMPLETE` status, not deployed through `cfn-site-<prefix>`, or without `boundary-site-<prefix>` | the hand-deploy command the run prints |
| `drift` | a deployed `GitHubOrg`, `GitHubRepo`, `GitHubRepository` or `ResourcePrefix` does not match the repository or the `url` in `_config.yml` | a hand deploy with the right values (a change set keeps them) |
| `unknown` | the role secret is not set | a notice; nothing is gated |

**The gate.** `analytics-rollup.yml`'s `currency` job runs the check nightly.
`modules` runs only on `current` or `unknown`; on anything else `currency` is
red with the fix, and the scheduled-run health audit files it on the site's
`ci` issue. `rollup` never waits: the daily counts need no new grants. A
short gap is safe: the archive rebuilds the days it missed from the raw logs
(kept 90 days), and the report from the archive. But a missed day can be
archived only while its month's salt exists, and S3 deletes a salt 40 days
after it was made, so a longer gap can lose days for good.

**The deploy.** `analytics-stacks.yml`, from the thin caller
`examples/site/.github/workflows/analytics-stacks.yml` (a push to `main` that
changes `platform.lock`, and dispatch). When the check reads `stale`,
`scripts/analytics_stacks/deploy.py` makes one change set per stack, run by
`cfn-site-<prefix>`. Every parameter keeps its previous value except the two
stamps; a template that adds a parameter with no default stops the run. The
API is packaged with `aws cloudformation package` under a per-run prefix in
`<prefix>-cfn-artifacts/analytics-api/`, so a rollback never reads an
overwritten object.

- **Routine** change sets run at once, infrastructure first: every change is a
  `Modify` with `Replacement: False` and static evaluation, of an
  `AWS::IAM::Role`'s `Policies` or `Description`, or an
  `AWS::Lambda::Function`'s `Code` or `Environment`
  (`scripts/analytics_stacks/changeset.py`). The knock-on changes
  CloudFormation lists after one also pass: a resource whose every detail is
  a `Dynamic` reference to `<id>` or `<id>.Arn` of a resource that same
  change set updates routinely in place, on one of the wired-by-reference
  properties only (the HTTP API's `Body`, a stage's `ApiId`, the API
  mapping's `ApiId` or `Stage`, the event permissions' `FunctionName` or
  `SourceArn`, the function's `Role`). An in-place update keeps the name and
  ARN, so the reference does not change, and such a resource can be the
  cause of the next one in the chain. Two shapes that change nothing pass
  on any resource, both seen on the first real run and kept as test
  fixtures: a parameter's `Dynamic` `DirectModification` twin (passed over
  only beside a `Static` `ParameterReference` detail on the same path with
  identical before and after values and `RequiresRecreation`), and the
  removal or change of exactly `/Metadata/SamResourceId`, the label `sam
  build` (the hand deploy) writes and CI's `cloudformation package` does
  not, on a resource not being replaced; any other Metadata waits. The label
  pass applies to any resource type (ACM, logs and API Gateway included),
  a deliberate widening of the routine list: only the SAM CLI reads it.
- **Anything else** waits for Adam at the site's `aws` environment. That
  includes an `Add` or `Remove`, a replacement, a trust policy or boundary,
  the bucket, its policy or lifecycle rules, `AWS::Logs::*`, Route 53, ACM and
  API Gateway.
- **A removal or replacement** also needs a dispatch with
  `allow_destructive: true`.
- **An empty change set** is deleted; the other stack's change set, if
  any, goes on.
- **A superseded run.** Only the release `platform.lock` on `main` names
  deploys. Both deploy jobs read it before anything else, and the routine
  path again just before it executes; a run that no longer matches (queued
  behind a newer bump, re-run later, or approved late) deletes its change
  sets and ends green, so an older release never overwrites a newer one.
- **A collision.** Executing a change set deletes the others on that stack.
  When a run finds its change set gone, it checks again, and `current` counts
  as success.

The summary lists logical ids, actions, replacement flags and property
names, never ARNs, physical ids or the account id.

## The daily five-stack check

A site has five stacks, and only the analytics pair is deployed by a workflow.
`<prefix>-bootstrap`, `<prefix>-oauth-proxy` and `<prefix>-rum` are deployed by
hand, so nothing told anyone when a release left them behind (#1343).
`site-stacks-check.yml` (thin caller `examples/site/.github/workflows/
site-stacks-check.yml`, dispatched daily by the site's `scheduler.yml`
entry) reads all five through the same describe-only check role and compares
each with the platform release `platform.lock` pins. It deploys nothing.

**Stamps on the hand-deployed stacks.** Each takes `TemplateDigest` and
`PlatformRelease`, landing on a resource property (the bootstrap stack's
production deploy role `Description`, the RUM guest role's `Description`, the
OAuth proxy functions' `TEMPLATE_DIGEST` and `PLATFORM_RELEASE`
environment), so a stamp-only change is a real update. The digest covers the
stack's deployed files (`scripts/analytics_stacks/digest.py` takes
`bootstrap`, `oauth-proxy`, `rum`, `infrastructure` or `api`); a test fails when another
deployed file lands in a folder without joining its list. The three hand
`deploy.sh` scripts compute the digest first and stop before any AWS write
when they cannot.

**Which stacks are expected.** Bootstrap and OAuth proxy always. RUM only when
the site sets `analytics.cloudwatch_rum.app_monitor_id` (top level of
`_config.yml`). The analytics pair only when `cms.analytics` is set. A stack
that is absent and not expected is not a finding; one that exists is always
checked.

**Per-site role and boundary.** Each site deploys through its own
`cfn-site-<prefix>` role under `boundary-site-<prefix>`, and RUM's guest role
under `boundary-rum-guest-<prefix>`. A stack on any other role or boundary
reads `blocked`, and `deploy.py` refuses to deploy it. (One shared pair,
`cfn-site-stacks` and `boundary-site-stacks`, covered both sites until
December 28, 2026; it no longer exists.)

| State | Meaning |
|---|---|
| `current` | every expected stack matches |
| `stale` | a stamp is empty or differs |
| `drift` | an identity parameter differs: bootstrap `GitHubOrg`, `GitHubRepo`, `ResourcePrefix`, `ProductionDomainName`; OAuth proxy `SiteApex`, `FunctionName`; RUM `AppMonitorName`, `Domain` |
| `blocked` | a stack is missing, unsettled, or on an unexpected role or boundary |
| `unreadable` | the check role cannot assume or read the stacks (aws-estate's `site-deploy-bootstrap` is not yet deployed with the five-stack role) |

**The result.** The run stays green. A state other than `current` keeps one
open issue labelled `site-stacks` in the site repository, whose body is the
report: a table, and one hand-deploy command per stack to fix, written with
placeholder ARNs (the repository is public; take the real ones from
`site-deploy-bootstrap`'s outputs). A changed finding list edits the body and
adds one comment; an unchanged one adds nothing; `current` closes it. The run
fails only when the check itself cannot run (a script error or the issue API
refusing). The role secret is the same `ANALYTICS_STACKS_CHECK_ROLE_ARN`;
unset, the run is green with a notice.

**Hand deploys keep what is deployed.** `infrastructure/bootstrap/deploy.sh`
keeps the stack's deployed `HstsMaxAgeSeconds`, `HstsScope`,
`CreateApexDnsRecords`, `CreateOidcProvider`, `GitHubOrg` and `AdminDomainName`
when the caller sets none of `HSTS_MAX_AGE_SECONDS`, `HSTS_SCOPE`,
`CREATE_APEX_DNS_RECORDS`, `CREATE_OIDC_PROVIDER`, `GITHUB_ORG`, `ADMIN_DOMAIN`.
An explicit value wins; a new stack gets the default; a stack it cannot read
stops the deploy with nothing deployed. `ADMIN_DOMAIN=` (set, empty) still
removes the admin host, which is not the same as unset.

The roles are aws-estate's, per site, named outside the site prefix so
`cfn-site-<prefix>` cannot change them:

| Role | Trust | May |
|---|---|---|
| `gha-analytics-check-<prefix>` | `sub` `repo:<owner>/<repo>:ref:refs/heads/main`; `ref` `refs/heads/main`; the repository and owner ids; `job_workflow_ref` `analytics-rollup.yml`, `analytics-stacks.yml` or `site-stacks-check.yml` `@refs/tags/v*` | `cloudformation:DescribeStacks` on the site's five stacks (`<prefix>-bootstrap`, `-oauth-proxy`, `-rum`, `-analytics`, `-analytics-api`) |
| `gha-analytics-deploy-<prefix>` | `sub` the main branch or `environment:aws`; `ref` `refs/heads/main`; the ids; `job_workflow_ref` `analytics-stacks.yml@refs/tags/v*` | create change sets on the two stacks only with the site's `cfn-site-<prefix>` as the role (plus the Serverless transform); describe, run and delete them; describe the stacks; pass `cfn-site-<prefix>`; `s3:PutObject` on `<prefix>-cfn-artifacts/analytics-api/*` |

The unattended path relaxes aws-estate's per-change approval for routine
analytics deploys (aws-estate `docs/access-strategy.md`, principle 3's
exception). `boundary-site-<prefix>` caps any grant to that site's
resources. Set up a site as
`docs/CONSUMER-PROVISIONING.md` "Analytics stack roles and the `aws`
environment" says.

## Testing

| Command | What it covers |
|---|---|
| `python3 -m pytest analytics-api -q` | The handler: paths, authorization, cache, CORS, the token kept out of the log. Plus every IAM grant in both templates. Runs in its own step of `python-unit-tests`, because `oauth-proxy/` also has a `lambda` module and a `test_lambda.py`, and two such modules cannot share one pytest session. |
| `python3 -m pytest scripts/analytics_rollup -q` | Rollup aggregates on fixture logs, the `other` folding, gzip and array files, the index, settings parsing, a log that holds counts only, and scanner 404s kept out of the broken-links list |
| `python3 -m pytest scripts/analytics_modules -q` | Module settings, scrambling, segments, the archive's plan and files, the report conversion, the sandbox command, trends (the same numbers as the rollup and the reports, folding, a faked Athena, the table's columns against the archive's fields), and an end-to-end report from GoAccess itself: a local binary when one is installed, and the pinned image when it is pulled (`self-ci` pulls it and sets `ANALYTICS_REQUIRE_GOACCESS_IMAGE=1`, so there a missing image fails the test) |
| `npx playwright test --project=chromium-light ./analytics-trends-page.test.js` (in `e2e/`) | The Trends section: charts, segments, a path shown as text, a phone width, hidden without trends |
| `npx playwright test --project=chromium-light ./analytics-page-api-load.test.js` (in `e2e/`) | How the page reads the API: at most four requests open, a refused or unanswered request tried again, and the unavailable notice only once every try failed |
| `cfn-lint infrastructure/analytics/template.yaml analytics-api/template.yaml` | Both templates, in the `cfn-lint` lane |
