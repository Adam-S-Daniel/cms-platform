/*
 * What an automated test may change on a production site (#1367).
 *
 * A prod test changes only content no public page renders. These are the
 * file shapes that qualify, and nothing else: each one is stamped noindex,
 * left out of the sitemap, every feed and every listing by the theme
 * (theme/lib/cms-platform-theme/exclude_e2e_posts.rb), or is an upload only
 * such an item points at.
 *
 * Read by the loops at run time (assertTestOnlyPath, for a path known only
 * then) and by e2e/prod-mutation-targets-lint.test.js, which holds every
 * prod-mutating spec's paths to this list. Pure Node.
 */
const TEST_ONLY_PATHS = Object.freeze([
  /^_posts\/\d{4}-\d{2}-\d{2}-e2e-[^/]+\.md$/,
  /^_e2e\/[^/]+\.md$/,
  /^_tags\/e2e-[^/]+\.md$/,
  /^_media\/(?:\d+-)?e2e-[^/]+\.md$/,
  /^_data\/e2e[-_][^/]+\.yml$/,
  /^assets\/images\/uploads\/e2e-[^/]+$/,
]);

function isTestOnlyPath(filePath) {
  return typeof filePath === "string" && TEST_ONLY_PATHS.some((re) => re.test(filePath));
}

// The path itself, or a throw that stops the run before it writes anything.
function assertTestOnlyPath(filePath) {
  if (!isTestOnlyPath(filePath)) {
    throw new Error(
      `${filePath} is not a test-only path: a prod test may change only content no public page renders (docs/CI-INVARIANTS.md, "A prod test is invisible to the public").`,
    );
  }
  return filePath;
}

module.exports = { TEST_ONLY_PATHS, isTestOnlyPath, assertTestOnlyPath };
