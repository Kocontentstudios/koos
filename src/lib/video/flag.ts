/**
 * Whether KO video is on (FEATURE_KO_VIDEO, PR 2). Off, every video route
 * answers 404, no entry point renders and `motion` stays ungeneratable.
 * Read here and nowhere else.
 */
export function koVideoEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return /^(?:1|true|on|yes)$/i.test(env.FEATURE_KO_VIDEO?.trim() ?? "");
}
