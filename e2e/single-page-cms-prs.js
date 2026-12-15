/*
 * The `cms/` pull request lookups the single-page loops share (#1068):
 * cms-publish-loop-single-page.spec.js (the host loop) and
 * cms-media-roundtrip-single-page.spec.js (the media loop).
 *
 * Reads and labels only, plus the close-and-drop-branch the specs' afterAll
 * safety nets use. Every write to a site's content still goes through the
 * Decap editor in the spec bodies.
 */
const { HOST_REPO } = require("./decap-pat");
const { addLabel, gh, describeError } = require("./github-actions-poll");

function isCmsPr(p) {
  return p && p.head && typeof p.head.ref === "string" && p.head.ref.startsWith("cms/");
}

// Belt-and-braces `cms/ready` on a delete PR the shim opened for the file.
// Returns the PR number, or null when none showed up (Decap committed the
// delete straight to main, which is fine).
async function labelPrRemoving(filePath, { logPrefix = "[single-page-loop]" } = {}) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    let prs = [];
    try {
      prs = await gh(`/repos/${HOST_REPO}/pulls?state=open&base=main&per_page=50`);
    } catch (_) {
      /* transient — retry */
    }
    for (const pr of (prs || []).filter(isCmsPr)) {
      let files;
      try {
        files = await gh(`/repos/${HOST_REPO}/pulls/${pr.number}/files?per_page=100`);
      } catch (_) {
        continue;
      }
      if (files.some((f) => f.filename === filePath && f.status === "removed")) {
        try {
          await addLabel({ prNumber: pr.number, label: "cms/ready" });
        } catch (e) {
          console.warn(`${logPrefix} could not label PR #${pr.number}: ${describeError(e)}`);
        }
        return pr.number;
      }
    }
    await new Promise((r) => setTimeout(r, 6000));
  }
  return null;
}

// Find the `cms/` PR that carries this run's marker for `filePath`, open OR already merged.
// On a content-route site a publish can merge within a minute, before the spec first looks
// (jodidaniel.com run 45532549161: the create PR merged 63 seconds after it opened), so an
// open-only search times out on a publish that worked. A closed, unmerged PR never counts.
async function findCmsPr({ filePath, marker, timeoutMs, excludeNumbers = [] }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const prs = await gh(`/repos/${HOST_REPO}/pulls?state=all&base=main&per_page=30`);
    for (const pr of (prs || []).filter(isCmsPr)) {
      if (excludeNumbers.includes(pr.number)) continue;
      if (pr.state === "closed" && !pr.merged_at) continue;
      const files = await gh(`/repos/${HOST_REPO}/pulls/${pr.number}/files?per_page=100`);
      if (
        files.some(
          (f) => f.filename === filePath && typeof f.patch === "string" && f.patch.includes(marker),
        )
      ) {
        return pr;
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(`No cms/ PR (open or merged) changed ${filePath} with marker ${marker} in time.`);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

// Belt-and-braces `cms/ready`, only while the PR is still open.
async function labelIfOpen(pr) {
  if (pr.state === "open" && !pr.merged_at) await addLabel({ prNumber: pr.number, label: "cms/ready" });
}

// DELETE a branch ref. GitHub answers 204 with no body, which `gh` reports as a status-only
// SyntaxError; an already-gone branch (404 or 422) is also fine.
async function deleteBranch(branch) {
  try {
    await gh(`/repos/${HOST_REPO}/git/refs/heads/${branch}`, { method: "DELETE" });
  } catch (e) {
    const ok = (e instanceof SyntaxError && e.status === 204) || e.status === 404 || e.status === 422;
    if (!ok) throw e;
  }
}

async function closePr(number) {
  await gh(`/repos/${HOST_REPO}/pulls/${number}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state: "closed" }),
  });
}

// Close (and drop the branch of) every open `cms/` PR into main that REMOVES filePath.
async function closeOpenPrsRemovingFile(filePath) {
  const closed = [];
  const prs = await gh(`/repos/${HOST_REPO}/pulls?state=open&base=main&per_page=100`);
  for (const pr of (prs || []).filter(isCmsPr)) {
    const files = await gh(`/repos/${HOST_REPO}/pulls/${pr.number}/files?per_page=100`);
    if (!files.some((f) => f.filename === filePath && f.status === "removed")) continue;
    await closePr(pr.number);
    await deleteBranch(pr.head.ref);
    closed.push(`#${pr.number}`);
  }
  return closed;
}

// Open PRs on `branch` whose diff of `filePath` carries `marker`: a run's own
// edit, never an editor's draft on the same branch.
async function openPrsOnBranchWithMarker({ branch, filePath, marker }) {
  const prs = await gh(`/repos/${HOST_REPO}/pulls?state=open&base=main&per_page=100`);
  const ours = [];
  for (const pr of (prs || []).filter((p) => p.head && p.head.ref === branch)) {
    const files = await gh(`/repos/${HOST_REPO}/pulls/${pr.number}/files?per_page=100`);
    if (
      files.some(
        (f) => f.filename === filePath && typeof f.patch === "string" && f.patch.includes(marker),
      )
    ) {
      ours.push(pr);
    }
  }
  return ours;
}

// Numbers of the open PRs on a branch (an editor's draft, if any).
async function openPrNumbersOnBranch(branch) {
  const prs = await gh(`/repos/${HOST_REPO}/pulls?state=open&base=main&per_page=100`);
  return (prs || []).filter((p) => p.head && p.head.ref === branch).map((p) => p.number);
}

module.exports = {
  labelPrRemoving,
  findCmsPr,
  labelIfOpen,
  deleteBranch,
  closePr,
  closeOpenPrsRemovingFile,
  openPrsOnBranchWithMarker,
  openPrNumbersOnBranch,
};
