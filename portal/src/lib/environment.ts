/**
 * Fail-closed check for builds tied to one database (the reviewer build).
 *
 * A review build is compiled with VITE_EXPECTED_ENVIRONMENT=review. After sign-in the
 * database reports its own environment (public.my_access → deployment_settings.environment).
 * If they differ — or the database cannot say, as an older or unrelated database can't —
 * the build is connected to the wrong database: the person is signed out and nothing is shown.
 * Builds without the variable (development, the hosted demo) are unaffected.
 */
export const EXPECTED_ENVIRONMENT: string | null = (import.meta.env.VITE_EXPECTED_ENVIRONMENT as string | undefined) || null;

export function isEnvironmentMismatch(
  expected: string | null,
  sessionUserId: string | null,
  accessLoadedFor: string | null,
  environment: string | null | undefined,
): boolean {
  if (!expected || !sessionUserId) return false;
  // Decide only once the database has answered for THIS session (avoids a false alarm while loading).
  if (accessLoadedFor !== sessionUserId) return false;
  return environment !== expected;
}
