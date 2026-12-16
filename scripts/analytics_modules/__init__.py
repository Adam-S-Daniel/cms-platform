"""Optional analytics modules: extra jobs a site can turn on beside the daily rollup.

The rollup (scripts/analytics_rollup/) is the base: it always runs when
`cms.analytics` is set and writes counts only. Each module here is optional,
chosen by name in the site's _config.yml, and touches nothing the rollup
reads or writes:

    cms:
      analytics:
        modules:
          log_archive: scrambled-ips   # a long-term copy of the logs, IPs scrambled
          report: goaccess             # nightly reports shown in /admin/analytics/

A KIND is a slot (`log_archive`, `report`); an IMPLEMENTATION is one way to
fill it (`scrambled-ips`, `goaccess`). A site picks at most one
implementation per kind, or leaves the kind out. KINDS below is the whole
list: config.py accepts exactly these names and builds its error messages
from them.

What each kind promises, so implementations can be swapped:

  log_archive  Writes one gzip JSON-lines object per UTC day under
               `archive/<implementation>/v<N>/YYYY/MM/YYYY-MM-DD.jsonl.gz`,
               each line a CloudFront log record with the same field names
               as the raw logs, never rewritten once written. The report
               kind reads it as a source when it is there.
  report       Writes `reports/index.json` and one `reports/<N>d-<segment>.json`
               per window and segment in the engine-neutral shape
               report_schema.py describes, plus any engine files the index
               lists as downloads. /admin/analytics/ renders the neutral
               shape; it never needs to know which engine made it.

To add an implementation: a module here, a KINDS entry naming it, a test,
and the workflow steps gated on its name in
.github/workflows/analytics-rollup.yml (job `modules`). To remove one: the
same in reverse; sites that still name it then fail the settings step with a
message listing what is accepted. To turn a module off on one site: delete
its line from _config.yml (docs/SITE-ANALYTICS.md, Optional modules).
"""

# kind -> {implementation name: module under analytics_modules}
KINDS: dict[str, dict[str, str]] = {
    "log_archive": {"scrambled-ips": "log_archive_scrambled_ips"},
    "report": {"goaccess": "report_goaccess"},
}
