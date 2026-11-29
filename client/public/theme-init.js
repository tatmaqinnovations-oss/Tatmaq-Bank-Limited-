// Sets the chosen display before the page paints, so a returning visitor never sees the other look flash. It has to be a separate file:
// the site's security policy does not allow scripts written into the page. Keep the key in step with src/state/display.ts.
(function () {
  var d = 'executive';
  // The deployment's default (VITE_DEFAULT_DISPLAY at build time). When it was not set the tag still holds the placeholder, which is ignored.
  var meta = document.querySelector('meta[name="default-display"]');
  var fallback = meta && meta.getAttribute('content');
  if (fallback === 'classic' || fallback === 'executive') d = fallback;
  try { var v = localStorage.getItem('tatmaq.display'); if (v === 'classic' || v === 'executive') d = v; } catch (e) { /* private mode */ }
  document.documentElement.setAttribute('data-display', d);
})();
