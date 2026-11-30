/**
 * The `sandbox` tokens a file served from the user content site runs under
 * (T-873), one list for the server's CSP and the web's frame attribute: the
 * browser keeps only what both allow, so the two drifting apart would take
 * away whatever one of them forgot.
 *
 * `allow-same-origin` is safe only because that site is not todou's — each
 * card gets an origin of its own there. Popups, top navigation, presentation
 * and pointer lock stay closed.
 */
export const USERCONTENT_SANDBOX = [
  "allow-scripts",
  "allow-same-origin",
  "allow-forms",
  "allow-modals",
  "allow-downloads",
] as const;
