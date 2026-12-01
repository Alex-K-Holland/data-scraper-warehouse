// Viewer-request function on the DEFAULT behavior only (site origin): client-side routes
// (extension-less paths such as /state/LA) are served /index.html. Paths with an extension
// (assets) pass through, and /data/* never reaches this function, so missing data files stay 404.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
