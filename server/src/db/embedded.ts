/**
 * The serverless bundle has no migrations folder next to it, so the build (scripts/build-api.mjs) replaces this module with one that
 * carries every SQL file as text. When running from source this stays null and the files are read from disk.
 */
export const embeddedMigrations: Record<string, string> | null = null;
