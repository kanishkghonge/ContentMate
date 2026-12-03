// The site is deployed straight from the repo, so without this the editing
// worker's code, prompt and setup notes would be downloadable at /edit-worker/*.
// Pages Functions run before static files, so this hides the whole folder.
export function onRequest() {
  return new Response('Not found', { status: 404 });
}
