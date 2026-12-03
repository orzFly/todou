/**
 * The server's rule: an all-digit login would read as a user id. The `-` is
 * escaped because browsers compile a pattern with the `v` flag, which refuses
 * a bare one in a class and then ignores the whole pattern.
 */
export const LOGIN_PATTERN = "(?![0-9]+$)[a-z0-9][a-z0-9\\-]*";
