# Decap caret-selection diagnostic (#755)

[Issue #755](https://github.com/Adam-S-Daniel/cms-platform/issues/755) (typed
characters landing at an earlier caret) reproduces with the pinned stock Decap
bundle before any platform script runs, and hiding the preview does not prevent
it. This diagnostic leaves platform selection handling unchanged and provides
evidence for an upstream report.

## Contents

- [Fixture and isolation](#fixture-and-isolation)
- [Native reproduction](#native-reproduction)
- [Responsible source boundary](#responsible-source-boundary)
- [Event-driven regression and control](#event-driven-regression-and-control)
- [Running it locally and in CI](#running-it-locally-and-in-ci)

## Fixture and isolation

The Body is exactly:

```text
Alpha paragraph has several words.

Bravo paragraph also has several words.
```

The only other field is Title, `Neutral caret probe`. Decap's in-browser
`test-repo` backend seeds one published entry: no OAuth, local proxy, save,
publish or real repository. A Playwright route serves a neutral shell at
`http://localhost:4355/admin/caret.html` (no server listens there); every
request is fulfilled locally or answered with an empty 404.

- **Stock** loads only
  [Decap 3.17.3](https://unpkg.com/decap-cms@3.17.3/dist/decap-cms.js), as
  pinned in [the local admin shell](../theme/admin/index-local.html), SRI
  `sha384-RWRzuHfiZSWCt3nEvG7B0v3cMgM1C2UuJmgBSL92GQh4uXmNSkbcthql/mNBqvjr`.
- **Platform** adds every external script tag in the shell from that shell, in order with
  their deferred flags, but not its inline branding/status scripts or CSS, and
  with the same minimal config. So it isolates the platform script files; it
  does not reproduce every consumer's configuration. It checks that
  `preview-pane.js` registered the Posts preview template and no script raised a
  page error.

Preview visible/hidden uses Decap's own toggle, checked against the iframe's
actual visibility.

## Native reproduction

The opt-in [native diagnostic](../e2e/decap-caret-native.js) uses Chromium
153.0.8010.12, a 1440×900 viewport and a fresh page per comparison (eight). It
puts the caret at the Body's end, then alternates real mouse clicks at offset 2
in the first and second paragraphs, each followed at once by
`keyboard.type("XYZ")`: no delay, no synthetic selection, no change to the stock
bundle. Each insertion is compared with the text just before it, so one split
does not mark every later trial wrong.

Mismatches observed on 2026-10-07:

| Scripts | Mode | Preview | Mismatches / native trials |
|---|---|---|---|
| Stock | Rich Text | Visible | 69 / 100 |
| Stock | Rich Text | Hidden | 44 / 100 |
| Stock | Markdown | Visible | 50 / 100 |
| Stock | Markdown | Hidden | 41 / 100 |
| Platform | Rich Text | Visible | 52 / 100 |
| Platform | Rich Text | Hidden | 2 / 100 |
| Platform | Markdown | Visible | 3 / 100 |
| Platform | Markdown | Hidden | 0 / 100 |

One run's observations, not a probability estimate or a CI oracle; event
scheduling moves the counts, and the platform Markdown/hidden zero does not show
those scripts fix the fault. In Markdown mode `YZ` landing on the original
trailing newline as a new final line also counts as misplaced.

An auxiliary 1440×1100 stock Rich Text trace, after an earlier insertion:

1. `click`, `keydown X`, `beforeinput X`: Bravo paragraph, offset 2.
2. `keydown Y`: Alpha paragraph, offset 5, with no pointer action.
3. Result: `AlXYZYZpha paragraph has several words.` and
   `BrXavo paragraph also has several words.`

Expected: `BrXYZavo paragraph also has several words.` The first character
reached the clicked caret; the other two returned to the previous one (the
Body-end trial likewise puts `X` at the click and `YZ` at the old Body end). The
generated JSON records expected/actual text, native selection events, Slate's
selection (read-only) and `beforeinput.getTargetRanges()` for the first three
mismatches per cell.

## Responsible source boundary

Decap's release is
[commit bc76c05a80ab70d6b5c7cdaafc7d10cf56939c02](https://github.com/decaporg/decap-cms/tree/bc76c05a80ab70d6b5c7cdaafc7d10cf56939c02).
Its
[VisualEditor](https://github.com/decaporg/decap-cms/blob/bc76c05a80ab70d6b5c7cdaafc7d10cf56939c02/packages/decap-cms-widget-markdown/src/MarkdownControl/VisualEditor.js)
and
[RawEditor](https://github.com/decaporg/decap-cms/blob/bc76c05a80ab70d6b5c7cdaafc7d10cf56939c02/packages/decap-cms-widget-markdown/src/MarkdownControl/RawEditor.js)
both use Slate's `Editable`; the release lock resolves `slate-react` 0.117.4
with `slate` and `slate-dom` 0.118.1.

In the matching
[`packages/slate-react/src/components/editable.tsx`](https://github.com/ianstormtaylor/slate/blob/7657838d4e6a522db92f9b71b44657297869ef53/packages/slate-react/src/components/editable.tsx),
[throttled/debounced selection processing](https://github.com/ianstormtaylor/slate/blob/7657838d4e6a522db92f9b71b44657297869ef53/packages/slate-react/src/components/editable.tsx#L254-L340)
can leave the DOM caret newer than `editor.selection`. In
[the `beforeinput` target-range branch](https://github.com/ianstormtaylor/slate/blob/7657838d4e6a522db92f9b71b44657297869ef53/packages/slate-react/src/components/editable.tsx#L687-L709),
a different target range saves the old selection in `EDITOR_TO_USER_SELECTION`
and selects the target for insertion;
[the end of that handler](https://github.com/ianstormtaylor/slate/blob/7657838d4e6a522db92f9b71b44657297869ef53/packages/slate-react/src/components/editable.tsx#L839-L846)
restores it, so later characters can use the old caret. This is an upstream
selection-processing boundary, not preview rendering in the platform's
[preview pane](../theme/admin/preview-pane.js).

[Upstream issue #6867](https://github.com/decaporg/decap-cms/issues/6867)
(closed 2023-08-16, older versions) is a historical similarity, not evidence
that this defect is acknowledged.

## Event-driven regression and control

[The dedicated configuration](../e2e/playwright.caret.config.js) matches only
the root diagnostic spec by absolute path: fixture placement copies the harness
into nested `e2e` directories, and those copies must not become cases.
[The discovery regression](../e2e/decap-caret-diagnostic.test.js) lists tests
with both fixture copies present and requires exactly eight root cases.

[The browser regression](../e2e/decap-caret-selection.spec.js) first observes
Slate's selection at Alpha offset 2 through a read-only React fiber reference,
then holds back `selectionchange` listeners from processing the caret click
until the first `beforeinput` completes, using trusted mouse and keyboard input
throughout. This deliberately forces the stale-model/fresh-DOM ordering seen
natively; it does not claim suppression is a natural user action. It asserts
`beforeinput X` targets Bravo offset 2 while Slate is still at Alpha offset 2,
then `keydown Y` returns to Alpha offset 2, producing the known defect
`AlYZpha paragraph has several words.` /
`BrXavo paragraph also has several words.` The eight cases passed three
consecutive repetitions (24 executions, exit 0). It records the known defect
rather than masking setup errors with a broad `test.fail()` or leaving the
required lane red. **A fixed upstream bundle changes the split and requires
reviewing the diagnostic.**

**Source control.** Removing only the old-selection restoration call from the
verified bundle served to the diagnostic browser (no runtime platform file
changes) made all eight tests fail (exit 1): `keydown Y` stayed at Bravo
offset 3 and all of `XYZ` stayed at the click. Restoring the original bundle
restored the split. Acorn and acorn-walk pick that call structurally: a
selection call in the expression statement right after the conditional
`unref()` variable declaration, with that variable as its second argument,
matching exactly one node and excluding the separate Android restoration path.
The download is SRI-verified before the transformation. This corroborates the
restoration branch as responsible for the reduced ordering; it does not show
removing it is safe for every upstream editor operation.

## Running it locally and in CI

From `e2e/`, prepare the bundle once outside the tests, then run the browser
regression in a PID namespace:

```bash
set -euo pipefail
mkdir -p node_modules/.cache/decap-caret/bin
cat > node_modules/.cache/decap-caret/bin/claude <<'STUB'
#!/bin/sh
printf 'called\n' >> "${CLAUDE_SENTINEL_LOG:?}"
exit 97
STUB
chmod +x node_modules/.cache/decap-caret/bin/claude
export PATH="$PWD/node_modules/.cache/decap-caret/bin:$PATH"
export CLAUDE_SENTINEL_LOG="$PWD/node_modules/.cache/decap-caret/claude-calls.log"

# Preparation needs network access; browser tests have no network fallback.
unshare --user --map-root-user --pid --fork --mount-proc -- \
  node prepare-decap-caret.js
test ! -s "$CLAUDE_SENTINEL_LOG"
unshare --user --map-root-user --net --pid --fork --mount-proc -- \
  npx playwright test --config=playwright.caret.config.js
test ! -s "$CLAUDE_SENTINEL_LOG"
```

Preparation reads the shell's exact version pin, validates the permitted URL,
verifies the SHA-384 SRI and caches the bundle under ignored
`node_modules/.cache/`; the tests read only that cache.
`DECAP_DIAGNOSTIC_BUNDLE` can point at an already downloaded matching bundle.
With the same sentinel `PATH` and log, the optional native diagnostic is:

```bash
unshare --user --map-root-user --net --pid --fork --mount-proc -- \
  node decap-caret-native.js native-caret-evidence.json
test ! -s "$CLAUDE_SENTINEL_LOG"
```

The required [Self fixture E2E workflow](../.github/workflows/self-fixture-e2e.yml)
runs the preparation and offline regression once, on its unsharded
`chromium-desktop-1080` fixture-site leg. The consumer matrix excludes this
platform-only spec. The [integrity unit tests](../e2e/decap-caret-diagnostic.test.js)
run in Self CI's required `node-unit-lints` lane.

Out of scope: any delay shim, selection workaround, runtime bundle change, live
publishing, release or consumer bump. Filing upstream and closing #755 are the
owner's decisions.
