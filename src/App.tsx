import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AspectRatioOption,
  ClipJob,
  CropAnchor,
  MAX_QUEUE,
  ResolutionOption,
  VideoMetadata,
  parseTsToSeconds,
  secondsToTs,
  validateClipTimes,
  isYouTubeUrl,
} from "./types";
import { StartFrameThumb, VideoThumbnail } from "./thumbnails";
import { TimelineRange } from "./TimelineRange";
import { Mp3Section } from "./Mp3Section";
import { TranscriptSection } from "./TranscriptSection";
import { formatMetadataError } from "./metadataError";

const RESOLUTIONS: ResolutionOption[] = ["Original", "1080p", "720p", "480p"];
const ASPECTS: AspectRatioOption[] = ["Original", "16:9", "1:1", "9:16"];
const ANCHORS: CropAnchor[] = ["Center", "Left", "Right"];

type AppTab = "clips" | "mp3" | "transcripts";
type Theme = "light" | "dark";

const THEME_KEY = "cliperrr-theme";

function readStoredTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    /* ignore */
  }
  return "dark";
}

const NAV_ITEMS: {
  id: AppTab;
  label: string;
  subtitle: string;
  icon: ReactNode;
}[] = [
    {
      id: "clips",
      label: "Clips",
      subtitle: `Download segments, crop for shorts, queue up to ${MAX_QUEUE}.`,
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4 shrink-0" aria-hidden>
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none" />
        </svg>
      ),
    },
    {
      id: "mp3",
      label: "MP3",
      subtitle: `Download full video audio as MP3. Queue up to ${MAX_QUEUE}.`,
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4 shrink-0" aria-hidden>
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </svg>
      ),
    },
    {
      id: "transcripts",
      label: "Transcripts",
      subtitle: `Add YouTube URLs one at a time, fetch transcripts (up to ${MAX_QUEUE}), then copy the text.`,
      icon: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4 shrink-0" aria-hidden>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 13h8M8 17h6" />
        </svg>
      ),
    },
  ];

const UPDATE_HINT =
  "Click on an item in the queue to update start and end times";

export default function App() {
  const [url, setUrl] = useState("");
  const [cookiesPath, setCookiesPath] = useState("");
  const [video, setVideo] = useState<VideoMetadata | null>(null);
  const [urlError, setUrlError] = useState("");
  const [urlErrorDetail, setUrlErrorDetail] = useState("");
  const [loadingMeta, setLoadingMeta] = useState(false);

  const [startTs, setStartTs] = useState("00:00");
  const [endTs, setEndTs] = useState("00:30");
  const [timeError, setTimeError] = useState("");
  const [resolution, setResolution] = useState<ResolutionOption>("Original");
  const [aspect, setAspect] = useState<AspectRatioOption>("Original");
  const [anchor, setAnchor] = useState<CropAnchor>("Center");
  const [blur, setBlur] = useState(false);

  const [queue, setQueue] = useState<ClipJob[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [nextId, setNextId] = useState(1);
  const [processing, setProcessing] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [status, setStatus] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [sidecarError, setSidecarError] = useState("");
  const [tab, setTab] = useState<AppTab>("clips");
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [theme, setTheme] = useState<Theme>(readStoredTheme);

  const completed = useMemo(
    () => queue.filter((c) => c.status === "done" && c.output_file),
    [queue],
  );

  const queuedCount = useMemo(
    () => queue.filter((c) => c.status === "queued").length,
    [queue],
  );

  const startSeconds = useMemo(() => {
    try {
      return parseTsToSeconds(startTs);
    } catch {
      return 0;
    }
  }, [startTs]);

  const endSeconds = useMemo(() => {
    try {
      return parseTsToSeconds(endTs);
    } catch {
      return Math.min(30, video?.duration_seconds ?? 30);
    }
  }, [endTs, video?.duration_seconds]);

  const advancedActive =
    Boolean(cookiesPath.trim()) ||
    resolution !== "Original" ||
    aspect !== "Original" ||
    blur ||
    anchor !== "Center";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  useEffect(() => {
    invoke<[string, string]>("get_default_dirs")
      .then(([out]) => setOutputDir(out))
      .catch((e) => setStatus(String(e)));
    invoke<[string, string]>("check_sidecars")
      .then(() => setSidecarError(""))
      .catch((e) => setSidecarError(String(e)));
  }, []);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    listen<{ clip: ClipJob }>("clip-progress", (event) => {
      const updated = event.payload.clip;
      setQueue((prev) =>
        prev.map((c) =>
          c.id === updated.id
            ? {
              ...c,
              ...updated,
              video: {
                ...c.video,
                ...updated.video,
                thumbnail_url:
                  updated.video.thumbnail_url ?? c.video.thumbnail_url,
                storyboard: updated.video.storyboard ?? c.video.storyboard,
              },
            }
            : c,
        ),
      );
    }).then((u) => unsubs.push(u));
    listen<{ clips: ClipJob[] }>("queue-done", (event) => {
      setQueue((prev) =>
        event.payload.clips.map((updated) => {
          const old = prev.find((c) => c.id === updated.id);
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
      setStatus("Queue finished.");
    }).then((u) => unsubs.push(u));
    return () => unsubs.forEach((u) => u());
  }, []);

  const applyRange = useCallback((start: number, end: number) => {
    setStartTs(secondsToTs(start));
    setEndTs(secondsToTs(end));
    setTimeError("");
  }, []);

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
      const defaultEnd = Math.min(30, Math.max(1, meta.duration_seconds));
      applyRange(0, defaultEnd);
      setStatus(`Loaded: ${meta.title}`);
    } catch (e) {
      const formatted = formatMetadataError(e);
      setUrlError(formatted.message);
      setUrlErrorDetail(formatted.detail);
    } finally {
      setLoadingMeta(false);
    }
  }, [url, cookiesPath, applyRange]);

  const browseCookies = async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Cookies", extensions: ["txt"] }],
    });
    if (typeof selected === "string") setCookiesPath(selected);
  };

  const browseOutput = async () => {
    const selected = await open({ directory: true, multiple: false });
    if (typeof selected === "string") setOutputDir(selected);
  };

  const buildClipFromForm = (id: number): ClipJob | null => {
    if (!video) {
      setTimeError("Load a video first.");
      return null;
    }
    try {
      const duration = validateClipTimes(startTs, endTs, video.duration_seconds);
      setTimeError("");
      return {
        id,
        video,
        start_seconds: parseTsToSeconds(startTs),
        end_seconds: parseTsToSeconds(endTs),
        duration_seconds: duration,
        resolution,
        aspect_ratio: aspect,
        crop_anchor: anchor,
        blur_background: blur,
        status: "queued",
        progress: 0,
        error_message: null,
        output_file: null,
      };
    } catch (e) {
      setTimeError(String(e));
      return null;
    }
  };

  const addToQueue = () => {
    if (queue.length >= MAX_QUEUE) {
      setStatus(`Queue is full (${MAX_QUEUE} max).`);
      return;
    }
    const clip = buildClipFromForm(nextId);
    if (!clip) return;
    setQueue((q) => [...q, clip]);
    setNextId((n) => n + 1);
    setSelectedId(clip.id);
    setStatus(`Added clip #${clip.id}`);
  };

  const updateSelected = () => {
    if (selectedId == null) return;
    const clip = buildClipFromForm(selectedId);
    if (!clip) return;
    setQueue((q) =>
      q.map((c) =>
        c.id === selectedId
          ? {
            ...clip,
            status: c.status === "processing" ? c.status : "queued",
            progress: 0,
            error_message: null,
            output_file: null,
          }
          : c,
      ),
    );
    setStatus(`Updated clip #${selectedId}`);
  };

  const removeClip = (id: number) => {
    setQueue((q) => q.filter((c) => c.id !== id));
    setSelectedId((current) => (current === id ? null : current));
  };

  const clearQueue = () => {
    setQueue([]);
    setSelectedId(null);
  };

  const selectClip = (clip: ClipJob) => {
    setSelectedId(clip.id);
    setStartTs(secondsToTs(clip.start_seconds));
    setEndTs(secondsToTs(clip.end_seconds));
    setResolution(clip.resolution);
    setAspect(clip.aspect_ratio);
    setAnchor(clip.crop_anchor);
    setBlur(clip.blur_background);
    setVideo(clip.video);
    setUrl(clip.video.url);
  };

  const runQueue = async () => {
    const pending = queue.filter((c) => c.status === "queued");
    if (pending.length === 0) {
      setStatus("No queued clips to process.");
      return;
    }
    setProcessing(true);
    setStatus("Processing queue…");
    try {
      await invoke("process_queue", {
        req: {
          clips: queue,
          output_dir: outputDir,
          cookies_path: cookiesPath || null,
        },
      });
    } catch (e) {
      setProcessing(false);
      setStatus(String(e));
    }
  };

  const openPath = async (path: string) => {
    try {
      await invoke("open_path", { req: { path } });
    } catch (e) {
      setStatus(String(e));
    }
  };

  const zipCompleted = async () => {
    const paths = completed.map((c) => c.output_file!).filter(Boolean);
    if (paths.length === 0) {
      setStatus("No completed clips to zip.");
      return;
    }
    setZipping(true);
    try {
      const dest = await invoke<string>("create_zip", {
        req: { paths, dest: null },
      });
      setStatus(`ZIP created: ${dest}`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setZipping(false);
    }
  };

  const onStartTsChange = (value: string) => {
    setStartTs(value);
    try {
      const s = parseTsToSeconds(value);
      const e = parseTsToSeconds(endTs);
      if (video && s < e) setTimeError("");
    } catch {
      /* keep typing */
    }
  };

  const onEndTsChange = (value: string) => {
    setEndTs(value);
    try {
      const s = parseTsToSeconds(startTs);
      const e = parseTsToSeconds(value);
      if (video && s < e) setTimeError("");
    } catch {
      /* keep typing */
    }
  };

  const updateDisabled = selectedId == null || processing;
  const urlLooksValid = isYouTubeUrl(url);
  const activeNav = NAV_ITEMS.find((item) => item.id === tab) ?? NAV_ITEMS[0];

  return (
    <div className="flex min-h-full bg-[var(--bg)] text-[var(--fg)]">
      <div
        className="pointer-events-none fixed inset-0 opacity-40"
        style={{
          background:
            "radial-gradient(ellipse 80% 50% at 10% -10%, var(--glow-a) 0%, transparent 55%), radial-gradient(ellipse 60% 40% at 100% 0%, var(--glow-b) 0%, transparent 50%)",
        }}
      />

      <aside
        className={`relative z-10 flex shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-elevated)] transition-[width] duration-200 ${navCollapsed ? "w-14" : "w-48"
          }`}
        aria-label="App navigation"
        aria-expanded={!navCollapsed}
      >
        <div
          className={`flex items-center px-3 py-4 ${navCollapsed ? "justify-center" : ""
            }`}
        >
          {navCollapsed ? (
            <span
              className="font-[family-name:var(--font-display)] text-lg font-bold tracking-tight text-[var(--accent)]"
              title="Cliperrr"
            >
              C
            </span>
          ) : (
            <p className="font-[family-name:var(--font-display)] text-xl font-bold tracking-tight text-[var(--fg)]">
              Cliperrr
            </p>
          )}
        </div>

        <nav className="flex flex-1 flex-col gap-1 p-2" aria-label="Pages">
          {NAV_ITEMS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-3 rounded-sm px-2.5 py-2 text-xs font-medium transition ${navCollapsed ? "justify-center" : ""
                  } ${active
                    ? "bg-[var(--accent)] text-[var(--accent-on)]"
                    : "text-[var(--fg-muted)] hover:bg-[var(--row-hover)] hover:text-[var(--fg)]"
                  }`}
                onClick={() => setTab(item.id)}
              >
                {item.icon}
                {!navCollapsed && <span>{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="flex flex-col gap-1 border-t border-[var(--border)] p-2">
          <button
            type="button"
            className={`flex w-full items-center gap-3 rounded-sm px-2.5 py-2 text-sm text-[var(--fg-muted)] transition hover:bg-[var(--row-hover)] hover:text-[var(--fg)] ${navCollapsed ? "justify-center" : ""
              }`}
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Light theme" : "Dark theme"}
          >
            {theme === "dark" ? (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="size-5 shrink-0"
                aria-hidden
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="size-5 shrink-0"
                aria-hidden
              >
                <path d="M21 14.5A8.5 8.5 0 0 1 9.5 3 7 7 0 1 0 21 14.5z" />
              </svg>
            )}
            {!navCollapsed && (
              <span>{theme === "dark" ? "Light" : "Dark"}</span>
            )}
          </button>
          <button
            type="button"
            className={`flex w-full items-center gap-3 rounded-sm px-2.5 py-2 text-sm text-[var(--fg-muted)] transition hover:bg-[var(--row-hover)] hover:text-[var(--fg)] ${navCollapsed ? "justify-center" : ""
              }`}
            onClick={() => setNavCollapsed((c) => !c)}
            aria-label={navCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={navCollapsed ? "Expand" : "Collapse"}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className={`size-5 shrink-0 transition-transform ${navCollapsed ? "rotate-180" : ""}`}
              aria-hidden
            >
              <path d="M15 6l-6 6 6 6" />
            </svg>
            {!navCollapsed && <span>Collapse</span>}
          </button>
        </div>
      </aside>

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 px-5 py-4">
          <header>
            <h1 className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight">
              {activeNav.label}
            </h1>
            <p className="mt-0.5 text-sm text-[var(--fg-muted)]">{activeNav.subtitle}</p>
          </header>

          {sidecarError && (
            <div className="rounded-sm border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3 py-2 text-sm text-[var(--danger)]">
              {sidecarError}
            </div>
          )}

          <div
            className={
              tab === "transcripts"
                ? "flex min-h-0 flex-1 flex-col"
                : "hidden"
            }
          >
            <TranscriptSection
              cookiesPath={cookiesPath}
              onCookiesPathChange={setCookiesPath}
              onBrowseCookies={browseCookies}
              onStatus={setStatus}
            />
          </div>
          <div
            className={
              tab === "mp3" ? "flex min-h-0 flex-1 flex-col" : "hidden"
            }
          >
            <Mp3Section
              cookiesPath={cookiesPath}
              outputDir={outputDir}
              onBrowseOutput={browseOutput}
              onOpenPath={openPath}
              onStatus={setStatus}
            />
          </div>
          <div
            className={
              tab === "clips"
                ? "flex min-h-0 flex-1 flex-col gap-4"
                : "hidden"
            }
          >
              {/* Source */}
              <section className="grid gap-2">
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
                    aria-label="YouTube URL"
                    aria-invalid={Boolean(url.trim()) && !urlLooksValid}
                    disabled={loadingMeta}
                  />
                  <button
                    type="button"
                    className={`inline-flex min-w-[7.5rem] items-center justify-center gap-2 rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] transition hover:bg-[var(--accent-hover)] ${loadingMeta
                      ? "opacity-100"
                      : "disabled:opacity-45"
                      }`}
                    onClick={loadVideo}
                    disabled={loadingMeta || !urlLooksValid}
                    aria-busy={loadingMeta}
                    aria-live="polite"
                    title={
                      url.trim() && !urlLooksValid
                        ? "Enter a valid YouTube watch, shorts, or youtu.be link"
                        : undefined
                    }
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
                  <p className="text-sm text-[var(--danger)]" title={urlErrorDetail || undefined}>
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
                        {secondsToTs(video.duration_seconds)}
                      </p>
                    </div>
                  </div>
                )}
              </section>

              {/* Range */}
              <section className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)]/80 p-3">
                <div className="mb-3 flex flex-wrap items-start gap-3">
                  <StartFrameThumb
                    storyboard={video?.storyboard}
                    startSeconds={startSeconds}
                    fallbackUrl={video?.thumbnail_url}
                    title={video?.title}
                    width={128}
                    height={72}
                    className="border border-[var(--border)]"
                  />
                  <div className="min-w-0 flex-1 grid gap-2">
                    <TimelineRange
                      duration={video?.duration_seconds ?? 0}
                      startSeconds={startSeconds}
                      endSeconds={endSeconds}
                      disabled={!video}
                      onChange={({ start, end }) => applyRange(start, end)}
                    />
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label="Start">
                        <input
                          className="field w-[5.5rem]"
                          value={startTs}
                          onChange={(e) => onStartTsChange(e.target.value)}
                          disabled={!video}
                        />
                      </Field>
                      <Field label="End">
                        <input
                          className="field w-[5.5rem]"
                          value={endTs}
                          onChange={(e) => onEndTsChange(e.target.value)}
                          disabled={!video}
                        />
                      </Field>
                      <div className="flex flex-wrap gap-2 pb-0.5">
                        <button
                          className="rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
                          onClick={addToQueue}
                          disabled={!video || processing}
                        >
                          Add to Queue
                        </button>
                        <span
                          title={updateDisabled && selectedId == null ? UPDATE_HINT : undefined}
                          className="inline-flex"
                        >
                          <button
                            className="rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2 text-sm hover:border-[var(--fg-muted)]"
                            onClick={updateSelected}
                            disabled={updateDisabled}
                          >
                            Update
                          </button>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
                {timeError && <p className="text-sm text-[var(--danger)]">{timeError}</p>}
              </section>

              {/* Advanced */}
              <details className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)]/50 px-3 py-2">
                <summary className="cursor-pointer list-none text-sm text-[var(--fg-muted)] marker:content-none [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-2">
                    <span className="font-medium text-[var(--fg)]">Advanced</span>
                    <span className="text-xs">cookies, resolution, aspect, crop</span>
                    {advancedActive && (
                      <span className="rounded-sm bg-[var(--accent)]/20 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--accent)]">
                        set
                      </span>
                    )}
                  </span>
                </summary>
                <div className="mt-3 grid gap-3 border-t border-[var(--border)] pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="w-20 shrink-0 text-sm text-[var(--fg-muted)]">Cookies</label>
                    <input
                      className="min-w-0 flex-1 rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                      value={cookiesPath}
                      onChange={(e) => setCookiesPath(e.target.value)}
                      placeholder="Optional Netscape cookies.txt"
                    />
                    <button
                      className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-sm hover:border-[var(--fg-muted)]"
                      onClick={browseCookies}
                    >
                      Browse…
                    </button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Field label="Resolution">
                      <select
                        className="field"
                        value={resolution}
                        onChange={(e) => setResolution(e.target.value as ResolutionOption)}
                      >
                        {RESOLUTIONS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Aspect">
                      <select
                        className="field"
                        value={aspect}
                        onChange={(e) => setAspect(e.target.value as AspectRatioOption)}
                      >
                        {ASPECTS.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Crop anchor">
                      <select
                        className="field"
                        value={anchor}
                        onChange={(e) => setAnchor(e.target.value as CropAnchor)}
                        disabled={aspect !== "9:16"}
                      >
                        {ANCHORS.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <label className="flex items-end gap-2 pb-2 text-sm">
                      <input
                        type="checkbox"
                        checked={blur}
                        onChange={(e) => setBlur(e.target.checked)}
                        className="size-4 accent-[var(--accent)]"
                      />
                      Blur background
                    </label>
                  </div>
                </div>
              </details>

              {/* Queue */}
              <section className="flex min-h-0 flex-1 flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex flex-wrap items-baseline gap-3">
                    <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold">
                      Queue
                    </h2>
                    <span className="text-sm text-[var(--fg-muted)]">
                      {queuedCount} queued · {completed.length} done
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
                  <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                    <thead className="bg-[var(--bg-elevated)] text-[var(--fg-muted)]">
                      <tr>
                        {["Frame", "Title", "Start", "End", "Status", "Progress", ""].map(
                          (h, i) => (
                            <th key={`${h}-${i}`} className="px-3 py-2 font-medium">
                              {h}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {queue.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-3 py-6 text-center text-[var(--fg-muted)]">
                            No clips yet — load a video and set a range.
                          </td>
                        </tr>
                      )}
                      {queue.map((clip) => (
                        <tr
                          key={clip.id}
                          onClick={() => selectClip(clip)}
                          title={
                            [
                              `#${clip.id}`,
                              clip.resolution,
                              clip.aspect_ratio,
                              clip.blur_background ? "blur" : null,
                              clip.error_message,
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          }
                          className={`cursor-pointer border-t border-[var(--border)] transition-colors ${selectedId === clip.id
                            ? "bg-[var(--accent)]/10"
                            : "hover:bg-[var(--row-hover)]"
                            }`}
                        >
                          <td className="px-3 py-2">
                            <StartFrameThumb
                              storyboard={clip.video.storyboard}
                              startSeconds={clip.start_seconds}
                              fallbackUrl={clip.video.thumbnail_url}
                              title={clip.video.title}
                            />
                          </td>
                          <td className="max-w-[200px] px-3 py-2">
                            <div className="truncate font-medium">{clip.video.title}</div>
                            <div className="truncate text-xs text-[var(--fg-muted)]">
                              {clip.resolution} · {clip.aspect_ratio}
                              {clip.blur_background ? " · blur" : ""}
                              {clip.error_message ? (
                                <span className="text-[var(--danger)]"> · error</span>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {secondsToTs(clip.start_seconds)}
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {secondsToTs(clip.end_seconds)}
                          </td>
                          <td className="px-3 py-2 capitalize">
                            <StatusPill status={clip.status} />
                          </td>
                          <td className="px-3 py-2">
                            <div className="h-1.5 w-20 overflow-hidden rounded-sm bg-[var(--bg-input)]">
                              <div
                                className={`h-full bg-[var(--accent)] transition-all duration-300 ${clip.status === "processing" ? "progress-busy" : ""
                                  }`}
                                style={{ width: `${clip.progress}%` }}
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center justify-end gap-1.5">
                              {clip.status === "done" && clip.output_file && (
                                <button
                                  type="button"
                                  className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-xs hover:border-[var(--fg-muted)]"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openPath(clip.output_file!);
                                  }}
                                >
                                  Open
                                </button>
                              )}
                              <button
                                type="button"
                                className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1 text-xs text-[var(--danger)] hover:border-[var(--danger)]/50 disabled:opacity-45"
                                disabled={processing || clip.status === "processing"}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeClip(clip.id);
                                }}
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
                    className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm"
                    onClick={browseOutput}
                  >
                    Change…
                  </button>
                  <button
                    className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm"
                    onClick={() => outputDir && openPath(outputDir)}
                    disabled={!outputDir}
                  >
                    Open
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={`inline-flex items-center justify-center gap-2 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-sm ${zipping ? "opacity-100" : "disabled:opacity-45"
                      }`}
                    onClick={zipCompleted}
                    disabled={completed.length === 0 || processing || zipping}
                    aria-busy={zipping}
                  >
                    {zipping ? (
                      <>
                        <span className="btn-spinner" aria-hidden />
                        <span>Zipping…</span>
                      </>
                    ) : (
                      "Generate ZIP"
                    )}
                  </button>
                  <span className="min-w-0 flex-1 text-sm text-[var(--fg-muted)]">{status}</span>
                  <button
                    type="button"
                    className={`inline-flex min-w-[9.5rem] items-center justify-center gap-2 rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] transition hover:bg-[var(--accent-hover)] ${processing ? "opacity-100" : "disabled:opacity-45"
                      }`}
                    onClick={runQueue}
                    disabled={processing || zipping || queue.every((c) => c.status !== "queued")}
                    aria-busy={processing}
                  >
                    {processing ? (
                      <>
                        <span className="btn-spinner" aria-hidden />
                        <span>Processing…</span>
                      </>
                    ) : (
                      "Process Queue"
                    )}
                  </button>
                </div>
              </section>
          </div>
        </div>
      </div>

      <style>{`
        .field {
          width: 100%;
          border-radius: 0.125rem;
          border: 1px solid var(--border);
          background: var(--bg-input);
          padding: 0.5rem 0.75rem;
          font-size: 0.875rem;
          outline: none;
        }
        .field:focus {
          border-color: var(--accent);
        }
        .field:disabled {
          opacity: 0.5;
        }
      `}</style>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="text-[var(--fg-muted)]">{label}</span>
      {children}
    </label>
  );
}

function StatusPill({ status }: { status: ClipJob["status"] }) {
  const colors: Record<ClipJob["status"], string> = {
    queued: "text-[var(--fg-muted)]",
    processing: "text-[var(--accent)]",
    done: "text-[var(--success)]",
    failed: "text-[var(--danger)]",
  };
  return <span className={colors[status]}>{status}</span>;
}
