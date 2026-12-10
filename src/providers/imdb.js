/**
 * IMDb resolver boundary.
 *
 * Arc's public notes describe resolving studio MP4 trailers from an IMDb title ID.
 * They do not document a public API contract or a server-side endpoint that a
 * third-party addon can call. Keep this provider fail-closed until a permitted,
 * stable resolver is verified. Do not scrape authenticated playback sessions.
 */
export function createImdbProvider() {
  return {
    name: "IMDb",
    async resolve() {
      return [];
    }
  };
}
