/**
 * Imported by the tests that write a session record themselves. The extension
 * writes 0600 files in a 0700 directory, and a record that somebody else could
 * have written is passed over (T-1063), which under a umask of 002 is what a
 * plain `writeFileSync` leaves.
 */
process.umask(0o077);
