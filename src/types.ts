export type ClipStatus = "queued" | "processing" | "done" | "failed";

export type ResolutionOption = "Original" | "1080p" | "720p" | "480p";
export type AspectRatioOption = "Original" | "16:9" | "1:1" | "9:16";
export type CropAnchor = "Center" | "Left" | "Right";
export type AudioBitrateOption = "320" | "192" | "128";

export interface StoryboardFragment {
  url: string;
  duration: number;
}

export interface Storyboard {
  columns: number;
  rows: number;
  cell_width: number;
  cell_height: number;
  fragments: StoryboardFragment[];
}

export interface VideoMetadata {
  url: string;
  video_id: string;
  title: string;
  duration_seconds: number;
  max_height: number;
  thumbnail_url: string | null;
  storyboard: Storyboard | null;
}

export interface ClipJob {
  id: number;
  video: VideoMetadata;
  start_seconds: number;
  end_seconds: number;
  duration_seconds: number;
  resolution: ResolutionOption;
  aspect_ratio: AspectRatioOption;
  crop_anchor: CropAnchor;
  blur_background: boolean;
  status: ClipStatus;
  progress: number;
  error_message: string | null;
  output_file: string | null;
}

export interface Mp3Job {
  id: number;
  video: VideoMetadata;
  bitrate: AudioBitrateOption;
  status: ClipStatus;
  progress: number;
  error_message: string | null;
  output_file: string | null;
}

export interface TranscriptCue {
  start_seconds: number;
  text: string;
}

export interface TranscriptResult {
  url: string;
  video_id: string;
  title: string;
  language: string;
  is_auto: boolean;
  cues: TranscriptCue[];
}

export type TranscriptRowStatus = "pending" | "loading" | "done" | "failed";

export interface TranscriptRow {
  id: number;
  url: string;
  status: TranscriptRowStatus;
  result: TranscriptResult | null;
  error: string | null;
}

/** Format cues as plain text; optionally prefix each line with [mm:ss] / [hh:mm:ss]. */
export function formatTranscriptText(
  cues: TranscriptCue[],
  includeTimestamps: boolean,
): string {
  return cues
    .map((c) => {
      const text = c.text.trim();
      if (!includeTimestamps) return text;
      const total = Math.max(0, Math.floor(c.start_seconds));
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      const ts =
        h > 0
          ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
          : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
      return `[${ts}] ${text}`;
    })
    .filter(Boolean)
    .join("\n");
}

export interface StoryboardFrame {
  url: string;
  col: number;
  row: number;
  cellWidth: number;
  cellHeight: number;
  columns: number;
  rows: number;
}

/** Approximate frame at `seconds` from YouTube storyboard sprites. */
export function storyboardFrameAt(
  storyboard: Storyboard | null | undefined,
  seconds: number,
): StoryboardFrame | null {
  if (!storyboard || storyboard.fragments.length === 0) return null;
  const { columns, rows, cell_width, cell_height, fragments } = storyboard;
  const framesPerSheet = columns * rows;
  if (framesPerSheet <= 0) return null;

  const t = Math.max(0, seconds);
  let elapsed = 0;
  for (const frag of fragments) {
    const fragEnd = elapsed + frag.duration;
    if (t < fragEnd || frag === fragments[fragments.length - 1]) {
      const local = Math.min(Math.max(t - elapsed, 0), Math.max(frag.duration - 1e-6, 0));
      const frameDuration = frag.duration / framesPerSheet;
      let index = frameDuration > 0 ? Math.floor(local / frameDuration) : 0;
      index = Math.min(Math.max(index, 0), framesPerSheet - 1);
      return {
        url: frag.url,
        col: index % columns,
        row: Math.floor(index / columns),
        cellWidth: cell_width,
        cellHeight: cell_height,
        columns,
        rows,
      };
    }
    elapsed = fragEnd;
  }
  return null;
}

export function parseTsToSeconds(ts: string): number {
  const parts = ts.trim().split(":");
  let h = 0;
  let m: number;
  let s: number;
  if (parts.length === 2) {
    m = Number(parts[0]);
    s = Number(parts[1]);
  } else if (parts.length === 3) {
    h = Number(parts[0]);
    m = Number(parts[1]);
    s = Number(parts[2]);
  } else {
    throw new Error("Invalid timestamp format. Use MM:SS or HH:MM:SS.");
  }
  if ([h, m, s].some((n) => Number.isNaN(n))) {
    throw new Error("Invalid timestamp format. Use MM:SS or HH:MM:SS.");
  }
  if (h < 0 || m < 0) throw new Error("Hours and minutes must be non-negative.");
  if (s < 0 || s >= 60) throw new Error("Seconds must be between 0 and 59.");
  return h * 3600 + m * 60 + s;
}

export function secondsToTs(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function validateClipTimes(
  startTs: string,
  endTs: string,
  videoDuration: number,
): number {
  const start = parseTsToSeconds(startTs);
  const end = parseTsToSeconds(endTs);
  if (start >= end) throw new Error("Start time must be before end time.");
  if (start > videoDuration) throw new Error("Start time exceeds video duration.");
  if (end > videoDuration) throw new Error("End time exceeds video duration.");
  const duration = end - start;
  if (duration > 600) throw new Error("Clip length must be 10 minutes or less.");
  return duration;
}

export const MAX_QUEUE = 5;

/** Matches common YouTube watch / shorts / embed / youtu.be URLs with an 11-char video id. */
export const YOUTUBE_URL_REGEX =
  /^(https?:\/\/)?(www\.|m\.)?(youtube\.com\/(watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})\b([?&/#][^\s]*)?$/i;

export function isYouTubeUrl(raw: string): boolean {
  return YOUTUBE_URL_REGEX.test(raw.trim());
}

