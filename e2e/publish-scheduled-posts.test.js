// @lane: local — runs scripts/publish_scheduled_posts.py in a temp dir (no browser, no network)
/*
 * The daily scheduled-posts job: a hidden post whose Publish Date has come is
 * shown, dated the day it went live, and loses its Publish Date, so hiding it
 * again later is not undone by the next run. Everything else is left alone.
 * The clock is the script's --now, never the wall clock. The editor half (a
 * future date turns Hidden on, and so on) is publish-date-rules.test.js.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { test, expect } = require("./base");

const REPO_ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "publish_scheduled_posts.py");
const NOW = "2026-12-09T14:00:00+00:00";

const dirs = [];
test.afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function site(posts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scheduled-posts-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "_posts"));
  for (const [name, body] of Object.entries(posts)) fs.writeFileSync(path.join(dir, "_posts", name), body);
  return dir;
}

function run(dir) {
  const out = path.join(dir, "github-output");
  fs.writeFileSync(out, "");
  execFileSync("python3", [SCRIPT, "--now", NOW], { cwd: dir, env: { ...process.env, GITHUB_OUTPUT: out }, stdio: "pipe" });
  return fs.readFileSync(out, "utf8");
}

const read = (dir, name) => fs.readFileSync(path.join(dir, "_posts", name), "utf8");

test.describe("publish_scheduled_posts.py", () => {
  test("a due post is shown, dated the day it went live, and loses its Publish Date", () => {
    const dir = site({
      "2026-12-01-due.md": [
        "---",
        "title: Due",
        "date: 2026-12-01 10:00:00 -0500",
        "published: false",
        "publish_date: 2026-12-09 08:30:00 -0500",
        "slug: due",
        "---",
        "",
        "Body.",
        "",
      ].join("\n"),
    });
    const output = run(dir);
    expect(read(dir, "2026-12-01-due.md")).toBe(
      ["---", "title: Due", "date: 2026-12-09 08:30:00 -0500", "published: true", "slug: due", "---", "", "Body.", ""].join("\n"),
    );
    expect(output).toBe("changed=true\ncount=1\n");
  });

  test("not due, already shown, unset or unparseable: the file is left as it was", () => {
    const posts = {
      "a-future.md": "---\ntitle: F\ndate: 2026-12-01 10:00:00 -0500\npublished: false\npublish_date: 2099-01-01 09:00:00 -0500\n---\nBody.\n",
      "b-shown.md": "---\ntitle: S\ndate: 2026-12-01 10:00:00 -0500\npublished: true\npublish_date: 1999-01-01 09:00:00 -0500\n---\nBody.\n",
      "c-empty.md": "---\ntitle: E\npublished: false\npublish_date: ''\n---\nBody.\n",
      "d-junk.md": "---\ntitle: J\npublished: false\npublish_date: someday\n---\nBody.\n",
      "e-hidden.md": "---\ntitle: H\npublished: false\n---\nBody.\n",
    };
    const dir = site(posts);
    expect(run(dir)).toBe("changed=false\ncount=0\n");
    for (const [name, body] of Object.entries(posts)) expect(read(dir, name), name).toBe(body);
  });

  test("only the front matter is read: the same words in the body change nothing", () => {
    const body = "---\ntitle: B\npublished: true\n---\n\npublished: false\npublish_date: 1999-01-01\n";
    const dir = site({ "b.md": body });
    expect(run(dir)).toBe("changed=false\ncount=0\n");
    expect(read(dir, "b.md")).toBe(body);
  });

  test("a due post with no date line gets one", () => {
    const dir = site({ "n.md": "---\ntitle: N\npublished: false\npublish_date: '2026-12-08 09:00:00 +0000'\n---\nBody.\n" });
    run(dir);
    expect(read(dir, "n.md")).toBe("---\ntitle: N\npublished: true\ndate: '2026-12-08 09:00:00 +0000'\n---\nBody.\n");
  });
});
