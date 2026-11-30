// @lane: local — pure-Node unit tests for the per-test video assembler
const { test, expect } = require("./base");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  buildFrameBannerLines,
  bucketFor,
  bucketForEntry,
  compareEntries,
  formatEastern,
  frameStepLabel,
  hostFromUrl,
  sanitizeBannerText,
  BANNER_MAX_CHARS,
  BUCKETS,
} = require("./generate-test-videos");
const { safeTestId } = require("./base");

// Pure-function tests for the per-test video assembly script. No browser, no
// ffmpeg / ImageMagick — just verify the helpers behave as documented.

const SUMMER = "2026-05-05T18:30:00Z"; // 14:30:00 EDT
// buildFrameBannerLines with a one-test, one-step default frame.
const banner = (overrides = {}) =>
  buildFrameBannerLines({
    prNumber: 143,
    testIndex: 1,
    testCount: 1,
    file: "f.spec.js",
    title: "t",
    stepIndex: 1,
    stepCount: 1,
    stepLabel: "/x",
    status: "passed",
    projectName: "chromium-desktop",
    endTime: new Date(SUMMER),
    ...overrides,
  });
// Asserts each needle appears in `line`, in the given order.
const expectInOrder = (line, needles) => {
  const at = needles.map((n) => line.indexOf(n));
  for (let i = 1; i < at.length; i++) expect(at[i - 1]).toBeLessThan(at[i]);
};
const labelOf = (url, stepTitle) => frameStepLabel(stepTitle === undefined ? { url } : { stepTitle, url });

test.describe("generate-test-videos helpers", () => {
  test("safeTestId stays filesystem-safe and bounded", () => {
    const id = safeTestId({
      file: "/abs/path/to/cms-publish-flow.spec.js",
      title: "publishes a draft / saves it (then approves)",
      project: { name: "chromium-desktop" },
      repeatEachIndex: 2,
    });
    expect(id.length).toBeLessThanOrEqual(180);
    // No path separators or shell-hostile characters.
    expect(id).not.toMatch(/[\\/:*?"<>|\s]/);
    // Uses the project, basename, title, and repeat index.
    for (const part of ["chromium-desktop", "cms-publish-flow.spec.js", "publishes-a-draft", "r2"]) {
      expect(id).toContain(part);
    }
  });

  test("safeTestId tolerates emoji + unicode without producing forbidden bytes", () => {
    const id = safeTestId({
      file: "weird.spec.js",
      title: "passes ✓ on UTF-8 path/with*chars",
      project: { name: "firefox-desktop" },
      repeatEachIndex: 0,
    });
    expect(id).not.toMatch(/[\\/:*?"<>|]/);
  });

  test("compareEntries sorts by (file, title, project, repeat)", () => {
    const entry = (file, title, projectName, repeatEachIndex) => ({ meta: { file, title, projectName, repeatEachIndex } });
    const e1 = entry("a.spec.js", "one", "chromium-desktop", 0);
    const e2 = entry("a.spec.js", "one", "firefox-desktop", 0);
    const e3 = entry("b.spec.js", "first", "chromium-desktop", 0);
    const e4 = entry("a.spec.js", "one", "chromium-desktop", 1);
    const sorted = [e3, e2, e4, e1].sort(compareEntries);
    expect(sorted.map((s) => s.meta.projectName + "#" + s.meta.repeatEachIndex)).toEqual([
      "chromium-desktop#0",
      "chromium-desktop#1",
      "firefox-desktop#0",
      "chromium-desktop#0",
    ]);
  });

  test("formatEastern renders YYYY-MM-DD HH:MM:SS with EDT in summer", () => {
    // 2026-05-05T18:30:00Z → 14:30:00 in America/New_York (EDT, UTC-4).
    expect(formatEastern(new Date(SUMMER))).toMatch(/^2026-05-05 14:30:00 EDT$/);
  });

  test("formatEastern renders EST in winter", () => {
    // 2026-01-15T18:00:00Z → 13:00:00 in America/New_York (EST, UTC-5).
    expect(formatEastern(new Date("2026-01-15T18:00:00Z"))).toMatch(/^2026-01-15 13:00:00 EST$/);
  });

  test("formatEastern handles invalid input gracefully", () => {
    for (const bad of [null, undefined, new Date("not-a-date")]) expect(formatEastern(bad)).toBe("unknown-time");
  });

  test("frameStepLabel prefers stepTitle when present", () => {
    expect(labelOf("http://localhost:4000/admin/index-local.html", "Reset canary baseline")).toBe("Reset canary baseline");
  });

  test("frameStepLabel falls back to host+pathname when no stepTitle", () => {
    // No `test.step()` was active, so the banner falls back to <host><pathname>
    // from the framenavigated event. localhost / 127.0.0.1 drop the per-run
    // port; other hosts render as-is so `https://adamdaniel.ai/admin/` doesn't
    // render as just `/admin/`.
    expect(labelOf("http://localhost:4000/admin/index-local.html#/collections/posts")).toBe(
      "localhost/admin/index-local.html",
    );
    expect(labelOf("https://example.com/page?q=1")).toBe("example.com/page?q=1");
  });

  test("frameStepLabel: prod URL fallback includes hostname (no leading bare /)", () => {
    expect(labelOf("https://adamdaniel.ai/admin/")).toBe("adamdaniel.ai/admin/");
    expect(labelOf("https://preview-pr137.adamdaniel.ai/blog/")).toBe("preview-pr137.adamdaniel.ai/blog/");
  });

  test("frameStepLabel: localhost+port strips the port", () => {
    expect(labelOf("http://localhost:4000/admin/")).toBe("localhost/admin/");
    expect(labelOf("http://localhost:9999/")).toBe("localhost/");
    expect(labelOf("http://127.0.0.1:8080/api/x")).toBe("127.0.0.1/api/x");
  });

  test("frameStepLabel: stepTitle is never prefixed with hostname", () => {
    // The step author chose the title, so it wins verbatim.
    expect(labelOf("https://adamdaniel.ai/admin/", "Reset canary baseline")).toBe("Reset canary baseline");
    expect(labelOf("http://localhost:4000/admin/", "Click Save")).toBe("Click Save");
  });

  test("frameStepLabel: about:blank is rendered verbatim", () => {
    expect(labelOf("about:blank")).toBe("about:blank");
  });

  test("frameStepLabel: data: / blob: URLs are truncated with ellipsis", () => {
    const longData = "data:image/png;base64,iVBORw0KGgoAAAANSU" + "x".repeat(500);
    const out = labelOf(longData);
    expect(out.length).toBeLessThan(longData.length);
    expect(out.endsWith("…")).toBe(true);
    // First chars are preserved literally so the scheme is visible.
    expect(out.startsWith("data:image/png")).toBe(true);

    const blobOut = labelOf("blob:" + "x".repeat(500));
    expect(blobOut.endsWith("…")).toBe(true);
    expect(blobOut.startsWith("blob:")).toBe(true);

    // Short data: URLs (under the truncation limit) pass through whole.
    expect(labelOf("data:,hi")).toBe("data:,hi");
  });

  test("frameStepLabel handles missing stepTitle and url", () => {
    for (const frame of [null, {}, { stepTitle: "" }]) expect(frameStepLabel(frame)).toBe("(no navigation)");
  });

  test("buildFrameBannerLines line 1 includes PR + Test X of Y + identity", () => {
    const lines = banner({
      testIndex: 2,
      testCount: 5,
      file: "blog-post.spec.js",
      title: "displays the post title exactly once",
      stepLabel: "/blog/replacement-test-post-1/",
    });
    expect(lines[0]).toBe("PR #143 · Test 2 of 5 · blog-post.spec.js::displays the post title exactly once");
    expectInOrder(lines[0], ["PR #143", "Test 2 of 5", "blog-post.spec.js"]);
  });

  test("buildFrameBannerLines line 2 includes Step x of y, label, status (in that order)", () => {
    const lines = banner({ testCount: 3, stepIndex: 4, stepCount: 7, stepLabel: "Click the login button" });
    expect(lines[1]).toBe("Step 4 of 7: Click the login button · passed");
    expectInOrder(lines[1], ["Step 4 of 7", "Click the login button", "passed"]);
  });

  // Line 2 with a label derived by frameStepLabel, the common case for tests
  // that don't wrap their navs in test.step(): the host keeps the env
  // (local/prod) unambiguous, and an explicit stepTitle still wins verbatim.
  for (const [title, url, stepTitle, expected] of [
    [
      "buildFrameBannerLines line 2 falls back to host+path when no step name",
      "http://localhost:4000/blog/replacement-test-post-1/",
      undefined,
      "localhost/blog/replacement-test-post-1/",
    ],
    ["buildFrameBannerLines line 2: prod URL fallback renders <host><path>", "https://adamdaniel.ai/admin/", undefined, "adamdaniel.ai/admin/"],
    ["buildFrameBannerLines line 2: localhost+port strips the port", "http://localhost:4000/admin/", undefined, "localhost/admin/"],
    [
      "buildFrameBannerLines line 2: stepTitle present passes through unchanged",
      "https://adamdaniel.ai/admin/#/collections/posts",
      "Open the Posts collection",
      "Open the Posts collection",
    ],
  ]) {
    test(title, () => {
      const lines = banner({ prNumber: 200, stepLabel: labelOf(url, stepTitle) });
      expect(lines[1]).toBe(`Step 1 of 1: ${expected} · passed`);
      if (stepTitle) expect(lines[1]).not.toContain("adamdaniel.ai");
    });
  }

  test("buildFrameBannerLines line 3 reads `project: ... · <date+time TZ>` in America/New_York", () => {
    const summer = banner();
    expect(summer[2]).toBe("project: chromium-desktop · 2026-05-05 14:30:00 EDT");
    const winter = banner({ projectName: "firefox-desktop", endTime: new Date("2026-01-15T18:00:00Z") });
    expect(winter[2]).toBe("project: firefox-desktop · 2026-01-15 13:00:00 EST");
    // TZ abbrev must be present.
    expect(summer[2]).toMatch(/\bEDT\b/);
    expect(winter[2]).toMatch(/\bEST\b/);
  });

  test("buildFrameBannerLines uses each frame's own end-time, not a run-wide stamp", () => {
    const a = banner({ testCount: 2, file: "a.spec.js", title: "first" });
    const b = banner({
      testIndex: 2,
      testCount: 2,
      file: "b.spec.js",
      title: "second",
      stepLabel: "/y",
      endTime: new Date("2026-05-05T19:45:42Z"),
    });
    expect(a[2]).toContain("14:30:00 EDT");
    expect(b[2]).toContain("15:45:42 EDT");
    expect(a[2]).not.toBe(b[2]);
  });

  test("buildFrameBannerLines: rendering 5 fake test directories assigns X = 1..5 and Y = 5", () => {
    // The assembly's outer loop: testIndex iterates 1..N, testCount = N.
    const fakeMetas = [
      { file: "a.spec.js", title: "x", projectName: "chromium-desktop" },
      { file: "b.spec.js", title: "y", projectName: "chromium-desktop" },
      { file: "c.spec.js", title: "z", projectName: "chromium-desktop" },
      { file: "d.spec.js", title: "p", projectName: "firefox-desktop" },
      { file: "e.spec.js", title: "q", projectName: "webkit-desktop" },
    ];
    const lines = fakeMetas.map((m, i) =>
      banner({ prNumber: 99, testIndex: i + 1, testCount: fakeMetas.length, stepCount: 3, stepLabel: "/foo", ...m }),
    );
    for (let i = 0; i < 5; i++) {
      expect(lines[i][0]).toContain(`Test ${i + 1} of 5`);
      expect(lines[i][0]).toContain(fakeMetas[i].file);
      expect(lines[i][2]).toContain(`project: ${fakeMetas[i].projectName}`);
    }
  });

  test("sanitizeBannerText strips control chars and squeezes whitespace", () => {
    expect(sanitizeBannerText("abc def")).toBe("abc def");
    expect(sanitizeBannerText("a   b\nc")).toBe("a b c");
    expect(sanitizeBannerText("  trim me  ")).toBe("trim me");
  });

  test("sanitizeBannerText truncates oversized strings", () => {
    const out = sanitizeBannerText("x".repeat(BANNER_MAX_CHARS + 50));
    expect(out.length).toBeLessThanOrEqual(BANNER_MAX_CHARS);
    expect(out.endsWith("…")).toBe(true);
  });

  test("buildFrameBannerLines truncates very long step names without overflowing", () => {
    const lines = banner({ stepLabel: "a".repeat(500), projectName: "p" });
    // line 2 must not exceed the per-line cap.
    expect(lines[1].length).toBeLessThanOrEqual(BANNER_MAX_CHARS);
    expect(lines[1]).toMatch(/^Step 1 of 1: /);
  });
});

// ── Bucket assignment ────────────────────────────────────────────────
//
// The combined-aggregation stage subdivides the run by target environment so
// reviewers can scrub one bucket at a time. Buckets come from the FIRST
// captured frame's hostname per test (one rule beats per-frame fragmentation).

const expectBuckets = (hosts, bucket) => {
  for (const h of hosts) expect(bucketFor(h)).toBe(bucket);
};

test.describe("bucketFor: target env classification", () => {
  test("prod: apex adamdaniel.ai", () => {
    expectBuckets(["adamdaniel.ai"], "prod");
  });

  test("preview: preview-pr<N>.adamdaniel.ai", () => {
    expectBuckets(["preview-pr137.adamdaniel.ai", "preview-pr1.adamdaniel.ai", "preview-pr9999.adamdaniel.ai"], "preview");
  });

  test("local: localhost / 127.0.0.1 (port-agnostic)", () => {
    expectBuckets(["localhost", "127.0.0.1"], "local");
  });

  test("other: catch-all for blanks, unknown hosts, and oddballs", () => {
    expectBuckets(["", "about:blank", undefined, null, "github.com", "example.com"], "other");
  });

  test("preview rule does NOT match nearby strings", () => {
    // Non-preview-pr<digits> subdomains, and no `…adamdaniel.ai.attacker.com`.
    expectBuckets(
      [
        "staging.adamdaniel.ai",
        "preview.adamdaniel.ai",
        "preview-prabc.adamdaniel.ai",
        "preview-pr1.adamdaniel.ai.attacker.com",
        "preview-pr1.example.com",
      ],
      "other",
    );
  });

  test("prod rule does NOT match nearby strings", () => {
    // Only the apex is prod; other subdomains land in `other`.
    expectBuckets(["www.adamdaniel.ai", "api.adamdaniel.ai", "adamdaniel.ai.attacker.com"], "other");
  });

  test("BUCKETS list documents the four buckets in canonical order", () => {
    expect(BUCKETS).toEqual(["local", "preview", "prod", "other"]);
  });
});

test.describe("hostFromUrl: hostname extraction", () => {
  test("strips port from localhost / 127.0.0.1", () => {
    expect(hostFromUrl("http://localhost:4000/admin/")).toBe("localhost");
    expect(hostFromUrl("http://127.0.0.1:8080/api")).toBe("127.0.0.1");
  });

  test("returns the apex / subdomain for a normal URL", () => {
    expect(hostFromUrl("https://adamdaniel.ai/admin/")).toBe("adamdaniel.ai");
    expect(hostFromUrl("https://preview-pr137.adamdaniel.ai/")).toBe("preview-pr137.adamdaniel.ai");
    expect(hostFromUrl("https://example.com/page?q=1")).toBe("example.com");
  });

  test("returns empty string for blanks, about:blank, data:, blob:", () => {
    for (const u of ["", null, undefined, "about:blank", "data:image/png;base64,iVB", "blob:http://localhost:4000/abc-123"]) {
      expect(hostFromUrl(u)).toBe("");
    }
  });

  test("returns empty string for malformed URLs", () => {
    expect(hostFromUrl("not a url at all")).toBe("");
  });
});

test.describe("bucketForEntry: per-test bucket from FIRST frame's host", () => {
  const withFrames = (...urls) => ({ meta: { frames: urls.map((url) => ({ url })) } });

  test("uses the FIRST captured frame's host", () => {
    expect(bucketForEntry(withFrames("http://localhost:4000/admin/", "https://adamdaniel.ai/oauth-callback/"))).toBe("local");
  });

  test("entry with no frames falls through to `other`", () => {
    for (const e of [withFrames(), { meta: {} }, {}]) expect(bucketForEntry(e)).toBe("other");
  });

  test("preview-PR test buckets to preview regardless of subsequent navs", () => {
    expect(bucketForEntry(withFrames("https://preview-pr137.adamdaniel.ai/", "https://github.com/login"))).toBe("preview");
  });
});

// ── Bucketed combined-video assembly ─────────────────────────────────
//
// The combined-aggregation stage emits one mp4 per non-empty bucket and a
// manifest listing each test under its bucket. ffmpeg is FFMPEG=/bin/true, so
// only the wiring (output paths, manifest contents, bucket assignment) is
// asserted.

test.describe("buildBucketedCombinedVideos: per-bucket assembly", () => {
  test("emits one mp4 per non-empty bucket; manifest lists tests under their bucket", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vidv2-bucket-"));
    const videosRoot = path.join(tmpRoot, "per-test-videos");
    fs.mkdirSync(videosRoot, { recursive: true });

    // Six fake tests: local x3, prod x2, preview x1, none in `other` (which
    // must be skipped). Each stages an empty per-test mp4 so the concat list
    // resolves, even though /bin/true won't read it.
    const records = [
      ["a", "chromium-desktop", "18:30", "http://localhost:4000/", "a-local-1", "local"],
      ["b", "chromium-desktop", "18:31", "http://127.0.0.1:8080/", "b-local-2", "local"],
      ["c", "firefox-desktop", "18:32", "http://localhost:4000/admin/", "c-local-3", "local"],
      ["d", "chromium-desktop", "18:33", "https://adamdaniel.ai/", "d-prod-1", "prod"],
      ["e", "chromium-desktop", "18:34", "https://adamdaniel.ai/admin/", "e-prod-2", "prod"],
      ["f", "chromium-desktop", "18:35", "https://preview-pr200.adamdaniel.ai/", "f-preview-1", "preview"],
    ].map(([id, projectName, hhmm, url, name, bucket]) => {
      const perTestPath = path.join(videosRoot, `${name}.mp4`);
      fs.writeFileSync(perTestPath, "");
      const meta = {
        file: `${id}.spec.js`,
        title: `t${id}`,
        projectName,
        repeatEachIndex: 0,
        status: "passed",
        endTime: `2026-05-05T${hhmm}:00Z`,
        frames: [{ url }],
      };
      return { entry: { frames: ["0000.png"], meta }, perTestPath, bucket };
    });

    // Re-load the module under a fresh require cache so VIDEOS_ROOT / FFMPEG
    // take effect for this test.
    const modPath = require.resolve("./generate-test-videos");
    delete require.cache[modPath];
    const prevVideosRoot = process.env.VIDEOS_ROOT;
    const prevFfmpeg = process.env.FFMPEG;
    process.env.VIDEOS_ROOT = videosRoot;
    process.env.FFMPEG = "/bin/true";
    try {
      const mod = require(modPath);
      const emitted = mod.buildBucketedCombinedVideos(records);
      // Three non-empty buckets emit, `other` is skipped.
      expect(Object.keys(emitted).sort()).toEqual(["local", "preview", "prod"]);
      for (const b of ["local", "preview", "prod"]) {
        expect(emitted[b]).toBe(path.join(videosRoot, `_combined-${b}.mp4`));
      }
      // No `other` mp4 (zero records there), and no master `_combined.mp4`.
      expect(fs.existsSync(path.join(videosRoot, "_combined-other.mp4"))).toBe(false);
      expect(fs.existsSync(path.join(videosRoot, "_combined.mp4"))).toBe(false);

      const manifest = fs.readFileSync(mod.writeManifest(records, "143", emitted), "utf8");
      for (const s of [
        "Bucket local → _combined-local.mp4 (3 tests)",
        "Bucket preview → _combined-preview.mp4 (1 test)",
        "Bucket prod → _combined-prod.mp4 (2 tests)",
        "Bucket other → (empty — no combined video emitted)",
        ...["a-local-1", "b-local-2", "c-local-3", "d-prod-1", "e-prod-2", "f-preview-1"].map((n) => `${n}.mp4`),
        "PR:        #143",
        "Tests:     6",
      ]) {
        expect(manifest).toContain(s);
      }
      expect(manifest).toMatch(/Buckets:\s+local \| preview \| prod \| other/);
    } finally {
      // Restore env so other tests see the originals.
      if (prevVideosRoot === undefined) delete process.env.VIDEOS_ROOT;
      else process.env.VIDEOS_ROOT = prevVideosRoot;
      if (prevFfmpeg === undefined) delete process.env.FFMPEG;
      else process.env.FFMPEG = prevFfmpeg;
      delete require.cache[modPath];
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
