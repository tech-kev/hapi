// Static hosts serve 404.html for unknown paths: remember the path and let
// the SPA restore it. A file (not inline) so script-src 'self' allows it.
sessionStorage.setItem('spaRedirect', window.location.pathname + window.location.search + window.location.hash)
window.location.replace('/')
