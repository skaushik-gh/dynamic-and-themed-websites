/** Deterministic hue (0-359) from a string, so every view gets its own
 * stable accent color without needing manual color configuration. */
export function hashHue(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h % 360;
}
