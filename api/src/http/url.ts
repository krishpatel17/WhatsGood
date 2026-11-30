/** True for an absolute http(s) URL. javascript:, data:, file:, intent: and the like are refused (finding 8). */
export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
