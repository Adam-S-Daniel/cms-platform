// The deployed-commit and platform-release pills of admin/index.html (see
// the comment above its <script> tag). A file rather than an inline script
// so the admin Content-Security-Policy needs no 'unsafe-inline' (#1197).

(function () {
  // Repo derived from the injected identity (render-decap-config.rb writes
  // window.CMS_REPO to cms-globals.js at build, loaded before this script). Mirrors how
  // posts-list-enhance.js consumes the same global.
  var REPO_URL = 'https://github.com/' + window.CMS_REPO;
  fetch('commit.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (c) {
      // Expose the DEPLOYED backend branch for publish-via-auto-merge's
      // delete-ref scoping (#114): deploy-production writes
      // branch:"main", deploy-preview writes the PR head ref (the
      // preview backend branch). Deliberately NOT part of the Ruby
      // render-time window.CMS_* injection — the render hooks run at
      // BUILD time and don't know the deployed branch; commit.json is
      // written at DEPLOY time. Fail-closed by construction: a missing
      // / unreadable commit.json leaves this undefined, which disables
      // the shim's multi-segment delete-ref recovery.
      if (c && c.branch) window.CMS_BACKEND_BRANCH = c.branch;
      if (!c || !c.sha) return;
      var a = document.createElement('a');
      a.id = 'cms-commit-pill';
      // Deployment metadata, not content: the visual-regression text
      // check strips [data-visreg-ignore] nodes before diffing (the
      // deployed sha differs between prod and a CI build by
      // definition, and must not force the manual review gate).
      a.setAttribute('data-visreg-ignore', '');
      a.href = REPO_URL + '/commit/' + c.sha;
      a.target = '_blank';
      a.rel = 'noopener';
      a.title = 'Deployed commit — opens on GitHub';
      // The short sha only. On a preview, the branch and the deploy time
      // are in branch-binding-banner.js's banner at the top of the page
      // ("You are editing <host>, deployed N ago"), which links the pull
      // request by title, so the pill no longer repeats them.
      a.innerHTML = '<span>' + escapeHTML(c.sha.slice(0, 7)) + '</span>';
      // Bottom-right corner, tucked above the floating Live Preview
      // / Reviews links (their `bottom` offsets were bumped up in the
      // <style> block above to make room for this pill stack). Was
      // at top:60px right:12px and overlapped Decap's editor toolbar
      // on narrow viewports / when Decap surfaces an extra
      // notification banner. Bottom-right doesn't conflict with form
      // fields and leaves the attention-grabbing top of the page
      // alone. `bottom:1.75rem` (rather than the very corner) leaves
      // room for the platform-release pill directly below it.
      // Subdued everywhere: informational, not actionable.
      a.style.cssText = [
        'position:fixed',
        'bottom:1.75rem',
        'right:0.25rem',
        'z-index:10000',
        'padding:0.15rem 0.45rem',
        'background:rgba(255,255,255,0.75)',
        'border:1px solid rgba(208,215,222,0.6)',
        'border-radius:var(--cms-ui-radius-sm)',
        'color:var(--cms-ui-subtle)',
        'font-family:var(--cms-ui-font-mono)',
        'font-size:0.65rem',
        'letter-spacing:0.03em',
        'text-decoration:none',
        'opacity:0.7',
        'transition:opacity 0.15s,border-color 0.15s,color 0.15s'
      ].join(';') + ';';
      a.onmouseenter = function () {
        a.style.borderColor = 'var(--cms-ui-accent)';
        a.style.color = 'var(--cms-ui-text)';
        a.style.opacity = '1';
      };
      a.onmouseleave = function () {
        a.style.borderColor = 'rgba(208,215,222,0.6)';
        a.style.color = 'var(--cms-ui-subtle)';
        a.style.opacity = '0.7';
      };
      document.body.appendChild(a);

      // Platform-version pill — which cms-platform release (tag) this
      // site's admin was built from, sourced from the site's own
      // platform.lock via commit.json's platform_repo/platform_ref
      // (scripts/write-commit-json.sh and the deploy workflows write
      // them; both empty when platform.lock is absent or the fields
      // are missing — treat empty as "not present", same as no pill).
      // Stacked directly below the commit pill, same right offset,
      // at the corner's bottom:0.25rem — the slot the commit pill
      // used to occupy before it moved up to make room.
      if (c.platform_repo && c.platform_ref) {
        var p = document.createElement('a');
        p.id = 'cms-platform-pill';
        p.setAttribute('data-visreg-ignore', '');
        p.href = 'https://github.com/' + c.platform_repo + '/releases/tag/' + c.platform_ref;
        p.target = '_blank';
        p.rel = 'noopener';
        p.title = 'cms-platform release — opens on GitHub';
        p.innerHTML = '<span>platform ' + escapeHTML(c.platform_ref) + '</span>';
        p.style.cssText = [
          'position:fixed',
          'bottom:0.25rem',
          'right:0.25rem',
          'z-index:10000',
          'padding:0.15rem 0.45rem',
          'background:rgba(255,255,255,0.75)',
          'border:1px solid rgba(208,215,222,0.6)',
          'border-radius:var(--cms-ui-radius-sm)',
          'color:var(--cms-ui-subtle)',
          'font-family:var(--cms-ui-font-mono)',
          'font-size:0.65rem',
          'letter-spacing:0.03em',
          'text-decoration:none',
          'opacity:0.7',
          'transition:opacity 0.15s,border-color 0.15s,color 0.15s'
        ].join(';') + ';';
        p.onmouseenter = function () {
          p.style.borderColor = 'var(--cms-ui-accent)';
          p.style.color = 'var(--cms-ui-text)';
          p.style.opacity = '1';
        };
        p.onmouseleave = function () {
          p.style.borderColor = 'rgba(208,215,222,0.6)';
          p.style.color = 'var(--cms-ui-subtle)';
          p.style.opacity = '0.7';
        };
        document.body.appendChild(p);
      }
    })
    .catch(function () { /* offline / 404 — leave hidden */ });

  function escapeHTML(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
})();
