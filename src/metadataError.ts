/** Map noisy yt-dlp errors to short UI copy; keep raw for title/debug. */
export function formatMetadataError(raw: unknown): { message: string; detail: string } {
  const detail = String(raw).trim();
  const lower = detail.toLowerCase();
  if (
    lower.includes("incomplete youtube id") ||
    lower.includes("looks truncated")
  ) {
    return {
      message:
        "That YouTube link looks incomplete or invalid. Check the URL and try again.",
      detail,
    };
  }
  const stripped = detail
    .replace(/^ERROR:\s*/i, "")
    .replace(/^\[youtube(?::[^\]]+)?\]\s*/i, "")
    .replace(/^[a-z0-9_-]+:\s*/i, "")
    .trim();
  return {
    message: stripped || detail || "Failed to load video.",
    detail,
  };
}
