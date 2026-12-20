# Publishing UX — the status model, and how to streamline it

**Who the site serves:** two non-technical people who own the content and
never open GitHub (on jodidaniel.com, literally the owner and one helper).
Nothing may require them to read a workflow run, approve an environment gate
or reason about a pull request.

**Who this doc serves:** whoever next changes `theme/admin/`, the
editorial-workflow reusable, or a consumer's required checks.

Measurements were taken on Decap **3.15.1** (the shells now pin 3.17.3),
against a live instance driven by Playwright or read from the bundle's source
map; §6 is the recipe. Claims read from code rather than exercised against
production say so. §2 records the defects, §3 the model now in force, and §4
what shipped (all five phases, v0.1.96, plus later fixes).

## Contents

- [1. What an editor meets today](#1-what-an-editor-meets-today)
- [2. Findings](#2-findings)
- [3. The target model](#3-the-target-model)
- [4. Staged plan](#4-staged-plan)
- [5. Options considered and rejected](#5-options-considered-and-rejected)
- [6. Reproducing the measurements](#6-reproducing-the-measurements)
- [7. Related](#7-related)

---

## 1. What an editor meets today

There is no single answer to "is this on the website?". There are **nine**
overlapping notions of published, spread across four systems, and an editor
meets at least five of them in a normal afternoon.

| # | The thing | Where it lives | What it actually controls | Can the editor see it? |
|---|---|---|---|---|
| 1 | Workflow **status** — Draft / In review / Ready | Decap toolbar dropdown; stored as a `decap-cms/<status>` PR label | On this platform, **Ready publishes the entry** (see §2.1) | Yes — as a dropdown that looks like metadata |
| 2 | **Publish → Publish now** | Decap toolbar split button | Merges the entry's PR → deploy → live | Yes, once the entry is saved clean |
| 3 | The **Workflow board** (`#/workflow`) | Decap nav | The same three statuses again, as a kanban, with the same Ready gate worded differently (§2.1) | Yes, and it repeats the editor's unexplained rule |
| 4 | `published:` front matter | The entry's own fields (adamdaniel.ai posts/pages) | Whether Jekyll renders the page at all | Yes — as a toggle labelled "Published", next to a button labelled "Publish" (renamed "Show on site" in #636, then "Hidden", inverted, on 2026-12-09; §2.6, §3.7) |
| 5 | `publish_date` | The entry's own fields | A future date `publish-scheduled-posts.yml` flips `published` on (choosing one turns Hidden on since 2026-12-09) | Yes |
| 6 | Site-level gate — `site_live` (jodidaniel.com) | `_data/settings.yml`, one collection | Hides **every** bio section on the live site | Only if she opens that one collection |
| 7 | The **required status checks** (nine in `consumer-main`) | The consumer's branch ruleset | Whether the merge is allowed to happen at all | **No** |
| 8 | The manual **`regression-review`** environment gate | GitHub Environments | Parks the publish indefinitely, awaiting a human with repo access | **No** |
| 9 | **deploy-production** | GitHub Actions | The last 1–2 minutes, after the merge | Partly — the deploy-status pill, which only starts *after* the merge |

Rows 1–6 are things an editor is asked to operate. Rows 7–9 are things that
silently decide whether operating rows 1–6 had any effect.

### The chain a single click sets off

```
Save          → commit on cms/<collection>/<slug>, PR opened, label decap-cms/draft
Publish now   → PUT /pulls/N/merge  → 422 (branch ruleset)
                → publish-via-auto-merge.js adds label cms/ready
                → cms-editorial-workflow.yml: auto-merge-when-ready arms auto-merge
                → the required checks run                  ~5–15 min, NO signal in /admin
                   └ visual-regression may park on a human gate   ← can stop here forever
                → merge to main
                → deploy-production                        ~1–2 min, deploy pill shows this part
                → live
```

---

## 2. Findings

Each was reproduced deliberately; a finding read from code says so.

### 2.1 The same action is gated on Ready on two surfaces — and neither says so until it refuses

Decap refuses to publish an entry whose status is not Ready, on both surfaces
that publish, and says so only after the refusal:

- **Workflow board:** `WorkflowList.requestPublish` alerts *Only items with a
  "Ready" status can be published…* and returns; a Ready card gets a second
  `confirm()`.
- **Entry editor:** the Publish dropdown renders at any status, but
  `handlePublishEntry` alerts `editor.editor.onPublishingNotReady` (*Please
  update status to "Ready" before publishing.*) unless the status is Ready.
  (The gate is in the handler, not the render condition; an editor hit it on
  2026-10-05, see phase 3.)

The three words ("Draft", "In review", "Ready") read as a private
note-to-self. Decap's one explanation string, `statusInfoTooltipDraft`,
renders only under `useOpenAuthoring`, which this platform does not use.

### 2.2 "Status: Ready" is an undisclosed publish button

Decap's `setPullRequestStatus` relabels the PR `decap-cms/pending_publish`;
`cms-editorial-workflow.yml`'s `auto-merge-when-ready` job fires on that label
and enables auto-merge; the PR merges itself once the required checks pass,
and deploys. So there were **two doors to production** and only one was
labelled. (Read from the bundle and the reusable's `if:`; not exercised
against a consumer's production repo.)

### 2.3 The notice pointed at the Publish button covered the Publish button

`publish-step-hint.js` first shipped as a `position: fixed`, top-center,
`pointer-events: none` banner. On a live 3.15.1 admin it covered 68% of
Publish and up to 47% of Status at 1280–1440 wide, and overlapped controls at
each measured width from 1024 to 2000 (1024, 1280, 1440, 2000); it overlapped nothing at 3000×1500 or 393×852.
Why nothing caught it, both now guarded:

- **`pointer-events: none` defeats a hit-test guard.** `expectReachable`
  (`e2e/ui-visibility.js`) asks `elementFromPoint`, which answers "can they
  click it", not "can they read it". `expectNoInjectedOverlap` asks the
  geometric question.
- **The `@admin-read` matrix runs at 3000×1500 and 393×852**, the only two
  widths with zero overlap. `e2e/admin-no-occlusion.spec.js` pins laptop
  widths for that reason.

**Rule: no shim paints a `position: fixed` overlay over the toolbar**; Decap's
editor toolbar is itself `position: fixed; top: 0`. Lint-locked in
`e2e/admin-329-shims.test.js`.

### 2.4 A five-to-fifteen-minute operation reports for fourteen seconds, then reports failure

Before phase 4, after "Publish now": `publish-via-auto-merge.js` showed a
toast for **14 s**; Decap's `publishUnpublishedEntry` catch (fed the shim's
deliberate 422) flashed a red **"failed to publish"** for 8 s; then nothing
for 5–15 minutes, because `deploy-status-pill.js` polls GitHub Deployments,
which `deploy-production` registers only **after the merge**.

### 2.5 The Publish control disappears while you have unsaved changes

`renderWorkflowControls` renders the publish dropdown only under
`!hasChanged`: type one character and Publish is gone, unexplained.

### 2.6 "Published" the toggle and "Publish" the button are different things

On adamdaniel.ai an entry can be merged and deployed yet render nowhere,
because its front matter says `published: false` (the switch is now labeled
"Hidden" and is on for such an entry, §3.7). jodidaniel.com has the site-level version:
`site_live: false` hides every section, discoverable only inside one
collection.

**One meaning per word (#1177).** Even after the rename, the owner read the
Publish button and the "Show on site" switch as the same action, because
"Draft" and "Publish" each named more than one thing. Every surface now keeps
to this table, and `e2e/publish-words-lint.test.js` (platform YAML) and
jodidaniel.com's `scripts/verify-build-artifacts.rb` (its seam) fail a field
label that says "publish" (other than Publish Date) or a `published` label,
hint, filter or summary that says "draft":

| Word | Means only | Never used for |
|---|---|---|
| **Publish** | The button. It sends saved changes to the site. | A field label, a list filter, the PDF switch ("Let visitors download this PDF") |
| **Draft** | Saved changes that have not been published. | An item with the switch off |
| **Hidden** / **shown** | The state of the Hidden switch (`published`, inverted). | Unpublished changes |

So the posts summary marks a hidden post " — Hidden" (it said
" — DRAFT"), the posts filters are "Shown on site" / "Hidden", every list's
chip reads "Hidden" for a hidden entry with nothing waiting to publish
(and only "Draft" when it also has unpublished changes, §3.1), and the New
mentions page offers "Add and show on site" / "Add, but keep it hidden".

**The switch is called Hidden (2026-12-09).** With the switch labeled "Show
on site", one state had two names: the list said "Hidden" and the switch said
"Show on site, off". The owner asked for one word. The `hidden-switch` widget
(`hidden-switch.js`) is Decap's own switch with the value inverted on the way
in and out: on writes `published: false`, off writes `published: true`, and
only an explicit `false` reads as on, so an entry without the key (which
Jekyll renders) shows it off. The stored key stays Jekyll's own, so no
content file changed and Jekyll still leaves hidden entries out of the build.
`default: true` in a field is the stored value: posts and pages now start
shown, like every site collection (they started hidden, so Publish looked
like it did nothing). The widget wraps Decap's switch in an element carrying
`data-cms-hidden-switch`, which `switch-state-line.js`, `live-url-derive.js`
and `e2e/cms-editor-ui.js` read to know that `aria-checked="true"` means
hidden; a seam that still declares `{ name: published, widget: boolean }`
reads straight, as before. Seam usage:
`{ name: published, label: Hidden, widget: hidden-switch, default: true }`.
A seam can name the widget only once its site runs a release that has it, so
a site renames its switch in a pull request right after that bump.

**Hidden and Publish Date never disagree (2026-12-09).** A post's Publish
Date means "hidden until then, shown from then on", and two states
contradicted it: a future date with Hidden off put the post on the site
early, and the date left in the file after the daily job showed the post
made the next run show it again whenever someone hid it. `publish-date-rules.js`
(posts only; the job scans `_posts/`) applies four rules: choosing a future
date turns Hidden on; turning Hidden off clears the date; turning Hidden on
clears a date that has passed; and every save (a Decap `preSave` listener)
hides a post with a future date and drops a passed or empty date from a shown
one. A hidden post whose date has passed keeps it until the job runs. Rule 1
takes back its own hide: if the date is cleared or moved into the past before
anyone touches the switch or the post is saved, Hidden goes back off (after a
save or a reload, Hidden is the saved state and only the switch changes it),
and the script does not read that change as the editor turning Hidden off
(rule 2 would wipe the date being typed). Decap does not reload the form
after a save, so on a post that already existed the form shows what the save
check changed only after a reload; the file is right either way. Rules 1-3
change the open entry through Decap's `CMS.editor`
(`onEditorChange`/`applyFieldPatch`), which upstream marks experimental; the
bundle is pinned by version and SRI hash, and `e2e/publish-date-rules.test.js`
fails if a re-pinned bundle drops it. Without it only the save check runs.
When `scripts/publish_scheduled_posts.py` shows a post it also moves the
Publish Date into `date` (the date the site shows, so a scheduled post is
dated the day it went live; owner decision 2026-12-09) and removes
`publish_date`. The browser check is in `cms-editorial-workflow.spec.js`.
Hidden is the first field of posts and pages, as in both sites' own
collections; on posts, Publish Date sits right after Date, never above it:
Decap names a new file after the first datetime field called `date`,
`publishDate` or `publish_date`, so an empty Publish Date above Date named
every post after today (`e2e/publish-date-rules.test.js` locks the order).

**The switch is the one way to take an entry off the site (2026-12-09).**
Decap's "Published ▾ → Unpublish" was a second way, and it did not do what
its tooltip said: decap-cms-core's `unpublishPublishedEntry` deletes the
entry and re-files it with status `pending_publish`, which is the
`decap-cms/pending_publish` label `cms-editorial-workflow.yml`'s
auto-merge-when-ready arms on, so the "unpublished" entry publishes itself
again. It also left the entry reading "Draft" for what was really "Hidden".
`publish-button.js` CSS-hides the item and swallows a selection that arrow
keys still reach (`e2e/publish-button-hides-unpublish.test.js`); Duplicate
stays. Every content collection on both sites carries the switch, so no
entry type loses a way to hide an item without deleting it.

The switch also says its own state in words. `switch-state-line.js` appends
one line inside each `published` and `pdf_public` switch's wrapper (Hidden:
"On: visitors never see this item, even after you publish." / "Off: visitors
see this item once you publish."; a plain `published` boolean keeps "On:
visitors see this item once you publish." / "Off: hidden. Visitors never see
this item, even after you publish."; "On: visitors can download this PDF
once you publish." / "Off: the PDF stays private."), as the switch's
`aria-describedby` and a polite live region, set with `textContent` only. The
noun is "post" or "page" on those collections and "item" elsewhere.

### 2.7 A publish can park on a gate no editor can even see

`visual-regression / approve-regression` is a **required** context on
`consumer-main`, and `visual-regression.yml` routes it through the manual
`regression-review` environment whenever any page differs visually, including
changes a visitor would never notice (`docs/OPERATIONS.md`, "Approving
`regression-review` on a render-neutral PR"). To an editor: pressed Publish,
nothing happened, no error, forever. The remedy lives in GitHub Actions or
`/admin/reviews/`.

### 2.8 Preview and production look identical, and the tell is the smallest thing on screen

On `preview-pr220.jodidaniel.com/admin` the only difference from production
was a 0.65rem corner pill (`PREVIEW: <branch> <sha>`), while a full-width
banner told the reader to publish. *Nothing you do here reaches the website*
was the smallest thing on screen.

### 2.9 There are three status vocabularies for three states

- Editor toolbar: `Draft` / `In review` / `Ready`
- Workflow board columns: `Drafts` / `In Review` / `Ready`
- `statusDescriptions` in core: `Draft` / `Waiting for Review` / `Waiting to go live`

Plus the platform's own posts-list pill (`Published` / `Draft` / `Scheduled`),
which is derived from the `published` front-matter field — row 4 above, a
different axis entirely, using one of the same words.

### 2.10 On a preview environment, Publish was a silent no-op (#371)

The §2.7 failure class ("pressed Publish, nothing happened, no error,
forever") on a preview admin. `deploy-preview.yml` runs
`scripts/patch-preview-config.sh`, which deliberately points the preview
admin's `backend.branch` at the PR head, so Decap opens its editorial PR
against a feature branch and `cms-editorial-workflow.yml` labels it
`cms/preview-only` (§3.6).

Measured on jodidaniel.com [#233](https://github.com/jodidaniel/jodidaniel.com/pull/233)
(2026-08-31): `auto-merge-when-ready` succeeded in 4 s, `editorial /
validate-content` passed, and the PR sat `mergeable_state: blocked` until an
admin merged it by hand. Four seconds meant native auto-merge armed (the
preview-only fallback that polls and merges explicitly takes minutes), so the
base was protected: `repo-settings.yml`'s `cms-feature-branches` ruleset
(`refs/heads/cms/**`, `claude/**`, `feat/**` and more) required
**`validate-content`**, a context nothing publishes. The check run is
`editorial / validate-content` (caller job id `editorial` + reusable job id),
as `consumer-main` already spelled it. A required context nothing reports
never goes green, and only admins with `bypass_actors` ever moved such a PR,
so nobody who could merge saw the wall.

What it generalizes to:

- **Lock a required context to what would EMIT it.**
  `cms-automerge-nudge.test.js` compares two lists with each other; both could
  name an unpublishable context. `e2e/ruleset-context-publishable.test.js`
  joins each context to the workflow that emits it.
- **It is latent whatever the live state:** `scripts/audit-repo-settings.js
  --fix --yes` PUTs the manifest, so a bad context goes live at the next
  reconcile.
- **`armed` must not be believed indefinitely** (§3.4).

### 2.11 A pattern error blocked Save and Publish with no feedback (#730)

A field with `pattern: [regex, message]` that fails blocks Save and Publish,
and Decap says nothing where the editor clicked. This is **Decap core, not
this repo**: `persistEntry` raises `ui.toast.missingRequiredField` only when a
field error has type `PRESENCE`; a `PATTERN` error just rejects the save, and
the message sits under the field. Decap's English `regexPattern` phrase
(`%{fieldLabel} didn't match the pattern: %{pattern}.`) also wrapped the
site's own sentence, which usually ends in a period (hence "..") and was
upper-cased by Decap's error styling (`/pages/about/` read `/PAGES/ABOUT/`).

`theme/admin/validation-feedback.js` (all three shells, deferred after
`decap-cms.js`) works around it through public surfaces only, each a silent
no-op if Decap changes it:

- rewrites the phrase to `%{fieldLabel}: %{pattern}` via
  `CMS.getLocale('en')` and turns off upper-casing for
  `[class*="ControlErrorsList"]`; so a site's `pattern` message should be a
  complete sentence with its own final punctuation;
- after Save or Publish (click, or Enter/Space on a `role="menuitem"` item,
  since react-aria-menubutton selects on `keydown` with no `click`), scrolls
  to the first field error and toasts its message, naming and opening a list
  row when the field is in one ("Item 2 (Beta): URL: ...") (#750);
- stands down only for a Decap toast that appeared *after* the click, and
  closes a leftover "missed a required field" toast (matched in every locale
  Decap ships) but leaves any other error toast open (#752);
- places the toast on the screen edge away from the field, passes clicks
  through except its "Dismiss" button (at least 24×24 px, 44×44 on touch);
- moves focus to the first failing input only for a trusted (`isTrusted`),
  non-`repeat` event, since `autosave-on-hide.js` clicks Save from script and
  must not steal focus while the editor types. A real `<button>` is skipped by
  the `keydown` listener (its own Enter fires a click, so Save reports once),
  and focus moves to the field even when Decap raised its own toast.

Under `publish_mode: editorial_workflow` Decap's Publish never validates; that
path exists only in simple mode, which `e2e/cms-validation-feedback.spec.js`
selects by rewriting `config-test.yml`. Unit test:
`e2e/validation-feedback.test.js`. The shim can go if Decap adds a toast for
non-presence errors.

---

## 3. The target model

Three principles, then the model.

1. **One question, one answer, one control.** For any entry an editor should
   be able to answer "is this on the website?" from one badge, and change it
   with one button.
2. **Never claim done before it is done, and never claim failure when it is
   working.** A 10-minute operation gets a 10-minute progress state.
3. **Only ever show a control that does something the editor can do.** A
   status that is really a publish trigger, a board with a different rule, a
   gate only a maintainer can clear — each is worse than absent.

### 3.1 One status per entry, one word each, everywhere (2026-12-09)

Every entry, in every collection list, in search results and in the editor
bar, has exactly one status, said in one word and one color
(`STATUS`, `STATUS_LABELS`, `STATUS_TONES` in `entry-status-model.js`):

| Status | Means | Derived from | List chip |
|---|---|---|---|
| **Draft** | Saved changes that are not on the site yet | Open `cms/*` PR, auto-merge not armed (Decap's Draft, In review and Ready alike) | Draft |
| **Publishing… (about N minutes left)** | Publish pressed, on its way | PR armed or merged, deploy not finished | Publishing… |
| **Needs attention** | Something stopped it | A required check failed, a merge conflict, a stall, or a park on the review gate | Needs attention |
| **Live** | On the site | Nothing pending, and Hidden is off (or the collection has no switch) | none |
| **Hidden** | Kept off the site on purpose | Nothing pending, and Hidden is on | Hidden |
| **Scheduled for &lt;date&gt;** | Appears on its own on that date | Nothing pending, Hidden on, a future `publish_date` (posts only: `scripts/publish_scheduled_posts.py` scans `_posts/`) | Scheduled for &lt;date&gt; |

Pending work outranks the switch: a hidden entry with saved changes is
**Draft**, and the bar's sentence says it will stay hidden. Only once nothing
is pending does the switch decide between Live, Hidden and Scheduled
(`statusFor`). There are no modifiers: an earlier version showed Hidden and
Scheduled as extra chips beside the badge, which put two or three statuses on
one card and called a hidden post "Live". The badge keys
(`live`/`draft`/`going-live`/`needs-attention`) stay as the pipeline state
behind the status, in the bar's `data-state`; `data-status` carries the
status.

Draft and Hidden stay two words because they are two situations with two
fixes. Draft is unfinished work: press Publish. Hidden is a finished item kept
off the site: turn the switch on. jodidaniel.com keeps dozens of media items
hidden on purpose; calling them Draft would make the list read like that many
pending tasks.

The list draws the chip from the card's own entry, read off the React props
on the card's `<li>` (`entryFromCard`), so it knows Draft and the switch
without a GitHub call, on every collection of every site with no
configuration. A card whose entry cannot be read keeps Decap's own badge.
Decap's "Unpublished Entries" heading is hidden: the chip already says Draft.
`e2e/cms-list-status-chip.spec.js` drives the real bundle to prove it.

And one **site-level banner**, permanent while it applies, on every screen of
the admin: *"The whole site is in coming-soon mode — nothing you publish is
visible to the public yet."* with the one control that changes it. A site can
be gated for months; discovering that from a boolean inside one collection is
not a reasonable thing to ask of anyone.

### 3.2 Two verbs

- **Save** — private, reversible, no consequence, always available. Copy
  never implies anything reached the website.
- **Publish** — one button, one click, one confirmation naming the URL and
  the ETA. Never a dropdown, never a second menu, never a status change.

"In review" is not a third verb, because on a two-person team nothing
consumes it: there is no notification, no queue, no reviewer. What that pair
actually does is *send each other a link*. So the review affordance is
**"Copy a preview link"**, which the per-PR preview environment already
builds — a real action with a real artefact, replacing a status nobody reads.

### 3.3 One place statuses live

The Workflow board is hidden on production (phase 2). It repeated the
unexplained Ready gate (§2.1), showed #329.9's contradictory badges, and
offers nothing the per-entry badge does not.

### 3.4 A publish that stops must stop saying it is in flight (#371)

`armed` (a `cms/ready` label, or native auto-merge enabled) used to read as
**Going live…** for as long as the tab stayed open, whatever broke.

A PR that is armed, has at least one check run, none incomplete, nothing red,
no conflict and no review-gate park has **nothing left to wait for**; still
open, its merge is not coming. That fact holds whatever the cause (§2.10's
unpublishable context, the nudge's `automated-test` scoping, or anything
else). Native auto-merge fires a moment after the last check, so
`publish-progress.js` reports `settledSince` (when the condition began
holding, reset on any change of PR or head sha) and `entry-status-model.js`
applies `STALL_GRACE_MIN` (3 minutes); the threshold lives in the pure module
so both surfaces read one verdict.

Calling a healthy publish stopped is the same lie in reverse.
`e2e/entry-status-model.test.js` pins both sides of the boundary, the
boundary, and both unknowns (`settledSince` or `now` absent), which must read
"not stalled".

### 3.5 On a preview, "the website" is the wrong noun

On a PR-preview admin every "the website" sentence was false, including the
confirmation's promise that the entry "will appear at https://&lt;apex&gt;/… in
about 5–15 minutes". The fix puts §2.8's corner pill into the sentence the
editor is already reading.

- **One derivation.** `entry-status-model.js`'s `destination(facts, options)`
  names where a publish goes; the bar and button pass `site-hostname.js`'s
  served-config `destination()` as `currentHostname` and `canonical()` as
  `canonicalHostname`. When the two are equal the model keeps the honest
  branch description rather than inventing a preview URL.
- **The preview fact is free.** `publish-progress.js` reads it from the
  `/pulls` list it already fetches: the `cms/preview-only` label, or
  `base.ref !== base.repo.default_branch`. No extra request, no branch name.
- **Pill and Posts list follow suit:** production updates name the canonical
  host, preview updates the preview host; workflow names, job ids and
  deployment states stay internal diagnostics.
- **A PR into a preview's own branch gets no preview host** (#642):
  `deploy-preview.yml`'s caller builds only PRs into the default branch. For
  such a PR the "View page on" banner keeps the configured publication URL,
  the Posts list points at Live Preview, and Decap's "Check for Preview" is
  hidden behind a Live Preview pointer (`native-preview-href.js`). On a
  preview admin (served branch ≠ `CMS_PRODUCTION_BRANCH`) the Posts list's
  freshness line reads the `preview-pr-<N>` deployment of the open PR whose
  head is the served branch, never production's.

The bar says "Sign in" only when there is no token; a
signed-in editor whose read has not landed sees a loading note, and one whose
read found no deployment sees *update status unknown*.

Which origin each surface uses:

| Surface | Origin |
|---|---|
| Publication links (Posts list "View ↗", publish button) | `CMSHostname.destinationOrigin()`: the HTTP(S) origin of the served config's `site_url` (protocol and port kept, path and credentials dropped), resolved at render time. Local/test config names `http://localhost:4000`. The button's fallback, used before the config settles, or if it is unreadable, times out (10 s) or is non-HTTP(S): `CMS_SITE_ORIGIN`, then `https://` + `CMS_APEX`. |
| Other callers | `publicOrigin()`: the configured public site on a separate admin origin, else this tab's origin. |
| New-post slug-collision `HEAD` probe | the tab's own origin, since a cross-origin answer blocked by CORS would read an occupied address as free; best-effort with its timeout. |
| Live Preview; branch-binding banner | the tab (`current()`): BroadcastChannel is same-origin, and the banner names the preview the editor opened. |
| Site-gate banner | `binding()`; reads its flag at the served branch (#528) and names `canonical()` on the production branch, `destination()` on a preview. |

The Posts-list summary words every GitHub deployment state (#534):
*updated*, *update did not finish*, *update started*, *update requested*,
*update replaced by a newer one* (`inactive`), and *update status unknown
(last reported 5m ago)* for anything else. After five minutes of failed
polling the toolbar pill turns amber (*details may be out of date*), keeps
its hostname and link, and clears on the next good poll
(`e2e/deploy-status-pill-stale.test.js`).

### 3.6 What a preview-only edit does when its branch merges (#532)

The `cms/preview-only` label once claimed the edit would be dropped from the
parent branch when it merged to main. Nothing does that:

1. Decap opens the PR against the feature branch (§2.10);
   `cms-editorial-workflow.yml`'s "Apply draft label on new PR" step labels it
   `cms/preview-only` because `base.ref !== 'main'`.
2. Publishing merges it **into the feature branch** (`auto-merge-when-ready`'s
   preview-only path; `cms-automerge-nudge.yml`'s `basePreviewOnly` branch is
   the backstop).
3. It is then an ordinary commit there and reaches `main` and production with
   the branch. Nothing reads the label afterwards except the admin's
   `previewOnly` fact.

**Policy: a preview-only edit reaches the live site when its branch does,
unless someone removes it by hand first.** The label says *"CMS edit on a
feature-branch preview; reaches main when that branch merges, unless removed
by hand"*, and every preview sentence about the live site uses
`destination().laterNote`: *"It will not reach &lt;apex&gt; until the work on
“&lt;branch&gt;” goes live there."*

After the PR merges, only a merge into a known default-branch base reads as
going live on the live site, whatever its labels; a merge into the feature
branch, or an unknown base, reads as on its way to the preview for the
30-minute merge watch, then the entry's ordinary state applies. Within the
watch, a feature-branch merge reads Live ("on &lt;preview host&gt; now") once
a `preview-pr-<N>` deployment covering it succeeds, N being the open PR whose
head is that branch (#643).

Locked by `e2e/entry-status-model.test.js` (Draft, Going live, stall and Live
on a preview, with and without a known branch; a preview-only entry seen on
the canonical host degrades to "the preview for this branch", never a guessed
URL), `e2e/publish-status-links.test.js` (the confirmation) and
`e2e/publish-progress-post-merge.test.js` (the merge watch).

With no open PR, `publish-progress.js` reports `previewOnly: false`, so a
steady Live entry opened from a preview admin names the canonical host; the
hostname alone cannot prove an entry is preview-only.

**Label descriptions max out at 100 characters.** GitHub 422s a longer one;
the old 107-character description was swallowed by an empty `catch`, and
`addLabels` created the label bare (no description, grey `ededed`).
`e2e/preview-only-label-description.test.js` (`yaml` + acorn, never regex)
enforces, for every platform workflow's `createLabel` call:

- each description is at most 100 characters; a call it cannot evaluate, or
  any other way to create `cms/preview-only` (`request()` to `POST …/labels`,
  `eval`, `gh label create`, `gh api …/labels`), fails it, as does a label-creating
  `scripts/` file that names `cms/preview-only`;
- **a failure other than `already_exists` is never swallowed**, however the
  promise is written (`try`/`catch`, `.catch`, `.then(null, fn)`, deferred
  awaits, `Promise.all`/`race`/`any`; `allSettled` results must be read and
  reported). The handler throws or calls `core.warning`/`error`/`setFailed`
  inline; logging or a nested helper alone does not count;
- **the lint fails closed** on a callback or promise flow it cannot resolve;
- **handler output carries only the HTTP status** (`.status`,
  `.response.status`, `.reason.status`, `Number(…)`, or a choice between
  fixed strings), never `e.message`, the body, the bare error or anything
  derived from them, across every console/`core`/`core.summary`/stdout sink,
  their aliases and `bind`/`call`/`apply`, and thrown expressions (a direct
  `throw e` of the unreassigned binding is allowed). The test file's header
  lists the exact modeled and unmodeled shapes.

`createLabel` never updates an existing label and nothing here syncs
descriptions, so a consumer's old label stays until edited by hand:
`gh label edit cms/preview-only --repo <owner>/<repo> --description "…" --color f5a623`.

### 3.7 The words follow what the publish will DO (#636)

The four badges say where an edit is in the pipeline. Until #636 nothing said
what arrives at the end of it, so three publishes that do different things
were worded the same:

- a new post saved with the toggle off asked "Put this on <site>?", then said
  "Going live…" and finally "Live" over a page that stayed a 404;
- switching a live post off and publishing said the same, while the publish
  was taking the post DOWN;
- a saved edit to a post already on the site said it was "not on the site yet".

`entry-status-model.js` derives an **intent** from the SAVED `published`
value (and, for posts, `publish_date`) and words every SENTENCE with it. The
status word does not change with the intent (§3.1): Draft, then
Publishing…, then Live, Hidden or Scheduled.

| Intent | When | Draft sentence | In-flight sentence | Done | Confirmation |
|---|---|---|---|---|---|
| show | `published` is not `false` | This is saved, but it is not on <site> yet. (an edit: "Your changes are saved, but they are not on <site> yet.") | This is on its way to <site>. | Live | Put this on <site>? |
| takedown | saved `false`, live version `true` | "Hidden" is now on, but this is still on <site>. | This is on its way off <site>. | Hidden | Take this off <site>? It will disappear in about 5 minutes. |
| hidden | saved `false` otherwise | "Hidden" is on, so you don't need to publish this. Publish would not show it on <site>, only change it from Draft to Hidden. To show it, turn off "Hidden" and Save first, then Publish. | This is being saved to <site>, but it will stay off the site … | Hidden | "Hidden" is on, so you don't need to publish this. Publishing will not show it on <site>, only change it from Draft to Hidden. … Publish it hidden? |
| scheduled | saved `false`, a future `publish_date`, never shown | This is saved. Click Publish, and it appears on <site> automatically on <date>. | This is being saved to <site>. It appears there automatically on <date>. | Scheduled for <date> | This will appear on <site> automatically on <date>. Publish it now? |

Where the facts come from: `publish-progress.js` reads the PR's own file list
(`/pulls/<n>/files`, once per PR and head sha) for the front matter's
`published:` line — `published` from a `+` or context line, `publishedBefore`
from a `-` line — and `entryIsNew` from whether the entry's text file is added
or modified. When the line did not change, the bar and the button fill
`published` from the editor's own switch (`[role="switch"][id^="published-field-"]`,
read only while nothing is unsaved, so it is the saved value). An unknown
`publishedBefore` is never a take-down: "stays hidden" is still true of a
take-down, while take-down wording on a never-shown entry would not be.

**Publishing with Hidden on says so; it does not flip the switch.**
Flipping it would make Publish commit to the PR mid-publish (new head sha,
every check rerun). The button keeps its names ("Publish", "Yes, publish") in
every intent, because `publishViaUi()` and every loop spec select them by
name ([Two shim hazards](#two-shim-hazards-recorded-after-the-phases-shipped-v0197)).

The switch is labeled **Hidden** (the `hidden-switch` widget; the key stays
`published`, inverted). Specs reach it only through `e2e/cms-editor-ui.js`,
which finds it by `/^(Hidden|Show on site|Published)$/` and reads the
`data-cms-hidden-switch` wrapper to know which way is shown, so a seam still
declaring a plain boolean works too; `e2e/cms-editor-ui.test.js` fails a spec
that clicks it by its label instead. Publish Date's hint says "your computer's own time zone", not UTC:
Decap's datetime widget stores local time with its offset (`format:
"YYYY-MM-DD HH:mm:ss ZZ"`), which `scripts/publish_scheduled_posts.py` parses
with `%z`.

In the hidden and takedown intents (draft and done states), the bar's
mention of "Hidden" is a link that scrolls to the switch and focuses it
(#1177): the model returns `detailLink: { text: "Hidden", action:
"focus-published" }`, and `publish-step-hint.js` renders it as an in-page
link calling `window.CMSSwitchState.focusPublished()`. A failed check still
links its run instead. "Draft" in the bar's labels means saved changes not yet
published, the §2.6 meaning, in every intent.

The editor reads `publish_date` from its own field (`LiveURL.readPublishDate`,
posts only). The collection list chip carries no `publishedBefore`, so it never
says a take-down; it needs none, because its word is the same in every
intent. Decap's toolbar "Published ▾" keeps Duplicate and loses Unpublish
(§2.6). The address banner under the title shows nothing for a switched-off
entry: there is no page to view, and the bar already says Hidden. The posts
list's filters are "Shown on site" / "Hidden" (§2.6).
`e2e/entry-status-model-intent.test.js` locks the rest.

## 4. Staged plan

All five phases shipped (phase 1 first, phases 2–5 in v0.1.96); each
subsection records what exists and why. Phases 2 on change publishing for
both live consumers, and a green unit-lint lane is not evidence for a
Decap-DOM change.

### Phase 1 — shipped with this document

- `publish-step-hint.js` renders **in flow** under the toolbar, never as an
  overlay (zero overlap measured at 1024, 1280, 1440, 2000 and 3000 wide and at 393×852).
- It explains two states: saved draft, and unsaved changes (where Publish
  went, §2.5).
- The "about 5–15 minutes" clause appears only on a shell with a real deploy,
  keyed off that shell's `deploy-status-pill.js` tag.
- Guards, both proved able to fail: `expectNoInjectedOverlap`
  (`e2e/ui-visibility.js`, via `e2e/admin-no-occlusion.spec.js`) and the
  `e2e/admin-329-shims.test.js` lints (no `position: fixed`;
  compare-before-write on `textContent`).

### Phase 2 — one door — SHIPPED (v0.1.96)

`theme/admin/one-door-publish.js`, production shell only, CSS-hides and
redirects the Status dropdown, the Workflow nav link and the `#/workflow`
route, leaving Publish as the only door. Like `native-preview-href.js`, it
hides a Decap control but leaves it in React's tree, never `removeChild`.

The operator chose to remove this capability; weigh a reversal against it:

- **Cost:** `pending_review` is unreachable from the production editor.
  Nothing consumes it, and the label audit keys on `decap-cms/*`, so
  `decap-cms/draft` keeps the "adding labels…" dialog closed.
- **Scope:** `index-test.html` keeps Decap's real Status dropdown and board
  for `cms-editorial-workflow.spec.js` and `cms-workflow-states.spec.js`, the
  coverage that would show Decap changing under the shim; `index-local.html`
  has no editorial workflow. Both negatives are asserted in
  `e2e/admin-publishing-ux.test.js`.

The route matchers (`window.__oneDoorPublish`) are unit-tested in
`e2e/admin-publish-routing.test.js`; no browser spec can load the production
shell.

### Phase 3 — one honest publish button — SHIPPED (v0.1.96)

`theme/admin/publish-button.js` puts a platform-owned **Publish** in the state
bar's actions slot and CSS-hides Decap's split button, **only once its own
replacement is on screen**; until the poller answers, Decap's stays. On this
platform publishing is already "add `cms/ready` to the PR" (Decap's merge
always 422s against the ruleset and `publish-via-auto-merge.js` converts it),
so the button adds that label with the editor's own token against the
`cms/<collection>/<slug>` branch: public API on both sides, unlike the
click-forwarding rejected in §5.

- **Inline confirmation** naming the URL and ETA, not a modal or
  `window.confirm` (already wrapped by `confirm-wrap-local-backup.js`).
- **Disabled, not vanished,** while unsaved, with the bar saying why.
- **A re-publish that re-publishes.** `auto-merge-when-ready` fires on the
  `labeled` event, which GitHub does not emit for a label already present. So
  the button reads the PR detail (`cache: "no-cache"`; it carries the full
  label set) and removes `cms/ready` first when present. A racing DELETE 404
  counts as removed; any other read or removal failure stops before the add
  with a retry error. Console warnings carry only a numeric status or
  `unknown`.
- **No stale snapshot** (#386). Saving an existing entry fires no
  `hashchange`, so with no PR in hand `doPublish()` asks the poller to
  re-read a bounded few times (`e2e/publish-button-refresh.test.js`). GitHub
  REST answers carry `Cache-Control: private, max-age=60`, which `fetch()`
  honors, so **every GitHub GET in `theme/admin/` passes `cache: "no-cache"`**
  (`e2e/admin-github-fetch-cache.test.js`).
- **Decap's own "Publish now" takes the same route.** Before the poller finds
  the PR, Decap's split button is showing and its "Publish now" would hit
  §2.1's Ready gate on a shell with no Status control. A capture-phase
  listener intercepts a selection in the `PublishButton` dropdown and runs
  `doPublish()` (choosing the menu item is the second deliberate step, so no
  third confirmation is added); a failure with no bar on screen is an `alert()`. "Publish and
  create new" and "Publish and duplicate" are hidden (#619) by CSS plus
  `data-one-door-hidden`, matched by Decap's English label inside that
  dropdown and re-applied by a `MutationObserver` (react-aria-menubutton
  mounts items only while open); a hidden item somehow selected is swallowed.
  The published-entry dropdown and the test and local shells are untouched
  (`e2e/publish-button-decap-menu.test.js`).

Labels on a merged editorial PR are history: the button changes only
`cms/ready`, so `cms/draft` and `decap-cms/draft` can remain after a publish.
The [editorial caller](../examples/site/.github/workflows/cms-editorial-workflow.yml)
has no `closed` cleanup, and the
[label audit](../scripts/audit-editorial-labels.js) reads only open PRs.

It lives in the bar, not the toolbar: the toolbar is `flex-wrap: nowrap` on
desktop and a fifth control squeezes the others at 1024 wide (§5).

### Phase 4 — a progress state that outlives the operation — SHIPPED (v0.1.96)

`theme/admin/publish-progress.js` polls the entry's own PR (it exists from
Save) and the bar says **Publishing… (about N minutes left)** (it said
"Going live…" until 2026-12-09) with what it
waits on, **Live**, or **Needs attention** with the failure in plain English
and one action a non-technical person can take.

- **The `regression-review` park (§2.7) is detected positively:** a workflow
  run's status is `waiting` exactly while it awaits an environment approval.
- **The ETA never invents a number.** With no known start, `minutesLeft` is
  `null` and the copy says "about 5–15 minutes"; it floors at one minute.
- **Stopped outranks in-flight.** A PR whose checks failed is still armed;
  in-flight-first ordering would spin "Going live…" forever. It has its own
  test because it is the precedence most likely to be "simplified".
- **A hidden tab polls nothing**, except the `refresh()` after a Publish
  press (#644), so an editor who switched to the Live Preview tab is not told
  to press Publish again with no control on screen; that failure also hands
  Decap's control back when ours is not showing. Shims that coalesce on
  `requestAnimationFrame` (which never fires in a hidden tab) run on the next
  task instead while hidden.
- **The sentence links to the run.** "did not pass" links the failed check's
  workflow run; "It is waiting for …" the running one (or the PR's Checks tab
  when the running checks span runs). The URL comes from the check-runs
  response already fetched (`checksUrl`), and only an `https://github.com/`
  URL is linked, since `details_url` is whatever the writing app chose. The
  post-merge deploy phase is not linked. The sentence still names a person to
  ask; the link is for that person.
- **The Draft sentence steps aside for the confirmation**, restoring on
  Cancel; the bar asks `window.CMSPublishButton` what is rendered, not what
  `mode` is set to (`e2e/publish-status-links.test.js`).
- **Owner-pass fixes (#625):**
  - *Gate-aware copy.* On a gated site the Draft bar and confirmation say
    visitors keep seeing the coming-soon page. `CMSEntryStatus.isSiteGated()`
    reads whether `#cms-site-gate-banner` is shown (the banner already
    resolves the gate, branch-aware and cached); not gated, undeclared or
    unresolved reads as not gated.
  - *No "Changes saved" on a never-saved entry:* on `#/collections/<c>/new`,
    `publish-step-hint.js` hides it (`visibility`, no reflow).
  - *Reload toast:* `confirm-wrap-local-backup.js` says work is saved
    automatically and by Save and nothing reaches the site until Publish;
    bottom-right, narrow, 7 s.
  - *Draft label:* "Draft — not on the site yet" (a draft is a public PR, so
    "only you can see this" was false). Since 2026-12-09 the label is the
    one word "Draft" and the sentence says the rest (§3.1).
  - *No layout shift* ([#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658)):
    the bar reserves its row (`min-height`) on new entries and while state is
    unresolved; it collapses for a confirmed, unmodified Live entry with no
    action, and returns on edit (bar and actions node stay
    mounted).
  - *Unpublish explained:* the published-entry "Unpublish" item had a
    `title` saying it takes the entry off the site and back to Drafts.
    Superseded 2026-12-09: the item is hidden (§2.6).

Decap's false post-publish error toast (provoked by the shim's deliberate
422) is suppressed only when it carries BOTH Decap's failure wording AND the
422 body's marker string, so a real failure is never eaten. The two literals
move together; `e2e/admin-publishing-ux.test.js` catches drift.

### Phase 5 — collapse the vocabularies — SHIPPED (v0.1.96)

`theme/admin/entry-status-model.js` is the one derivation (one status per
entry since 2026-12-09, §3.1), rendered as a sentence by the editor bar
(`publish-step-hint.js`) and as a chip by the collection list
(`posts-list-enhance.js`); the old `Published / Draft / Scheduled` pill is
retired. **Keep it pure** (no DOM, no network, `now` a parameter): that is
what lets `e2e/entry-status-model.test.js` reach every branch in a Node vm,
and per-surface derivations are how three vocabularies happened (§2.9).

The site-level banner is `theme/admin/site-gate-banner.js`. A site declares
its gate in `_config.yml` and both render paths inject it as
`window.CMS_SITE_GATE`:

```yaml
cms:
  site_gate:
    path: _data/settings.yml                          # file holding it
    field: site_live                                  # the boolean key
    entry: "#/collections/settings/entries/settings"  # where to change it
    label: coming-soon mode
```

A site with no gate — adamdaniel.ai, every scaffolded site — injects `null`
and the shim is inert. The banner is in NORMAL FLOW, not fixed: it is
permanent while it applies, and permanent chrome that overlays is
occlusion. (`oauth-app-restriction-detector.js` is fixed and correct to be:
it is a transient, dismissible alert.)

### The bar and the button belong to the entry on screen (2026-11-30)

The poller's snapshot carries the entry it was read for. The bar, the button
and the arm call ignore a snapshot for another entry; a route change resets the
state, and a read that lands after the route moved is dropped. A pull request
matches an entry by its exact `cms/<col>/<slug>` branch first and by tail only
on a `/` boundary; a tail-only match (`prExact: false`) is never shown as the
entry's status, and Publish neither offers nor arms it.
After "Yes, publish" the button stays busy until the snapshot shows the publish
armed. "Try publishing again" appears only on a stall; a failed check or the
review gate disables Publish, since re-adding the label re-runs neither. When
this tab watched an entry go from Going live through a merge to Live, the bar says "Live on
<site> now" until the route changes instead of collapsing in silence. Tests:
`e2e/publish-progress-branch-tip.test.js`, `e2e/publish-button-refresh.test.js`,
`e2e/publish-status-links.test.js`.

### The branch binding — a tenth status, stated once (#412, v0.1.107)

`deploy-preview.yml` runs `scripts/patch-preview-config.sh`, binding a
preview's `/admin` to the **PR branch** (`backend.branch` is the PR head,
`site_url` the preview host). The two admins otherwise serve identical bytes,
the preview bot links the preview one on every PR, and every production
string ("publish", "the site", the gate banner) read as true there. It is a
property of the surface, not of any field, so
`theme/admin/branch-binding-banner.js` states it once, at the top of every
screen:

> You are editing the `<branch>` branch from a preview. Anything you save or
> publish here updates this preview initially — it reaches `<apex>` when *this
> pull request* merges.

Three decisions, each with a shorter wrong alternative:

- **Read the verdict from the config, never the hostname.** The shim fetches
  the `config.yml` Decap loads and reads `backend.branch` at the anchor the
  patch script writes (`^  branch:`); `e2e/branch-binding-banner.test.js`
  runs the real script on the real template and feeds the real reader, so
  writer and reader cannot drift. A `/^preview-pr\d+\./` test would silently
  disable the banner when a preview host is renamed, so the lint forbids any
  `location` read.
- **Compare against `window.CMS_PRODUCTION_BRANCH`, never a `"main"`
  literal.** Both render paths parse `backend.branch` back off the unpatched
  `config.yml` they rendered and inject it; `e2e/admin-publishing-ux.test.js`
  asserts the shim (like `publish-progress.js`) names no branch.
- **It renders before login.** The config is public and needs no token, so
  an editor who follows a preview link sees which branch they are about to
  edit before they authenticate into it.

The gate banner says "`<host>` is in coming-soon mode — its visitors see the
coming-soon page, not what has been published…". Since #528 it reads the flag
at the bound branch (`?ref=` the served `backend.branch`, cached per branch),
because a preview can carry the opposite value; `<host>` is the canonical
host on the production branch, else the preview host. The branch banner is
always first, the gate banner second (it anchors below the branch banner's
id), whichever read resolves first.

**"In flow" is not enough on the entry editor (#412).** Decap's
`EditorContainer` (`position: absolute; top: 0; height: 100%`) and
`ToolbarContainer` have no positioned ancestor, so they anchor to the
viewport and covered in-flow banners at 1280×800, while login, list and phone
were fine; the gate banner had been invisible there since v0.1.96.
`theme/admin/admin-notice-band.css` fixes it: **a banner adds
`cms-notice-band` to `<body>`**, which makes body a viewport-tall flex column
with `#nc-root` positioned in the remainder, so the editor sits below the
notices with no document scrollbar. A site with no banner never gets the
class.

### Phone toolbar and Publish placement

On phones (≤600px, with `overflow: clip` support) the production Publish bar
is sticky below the native toolbar (#731).
[publish-step-hint.js](../theme/admin/publish-step-hint.js) re-measures the
toolbar on each sync and on resize, so a deploy pill or local save chip moves
the bar instead of covering Save or Delete. A bar holding a control is
opaque; its buttons are at least 44px.

At that breakpoint the simple-mode and published-entry toolbars fit one row:
arrow-only Back, compact Save or Publish, a trash icon for Delete, and the
account button. Full names stay accessible, the saved-status text is visually
hidden but kept in the DOM, and native controls, handlers and ARIA are
untouched. Local save chips and active deploy details keep their own rows.
When the full editorial workflow shows its native Status control (not on
production, where one-door hides it), the extra actions wrap to a separate
row via `:has()`.

Phone validation toasts sit halfway down the viewport so their 44px dismiss
target clears the sticky toolbar and bottom notices
([cms-admin-toast-passthrough.spec.js](../e2e/cms-admin-toast-passthrough.spec.js),
320 and 390px). [cms-mobile-layout.spec.js](../e2e/cms-mobile-layout.spec.js)
loads the production bar and button from the served `/admin/` assets into the
test-repo editor with a synthetic poller snapshot (no GitHub calls) and
checks geometry, hit testing, resize and the desktop breakpoint. It proves
placement only; publishing still needs the live loop after a release and
consumer bump.

#### Deployed follow-up (2026-10-07)

The #731 fixes were confirmed delivered at v0.1.160 on both consumers
(deployed `admin-mobile.css` and `publish-step-hint.js` byte-matched the
release). Authenticated phone geometry and a real publish cycle were not
verified then: the deployed `index-test.html` and `config-test.yml` return
404, and the `prod-mutate` jobs were skipped. Fixture tests simulate production shims; they do not verify live OAuth or
publishing.

### What is deliberately NOT covered by a browser spec

Phases 2–4 load only on the production shell, and the one shell a browser
spec can drive, `index-test.html`, must keep exercising Decap's own controls.
Injecting shim sources into a synthetic page would break the consumer-context
rule on a consumer lane. Instead the pure parts (the status model, the
route and branch matchers) are unit-tested and the rest is locked
structurally by `e2e/admin-publishing-ux.test.js`. The gap is deliberate, not
an oversight.

### Two shim hazards recorded after the phases shipped (v0.1.97)

Neither is visible to a pure-fs lint.

- **`mergeable` is absent from the `/pulls` LIST response**; only the
  single-PR endpoint carries it, `null` until GitHub computes it. Read off
  the list, a merge-conflict branch looks alive and never fires.
- **Hiding a control RETARGETS every selector that matched it by role and
  name.** v0.1.96 broke every real-prod loop while every pure-fs assertion
  stayed green: `publishViaUi()`'s `getByRole("button", {name: /^Publish$/i})`
  skipped Decap's newly hidden button and clicked the platform's
  `#cms-publish-button` (same name), and only the next step failed. When a
  shim hides a control, audit what selects it by ROLE AND NAME, not just by
  class.

### A spec that publishes in two entries through one page fails (#342)

In Decap (measured on 3.15.1; shells now pin 3.17.3), a direct hash navigation from one ENTRY route
to another (`#/collections/a/entries/x` → `#/collections/b/entries/y`) breaks
the next publish: it throws `Cannot read properties of undefined (reading
'reduce')`, nothing reaches disk, no toast appears, and the editor stays
dirty. Merely visiting the first entry arms it; list → entry, or the entry
opened first in the session, works. Same with and without the platform's
shims ([#342](https://github.com/Adam-S-Daniel/cms-platform/issues/342));
upstream is [decap-cms#4147](https://github.com/decaporg/decap-cms/issues/4147)
(stale fields after entry-to-entry navigation; the editor loads its entry
only on mount). The Back link goes to the collection, but an editor can still
change the address, and then the form shows the old entry while "Delete
published entry" targets the new one. [PR #629](https://github.com/Adam-S-Daniel/cms-platform/pull/629)
reloads only the site-gate settings link; there is no general fix. For any
spec that publishes:

- **One publish per page.** A scenario that publishes a second entry gets its
  own `test()` (Playwright's `page` fixture is per-test) or an explicit
  `browser.newContext()`. Never drive two entry publishes through one page
  object, even when the first entry was only visited.
- **Between entries, route through the collection.** If one test genuinely
  must touch two entries, `goto` the collection route (or click the
  "← Writing in …" back link) before the second entry's route. List → entry
  is a working path; entry → entry is the broken one.
- **It does not present as a Decap error**, but as a publish that "did
  nothing" (dirty editor, unchanged file, a downstream wait that times out).
  Check the browser console for `reading 'reduce'` before debugging the
  publish path.

No lint enforces this yet; a "two entry routes, one page, then publish"
detector would belong in the publish-path AST lint
(`e2e/status-dropdown-selector.test.js`, #382). The `browser-testing` skill
carries the same rule.

#### Pinned-source diagnosis (2026-10-07)

Through the 3.15.1 source map (audited on 3.15.1; shells now pin 3.17.3), the stack frame `vu (decap-cms.js:17:7105)` is
`runSerializer` in `decap-cms-core/dist/esm/lib/serializeEntryValues.js`
(not a reducer), throwing on `fields.reduce`. The plausible path, inferred
from source rather than reproduced: `Editor.componentDidUpdate` does not load
a different existing entry when the route changes, so the old draft stays;
`getSerializedEntry` then selects fields by the *current* collection and the
*draft's* slug, and a file collection returns no fields for a foreign slug.
Meanwhile `handleDeleteEntry` acts on the current route's collection and slug
while the form renders the stale `entryDraft`.

#### Read-only reproduction and action-target evidence

[`cms-route-focus.spec.js`](../e2e/cms-route-focus.spec.js) carries four
diagnostic cases against two neutral `test-repo` seeds (Alpha, Beta), in both
the platform shell and a stock shell with only the SRI-pinned Decap script,
with every page request intercepted and no Save, Publish or Delete invoked:

| Navigation | Address | Title field / draft | Bound Delete target |
|---|---|---|---|
| Open Alpha from the collection | Alpha | Alpha / Alpha | Alpha |
| Change the hash directly to Beta | Beta | **Alpha / Alpha** | **Beta** |
| Back to the collection, then Beta | Beta | Beta / Beta | Beta |

A real `page.reload()` at Beta also restores agreement (`page.goto()` to
another hash is same-document, not a reload). The diagnostic reads the live
Editor instance's `stateNode.props` via React Fiber (**`fiber.memoizedProps`
alone is unreliable**: it can be the previous alternate) and waits for its
route slug to be Beta before reading the form; it compares the Delete
button's `onClick` with `handleDeleteEntry` without calling it. Save uses the
draft (`persistEntry(collection)`), so the delete finding does not generalize
to every toolbar action.

The direct-navigation cases require the exact mismatch and unchanged seeds,
then mark only the final agreement assertion as an expected failure (a broken setup or
misidentified handler fails before that annotation, and the working paths
require agreement normally): a green
run records the unresolved upstream defect, not safe navigation. They run in
the required [`fixture-e2e` workflow](../.github/workflows/self-fixture-e2e.yml)
(`@lane: local`, `@admin-read`). A general reload guard is a separate
decision: it must handle dirty drafts and cancel navigation before the hash
has moved.

### The page frame is checked before and after publish (#1070)

A post's own HTML, CSS or script can break the page around it (a `<style>`
hiding header and footer, a `position: fixed` banner over the menu, a
`<base href>` sending menu links off-site, an over-wide element); all four
published green (#1067). Embeds are a feature, so `e2e/page-frame.spec.js`
checks the result, not the tags. At 390 and 1280 px wide it checks that the
header and footer render, the header's first link is the element at its own
center, header links stay on-site, nothing scrolls sideways, and on a post the
share row sits inside the article with its first control uncovered; on a
listing, every row the server sent is still rendered. Console errors fail it
before publish only; on production they are reported, since they are usually
a post's hot-linked image or embed going away. **It may fail only on a broken
page, never on what a post says or looks like.**

Which pages (`e2e/page-frame-targets.js`): the posts a change touched, their
tag archives, `/` when the theme layout renders it, and `/blog/` when the
site keeps posts; with no post touched (a layout change), the newest post. A
single-page site with no posts (jodidaniel.com today) skips. A future-dated
post is skipped unless the site sets `future: true`.

Where it runs:

| When | Workflow | On failure |
|---|---|---|
| Before publish, blocking | `parity-preview.yml` (`parity / parity`), on the preview, selected for the same paths as `console-clean` | the publish waits; the pull request gets the failure comment |
| After publish | `page-frame-live.yml`, `TARGET=prod`, once `await-prod-deploy` sees the commit live, for the posts the push changed | one `page-broken` issue per page, assigned to `vars.PUBLISH_ALERT_ASSIGNEES` (that is the email), with a prepared pull request setting `published: false`; the run ends red |
| Daily and by hand | `page-frame-live.yml`, every post | the same issue and pull request; the run stays green once they are filed, so the scheduled-run health audit does not file a second one |
| Cross-posting | `cross-post.yml`, "Await the live page-frame check" | nothing is posted unless that commit's `page-frame-live` run succeeded |

`scripts/page-frame-alert.js` files alerts from the Playwright JSON report.
A page with an open issue gets nothing new; a page that passes again has its
issue and unpublish pull request closed, and the daily sweep closes the issue
of a post no longer published. The unpublish pull request is opened with the
CMS automation App's token (one opened with `GITHUB_TOKEN` starts no checks
and could never merge); without the App, the issue says how to turn off
Published in `/admin`.

**Nothing is retracted automatically.** A live failure minutes after a
passing preview check is more likely a deploy or cache fault, and an
automatic unpublish would leave a dead link behind an already-sent
cross-post. Revisit with a month of false-positive counts.

## 5. Options considered and rejected

- **`publish_mode: simple`** (Save commits to `main`): collapses the status
  model but deletes per-PR previews, required checks, the visual-regression
  gate and the audit trail. The complexity is not the defect; exposing it is.
- **Forwarding a click to Decap's "Publish now" menu item** (#329.2 option
  (a)): tried live; activating the `[role="menuitem"]` by `.click()` or a
  full synthetic pointer sequence does not publish, raises a page error, and
  risks a double publish. Phase 3 replaces the control instead.
- **Reading Decap's Redux store:** shims in `theme/admin/` use public APIs
  only, since an upgrade would break a store reference silently; the lints
  assert it.
- **Widening the visual-regression salience detector** so editorial PRs skip
  the gate: blinds it for every PR; `e2e/visual-regression-content-skip.test.js`
  and `e2e/visual-regression-skip-review.test.js` lock it. §2.7's fix is to
  surface the park.
- **The state bar as a chip in the toolbar row:** fits at 1280, squeezes the
  controls at 1024 (`flex-wrap: nowrap`). A full-width row below costs nothing
  at any width.
- **Previewing an entry while the site is in coming-soon mode**
  ([#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658)): each
  preview builds with its branch's gate, so a gated site's draft preview shows
  the coming-soon page too. Building previews with coming-soon mode off, or a
  preview-only bypass, were both declined (owner decision, 2026-11-17); the
  gate banner already says visitors see the coming-soon page.

---

## 6. Reproducing the measurements

No production access or consumer repo needed; it runs against the
in-browser `test-repo` backend. Substitute the version the shells pin today
to re-measure.

```bash
# 1. The bundle the audit used (3.15.1; the shells now pin 3.17.3), from npm (unpkg is
#    403 behind the egress proxy; registry.npmjs.org is in the container's no_proxy list).
npm pack decap-cms@3.15.1 && tar xzf decap-cms-3.15.1.tgz

# 2. Decap's own source, from the bundle's source map — this is where the
#    two publish gates in §2.1 come from.
python3 - <<'PY'
import json
m = json.load(open('package/dist/decap-cms.js.map'))
for i, s in enumerate(m['sources']):
    if 'Editor/EditorToolbar' in s or 'Workflow/WorkflowList' in s:
        open(s.split('/')[-1], 'w').write(m['sourcesContent'][i])
PY

# 3. Serve the real admin shells with the bundle local, then drive
#    index-test.html (test-repo backend + editorial_workflow) with Playwright:
#    log in, open a collection, Save, and read getBoundingClientRect() for
#    the bar and for [class*="PublishButton"] / [class*="StatusButton"] /
#    button[class*="SaveButton"] / button[class*="DeleteButton"].
```

§2.3's overlap figures are that rectangle intersection at each viewport,
pre-fix and post-fix, in one session.

---

## 7. Related

- [`DECAP-CARET-SELECTION.md`](DECAP-CARET-SELECTION.md) — the editor caret
  jumping after a rapid click (#755): an upstream Slate defect, no platform
  shim.
- `theme/admin/entry-status-model.js` — the only place status words are
  derived; pure (`e2e/entry-status-model.test.js`).
- `theme/admin/publish-progress.js` — the poller: facts read, from where, and
  the request budget.
- `theme/admin/publish-step-hint.js` — the state bar and its placement
  rationale.
- `theme/admin/publish-button.js` — the platform Publish button.
- `theme/admin/one-door-publish.js` — the closed second door.
- `theme/admin/site-gate-banner.js` — the site-level gate, and why it is in
  flow while the OAuth banner is fixed.
- `theme/admin/branch-binding-banner.js` — which branch a preview admin is
  bound to, read from the served config (#412); with
  `theme/admin/admin-notice-band.css`, the positioned ancestor that keeps
  Decap's viewport-anchored editor below both banners, and
  `e2e/branch-binding-banner.test.js`, the writer↔reader lockstep test.
- `theme/admin/publish-via-auto-merge.js` — why publishing is a label, and the
  false-"Failed to publish" suppressor.
- `e2e/admin-publishing-ux.test.js` / `e2e/admin-publish-routing.test.js` — the
  structural and route-matcher halves of the guard set.
- `e2e/ruleset-context-publishable.test.js` — the §2.10 guard: every required
  status-check context in `repo-settings.yml` must be one the workflow tree can
  actually publish.
- `.github/workflows/cms-editorial-workflow.yml` — `auto-merge-when-ready`,
  the job that turns a label into a live site.
- `docs/CI-INVARIANTS.md` — the required-check topology behind the 5–15
  minutes.
- `docs/CONSUMER-COMPATIBILITY.md` — writing an e2e spec that survives a
  `base_collections: []` consumer.
- cms-platform#329 — the owner-persona testing this continues, 8 of 9 items
  shipped in v0.1.91–v0.1.92.
