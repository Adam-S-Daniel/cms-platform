// Brands the /admin tab from the site's title. Loaded from <head> of
// admin/index.html, after cms-globals.js (which defines window.CMS_SITE_TITLE).
// A file rather than an inline script so the admin Content-Security-Policy
// needs no 'unsafe-inline' (#1197).

// window.CMS_SITE_TITLE comes from cms-globals.js, loaded first (see
// render-decap-config.rb). When present, brand the tab from the site's
// configured title; otherwise keep the neutral placeholder above.
if (window.CMS_SITE_TITLE) {
  document.title = window.CMS_SITE_TITLE + ' — Content Manager';
}
