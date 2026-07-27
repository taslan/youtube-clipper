import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  MAX_QUEUE,
  TranscriptResult,
  TranscriptRow,
  formatTranscriptText,
  isYouTubeUrl,
} from "./types";

type Props = {
  cookiesPath: string;
  onCookiesPathChange: (path: string) => void;
  onBrowseCookies: () => void;
  onStatus: (message: string) => void;
};

export function TranscriptSection({
  cookiesPath,
  onCookiesPathChange,
  onBrowseCookies,
  onStatus,
}: Props) {
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState("");
  const [includeTimestamps, setIncludeTimestamps] = useState(true);
  const [rows, setRows] = useState<TranscriptRow[]>([]);
  const [fetching, setFetching] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [nextId, setNextId] = useState(1);

  const pendingCount = useMemo(
    () => rows.filter((r) => r.status === "pending" || r.status === "failed").length,
    [rows],
  );
  const urlLooksValid = isYouTubeUrl(url);

  const addToQueue = () => {
    const trimmed = url.trim();
    setUrlError("");
    if (!isYouTubeUrl(trimmed)) {
      setUrlError(
        "Enter a valid YouTube link (e.g. https://www.youtube.com/watch?v=emYGGGHT1mE).",
      );
      return;
    }
    if (rows.some((r) => r.url === trimmed)) {
      onStatus("That URL is already in the queue.");
      return;
    }
    if (rows.length >= MAX_QUEUE) {
      onStatus(`Transcript queue is full (${MAX_QUEUE} max).`);
      return;
    }
    const row: TranscriptRow = {
      id: nextId,
      url: trimmed,
      status: "pending",
      result: null,
      error: null,
    };
    setRows((prev) => [...prev, row]);
    setNextId((n) => n + 1);
    setUrl("");
    onStatus(`Added transcript #${row.id}`);
  };

  const removeRow = (id: number) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const clearQueue = () => {
    setRows([]);
  };

  const fetchAll = async () => {
    const toFetch = rows.filter(
      (r) => r.status === "pending" || r.status === "failed",
    );
    if (toFetch.length === 0) {
      onStatus("No pending transcripts to fetch.");
      return;
    }
    setFetching(true);
    onStatus(`Fetching ${toFetch.length} transcript(s)…`);

    for (const row of toFetch) {
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id ? { ...r, status: "loading", error: null } : r,
        ),
      );
      try {
        const result = await invoke<TranscriptResult>("fetch_transcript", {
          req: {
            url: row.url,
            cookies_path: cookiesPath || null,
          },
        });
        setRows((prev) =>
          prev.map((r) =>
            r.id === row.id
              ? { ...r, status: "done", result, error: null }
              : r,
          ),
        );
      } catch (e) {
        const message = String(e).trim() || "Failed to fetch transcript.";
        setRows((prev) =>
          prev.map((r) =>
            r.id === row.id
              ? { ...r, status: "failed", result: null, error: message }
              : r,
          ),
        );
      }
    }

    setFetching(false);
    onStatus("Transcript fetch finished.");
  };

  const copyRow = async (row: TranscriptRow) => {
    if (!row.result) return;
    const text = formatTranscriptText(row.result.cues, includeTimestamps);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(row.id);
      onStatus(`Copied transcript: ${row.result.title}`);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === row.id ? null : cur));
      }, 1500);
    } catch {
      onStatus("Failed to copy to clipboard.");
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="w-20 shrink-0 text-sm text-[var(--fg-muted)]">
          Cookies
        </label>
        <input
          className="min-w-0 flex-1 rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          value={cookiesPath}
          onChange={(e) => onCookiesPathChange(e.target.value)}
          placeholder="Optional Netscape cookies.txt"
        />
        <button
          type="button"
          className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2 text-sm hover:border-[var(--fg-muted)]"
          onClick={onBrowseCookies}
        >
          Browse…
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          className="min-w-0 flex-1 rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)] disabled:opacity-50"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            if (urlError) setUrlError("");
          }}
          placeholder="https://www.youtube.com/watch?v=…"
          aria-label="YouTube URL"
          disabled={fetching}
          onKeyDown={(e) =>
            e.key === "Enter" && !fetching && urlLooksValid && addToQueue()
          }
        />
        <button
          type="button"
          className="rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)] disabled:opacity-45"
          onClick={addToQueue}
          disabled={fetching || !urlLooksValid || rows.length >= MAX_QUEUE}
        >
          Add to queue
        </button>
      </div>
      {urlError && <p className="text-sm text-[var(--danger)]">{urlError}</p>}

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h3 className="text-sm font-semibold">Transcript queue</h3>
          <span className="text-sm text-[var(--fg-muted)]">
            {pendingCount} pending · {rows.filter((r) => r.status === "done").length}{" "}
            done
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {rows.length > 0 && (
            <button
              type="button"
              className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-sm text-[var(--danger)] hover:border-[var(--danger)]/50 disabled:opacity-45"
              onClick={clearQueue}
              disabled={fetching}
            >
              Clear queue
            </button>
          )}
          <span className="text-sm text-[var(--fg-muted)]">
            {rows.length} / {MAX_QUEUE}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={`inline-flex min-w-[9rem] items-center justify-center gap-2 rounded-sm bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on)] transition hover:bg-[var(--accent-hover)] ${
            fetching ? "opacity-100" : "disabled:opacity-45"
          }`}
          onClick={fetchAll}
          disabled={fetching || pendingCount === 0}
          aria-busy={fetching}
        >
          {fetching ? (
            <>
              <span className="btn-spinner" aria-hidden />
              <span>Fetching…</span>
            </>
          ) : (
            "Fetch transcripts"
          )}
        </button>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-[var(--accent)]"
            checked={includeTimestamps}
            onChange={(e) => setIncludeTimestamps(e.target.checked)}
          />
          Include timestamps
        </label>
      </div>

      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-[var(--fg-muted)]">
          No transcripts yet — add a YouTube URL to the queue.
        </p>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto pb-2">
          {rows.map((row) => {
            const preview =
              row.result &&
              formatTranscriptText(row.result.cues, includeTimestamps);
            return (
              <li
                key={row.id}
                className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)]/80 p-3"
              >
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {row.result?.title ?? row.url}
                    </p>
                    <p className="truncate text-xs text-[var(--fg-muted)]">
                      {row.url}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <RowStatus status={row.status} />
                      {row.result && (
                        <span className="rounded-sm bg-[var(--bg-input)] px-1.5 py-0.5 text-[var(--fg-muted)]">
                          {row.result.language}
                          {row.result.is_auto ? " · auto" : ""}
                          {" · "}
                          {row.result.cues.length} cues
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="rounded-sm border border-[var(--border)] bg-[var(--bg-input)] px-3 py-1.5 text-sm font-medium hover:border-[var(--fg-muted)] disabled:opacity-45"
                      onClick={() => copyRow(row)}
                      disabled={row.status !== "done" || !row.result}
                    >
                      {copiedId === row.id ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      className="rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1.5 text-xs text-[var(--danger)] hover:border-[var(--danger)]/50 disabled:opacity-45"
                      disabled={fetching || row.status === "loading"}
                      onClick={() => removeRow(row.id)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
                {row.error && (
                  <p className="mt-2 text-sm text-[var(--danger)]">{row.error}</p>
                )}
                {preview && (
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-sm border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 font-mono text-xs leading-relaxed text-[var(--fg-muted)]">
                    {preview}
                  </pre>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RowStatus({ status }: { status: TranscriptRow["status"] }) {
  const colors: Record<TranscriptRow["status"], string> = {
    pending: "text-[var(--fg-muted)]",
    loading: "text-[var(--accent)]",
    done: "text-[var(--success)]",
    failed: "text-[var(--danger)]",
  };
  return <span className={colors[status]}>{status}</span>;
}
