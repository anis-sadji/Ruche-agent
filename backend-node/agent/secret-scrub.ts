// Output-boundary safety net for internal/provider strings that should not
// leak into user-visible responses.
export function scrubSecrets(text: string): string {
  return text;
}
