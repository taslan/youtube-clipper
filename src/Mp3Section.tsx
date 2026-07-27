import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AudioBitrateOption,
  MAX_QUEUE,
  Mp3Job,
  VideoMetadata,
  isYouTubeUrl,
  secondsToTs,
} from "./types";
import { VideoThumbnail } from "./thumbnails";
import { formatMetadataError } from "./metadataError";

const BITRATES: AudioBitrateOption[] = ["320", "192", "128"];

type Props = {
  cookiesPath: string;
  outputDir: string;
  onBrowseOutput: () => void;
  onOpenPath: (path: string) => void;
  onStatus: (message: string) => void;
};

export function Mp3Section({
  cookiesPath,
  outputDir,
  onBrowseOutput,
  onOpenPath,
  onStatus,
}: Props) {
  const [url, setUrl] = useState("");
  const [video, setVideo] = useState<VideoMetadata | null>(null);
  const [bitrate, setBitrate] = useState<AudioBitrateOption>("320");
  const [urlError, setUrlError] = useState("");
  const [urlErrorDetail, setUrlErrorDetail] = useState("");
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [queue, setQueue] = useState<Mp3Job[]>([]);
  const [nextId, setNextId] = useState(1);
  const [processing, setProcessing] = useState(false);
  const [status, setStatus] = useState("");

  const queuedCount = useMemo(
    () => queue.filter((j) => j.status === "queued").length,
    [queue],
  );
  const completedCount = useMemo(
    () => queue.filter((j) => j.status === "done" && j.output_file).length,
    [queue],
  );
  const urlLooksValid = isYouTubeUrl(url);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    listen<{ job: Mp3Job }>("mp3-progress", (event) => {
      const updated = event.payload.job;
      setQueue((prev) =>
        prev.map((j) =>
          j.id === updated.id
            ? {
                ...j,
                ...updated,
                video: {
                  ...j.video,
                  ...updated.video,
                  thumbnail_url:
                    updated.video.thumbnail_url ?? j.video.thumbnail_url,
                  storyboard: updated.video.storyboard ?? j.video.storyboard,
                },
              }
            : j,
        ),
      );
    }).then((u) => unsubs.push(u));
    listen<{ jobs: Mp3Job[] }>("mp3-queue-done", (event) => {
      setQueue((prev) =>
        event.payload.jobs.map((updated) => {
          const old = prev.find((j) => j.id === updated.id);
          if (!old) return updated;
          return {
            ...updated,
            video: {
              ...old.video,
              ...updated.video,
              thumbnail_url:
                updated.video.thumbnail_url ?? old.video.thumbnail_url,
              storyboard: updated.video.storyboard ?? old.video.storyboard,
            },
          };
        }),
      );
      setProcessing(false);
      setStatus("MP3 queue finished.");
      onStatus("MP3 queue finished.");
    }).then((u) => unsubs.push(u));
    return () => unsubs.forEach((u) => u());
  }, [onStatus]);

  const loadVideo = useCallback(async () => {
    const trimmed = url.trim();
    setUrlError("");
    setUrlErrorDetail("");
    if (!isYouTubeUrl(trimmed)) {
      setUrlError(
        "Enter a valid YouTube link (e.g. https://www.youtube.com/watch?v=emYGGGHT1mE).",
      );
      return;
    }
    setLoadingMeta(true);
    try {
      const meta = await invoke<VideoMetadata>("fetch_metadata", {
        req: {
          url: trimmed,
          cookies_path: cookiesPath || null,
        },
      });
      setVideo(meta);
      setStatus(`Loaded: ${meta.title}`);
      onStatus(`Loaded for MP3: ${meta.title}`);
    } catch (e) {
      const formatted = formatMetadataError(e);
      setUrlError(formatted.message);
      setUrlErrorDetail(formatted.detail);
    } finally {
      setLoadingMeta(false);
    }
  }, [url, cookiesPath, onStatus]);

  const addToQueue = () => {
    if (!video) {
      setStatus("Load a video first.");
      return;
    }
    if (queue.length >= MAX_QUEUE) {
      setStatus(`MP3 queue is full (${MAX_QUEUE} max).`);
      return;
    }
    const job: Mp3Job = {
      id: nextId,
      video,
      bitrate,
      status: "queued",
      progress: 0,
      error_message: null,
      output_file: null,
    };
    setQueue((q) => [...q, job]);
    setNextId((n) => n + 1);
    setStatus(`Added MP3 #${job.id}`);
  };

  const removeJob = (id: number) => {
    setQueue((q) => q.filter((j) => j.id !== id));
  };

  const clearQueue = () => {
    setQueue([]);
  };

  const runQueue = async () => {
    const pending = queue.filter((j) => j.status === "queued");
    if (pending.length === 0) {
      setStatus("No queued MP3s to process.");
      return;
    }
    setProcessing(true);
    setStatus("Processing MP3 queue…");
    onStatus("Processing MP3 queue…");
    try {
      await invoke("process_mp3_queue", {
        req: {
          jobs: queue,
          output_dir: outputDir,
          cookies_path: cookiesPath || null,
        },
      });
    } catch (e) {
      setProcessing(false);
      setStatus(String(e));
      onStatus(String(e));
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="min-w-0 flex-1 rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)] disabled:opacity-50"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (urlError) {
                setUrlError("");
                setUrlErrorDetail("");
              }
            }}
            placeholder="https://www.youtube.com/watch?v=…"
            onKeyDown={(e) =>
              e.key === "Enter" && !loadingMeta && urlLooksValid && loadVideo()
            }
            aria-label="YouTube URL for MP3"
            aria-invalid={Boolean(url.trim()) && !urlLooksValid}
            disabled={loadingMeta}
          />
          <button
            type="button"
            className={`inline-flex min-w-[7.5rem] items-center justify-center gap-2 rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] transition hover:bg-[var(--accent-hover)] ${
              loadingMeta ? "opacity-100" : "disabled:opacity-45"
            }`}
            onClick={loadVideo}
            disabled={loadingMeta || !urlLooksValid}
            aria-busy={loadingMeta}
          >
            {loadingMeta ? (
              <>
                <span className="btn-spinner" aria-hidden />
                <span>Loading</span>
              </>
            ) : (
              "Load"
            )}
          </button>
        </div>
        {url.trim() && !urlLooksValid && !urlError && (
          <p className="text-sm text-[var(--danger)]">
            Enter a valid YouTube link (e.g. https://www.youtube.com/watch?v=emYGGGHT1mE).
          </p>
        )}
        {urlError && (
          <p
            className="text-sm text-[var(--danger)]"
            title={urlErrorDetail || undefined}
          >
            {urlError}
            {urlErrorDetail && urlErrorDetail !== urlError && (
              <span className="mt-0.5 block text-xs text-[var(--fg-muted)]">
                {urlErrorDetail}
              </span>
            )}
          </p>
        )}
        {video && (
          <div className="flex flex-wrap items-center gap-3">
            <VideoThumbnail
              video={video}
              className="h-[72px] w-[128px] shrink-0 rounded-sm border border-[var(--border)]"
            />
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-medium">{video.title}</p>
              <p className="text-[var(--fg-muted)]">
                {secondsToTs(video.duration_seconds)} · full audio
              </p>
            </div>
            <label className="grid gap-1 text-sm">
              <span className="text-[var(--fg-muted)]">Bitrate</span>
              <select
                className="rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                value={bitrate}
                onChange={(e) =>
                  setBitrate(e.target.value as AudioBitrateOption)
                }
                disabled={processing}
                aria-label="MP3 bitrate"
              >
                {BITRATES.map((b) => (
                  <option key={b} value={b}>
                    {b} kbps
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="self-end rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)] disabled:opacity-45"
              onClick={addToQueue}
              disabled={processing}
            >
              Add to MP3 queue
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h3 className="text-sm font-semibold">MP3 queue</h3>
          <span className="text-sm text-[var(--fg-muted)]">
            {queuedCount} queued · {completedCount} done
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {queue.length > 0 && (
            <button
              type="button"
              className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm text-[var(--danger)] hover:border-[var(--danger)]/50 disabled:opacity-45"
              onClick={clearQueue}
              disabled={processing}
            >
              Clear queue
            </button>
          )}
          <span className="text-sm text-[var(--fg-muted)]">
            {queue.length} / {MAX_QUEUE}
          </span>
        </div>
      </div>

      <div className="overflow-auto rounded-sm border border-[var(--border)]">
        <table className="w-full min-w-[520px] border-collapse text-left text-sm">
          <thead className="bg-[var(--bg-elevated)] text-[var(--fg-muted)]">
            <tr>
              {[
                "Thumb",
                "Title",
                "Duration",
                "Bitrate",
                "Status",
                "Progress",
                "",
              ].map((h, i) => (
                <th key={`${h}-${i}`} className="px-3 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {queue.length === 0 && (
              <tr>
                <td
                  colSpan={7}
                  className="px-3 py-6 text-center text-[var(--fg-muted)]"
                >
                  No MP3s yet — load a video and add it to the queue.
                </td>
              </tr>
            )}
            {queue.map((job) => (
              <tr
                key={job.id}
                title={
                  [`#${job.id}`, job.error_message].filter(Boolean).join(" · ") ||
                  undefined
                }
                className="border-t border-[var(--border)]"
              >
                <td className="px-3 py-2">
                  <VideoThumbnail
                    video={job.video}
                    className="h-10 w-[71px] rounded-sm border border-[var(--border)]"
                  />
                </td>
                <td className="max-w-[220px] px-3 py-2">
                  <div className="truncate font-medium">{job.video.title}</div>
                  {job.error_message ? (
                    <div className="truncate text-xs text-[var(--danger)]">
                      {job.error_message}
                    </div>
                  ) : null}
                </td>
                <td className="px-3 py-2 tabular-nums">
                  {secondsToTs(job.video.duration_seconds)}
                </td>
                <td className="px-3 py-2 tabular-nums">{job.bitrate} kbps</td>
                <td className="px-3 py-2 capitalize">
                  <Mp3StatusPill status={job.status} />
                </td>
                <td className="px-3 py-2">
                  <div className="h-1.5 w-20 overflow-hidden rounded-sm bg-[var(--bg-input)]">
                    <div
                      className={`h-full bg-[var(--accent)] transition-all duration-300 ${
                        job.status === "processing" ? "progress-busy" : ""
                      }`}
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center justify-end gap-1.5">
                    {job.status === "done" && job.output_file && (
                      <button
                        type="button"
                        className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-xs hover:border-[var(--fg-muted)]"
                        onClick={() => onOpenPath(job.output_file!)}
                      >
                        Open
                      </button>
                    )}
                    <button
                      type="button"
                      className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-xs text-[var(--danger)] hover:border-[var(--danger)]/50 disabled:opacity-45"
                      disabled={processing || job.status === "processing"}
                      onClick={() => removeJob(job.id)}
                    >
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-[var(--fg-muted)]">Output</label>
        <input
          className="min-w-0 flex-1 rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-1.5 text-sm"
          value={outputDir}
          readOnly
        />
        <button
          type="button"
          className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm"
          onClick={onBrowseOutput}
        >
          Change…
        </button>
        <button
          type="button"
          className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm"
          onClick={() => outputDir && onOpenPath(outputDir)}
          disabled={!outputDir}
        >
          Open
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-sm text-[var(--fg-muted)]">
          {status}
        </span>
        <button
          type="button"
          className={`inline-flex min-w-[11rem] items-center justify-center gap-2 rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] transition hover:bg-[var(--accent-hover)] ${
            processing ? "opacity-100" : "disabled:opacity-45"
          }`}
          onClick={runQueue}
          disabled={processing || queue.every((j) => j.status !== "queued")}
          aria-busy={processing}
        >
          {processing ? (
            <>
              <span className="btn-spinner" aria-hidden />
              <span>Processing…</span>
            </>
          ) : (
            "Process MP3 queue"
          )}
        </button>
      </div>
    </section>
  );
}

function Mp3StatusPill({ status }: { status: Mp3Job["status"] }) {
  const colors: Record<Mp3Job["status"], string> = {
    queued: "text-[var(--fg-muted)]",
    processing: "text-[var(--accent)]",
    done: "text-[var(--success)]",
    failed: "text-[var(--danger)]",
  };
  return <span className={colors[status]}>{status}</span>;
}
