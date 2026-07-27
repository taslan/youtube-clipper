import type { CSSProperties } from "react";
import { storyboardFrameAt, type Storyboard, type VideoMetadata } from "./types";

const FALLBACK =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect fill="#2a2e31" width="160" height="90"/><text x="80" y="48" fill="#9a9690" font-size="12" text-anchor="middle" font-family="sans-serif">No preview</text></svg>`,
  );

export function VideoThumbnail({
  video,
  className = "",
}: {
  video: VideoMetadata;
  className?: string;
}) {
  const src =
    video.thumbnail_url ||
    (video.video_id
      ? `https://i.ytimg.com/vi/${video.video_id}/hqdefault.jpg`
      : FALLBACK);

  return (
    <img
      src={src}
      alt={video.title}
      className={`block bg-[var(--bg-input)] object-cover ${className}`}
      referrerPolicy="no-referrer"
      onError={(e) => {
        const el = e.currentTarget;
        if (el.src !== FALLBACK) el.src = FALLBACK;
      }}
    />
  );
}

/** Approximate start-frame from YouTube storyboard sprites; falls back to video thumbnail. */
export function StartFrameThumb({
  storyboard,
  startSeconds,
  fallbackUrl,
  title,
  className = "",
  width = 72,
  height = 40,
}: {
  storyboard: Storyboard | null | undefined;
  startSeconds: number;
  fallbackUrl?: string | null;
  title?: string;
  className?: string;
  width?: number;
  height?: number;
}) {
  const frame = storyboardFrameAt(storyboard, startSeconds);
  const displayW = width;
  const displayH = height;

  if (!frame) {
    return (
      <img
        src={fallbackUrl || FALLBACK}
        alt={title ? `${title} start` : "Start frame"}
        width={displayW}
        height={displayH}
        className={`rounded-sm object-cover bg-[var(--bg-input)] ${className}`}
        style={{ width: displayW, height: displayH }}
        referrerPolicy="no-referrer"
        onError={(e) => {
          const el = e.currentTarget;
          if (el.src !== FALLBACK) el.src = FALLBACK;
        }}
      />
    );
  }

  const scale = displayW / frame.cellWidth;
  const sheetW = frame.cellWidth * frame.columns * scale;
  const sheetH = frame.cellHeight * frame.rows * scale;

  const style: CSSProperties = {
    width: displayW,
    height: displayH,
    backgroundImage: `url(${frame.url})`,
    backgroundRepeat: "no-repeat",
    backgroundSize: `${sheetW}px ${sheetH}px`,
    backgroundPosition: `-${frame.col * displayW}px -${frame.row * displayH}px`,
  };

  return (
    <div
      role="img"
      aria-label={title ? `Start frame near ${title}` : "Approximate start frame"}
      className={`shrink-0 overflow-hidden rounded-sm bg-[var(--bg-input)] ${className}`}
      style={style}
    />
  );
}
