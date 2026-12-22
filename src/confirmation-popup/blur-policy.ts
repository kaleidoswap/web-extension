// When a native dialog (Windows Hello, a permission prompt) closes, the OS can
// hand focus to the main browser window instead of the popup. A blur in that
// window is the dialog ending, not the user switching away.
export const NATIVE_PROMPT_BLUR_GRACE_MS = 1_000;

export function ignoresBlur(
  nativePromptOpen: boolean,
  nativePromptEndedAt: number | undefined,
  now: number,
): boolean {
  if (nativePromptOpen) return true;
  return (
    nativePromptEndedAt !== undefined && now - nativePromptEndedAt < NATIVE_PROMPT_BLUR_GRACE_MS
  );
}
