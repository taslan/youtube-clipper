import { useCallback, useEffect, useRef, useState } from "react";
import { secondsToTs } from "./types";

const MIN_GAP = 1;
const HANDLE = 14;

type DragTarget = "start" | "end" | null;

export function TimelineRange({
  duration,
  startSeconds,
  endSeconds,
  onChange,
  disabled = false,
}: {
  duration: number;
  startSeconds: number;
  endSeconds: number;
  onChange: (next: { start: number; end: number }) => void;
  disabled?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<DragTarget>(null);

  const clampRange = useCallback(
    (start: number, end: number) => {
      const max = Math.max(duration, MIN_GAP);
      let s = Math.max(0, Math.min(start, max - MIN_GAP));
      let e = Math.max(s + MIN_GAP, Math.min(end, max));
      if (e - s < MIN_GAP) {
        if (s + MIN_GAP <= max) e = s + MIN_GAP;
        else s = Math.max(0, e - MIN_GAP);
      }
      return { start: Math.round(s), end: Math.round(e) };
    },
    [duration],
  );

  const secondsFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || duration <= 0) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    },
    [duration],
  );

  useEffect(() => {
    if (!dragging) return;

    const onMove = (e: PointerEvent) => {
      const t = secondsFromClientX(e.clientX);
      if (dragging === "start") {
        onChange(clampRange(t, endSeconds));
      } else {
        onChange(clampRange(startSeconds, t));
      }
    };
    const onUp = () => setDragging(null);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragging, startSeconds, endSeconds, onChange, clampRange, secondsFromClientX]);

  const onTrackPointerDown = (e: React.PointerEvent) => {
    if (disabled || duration <= 0) return;
    e.preventDefault();
    const t = secondsFromClientX(e.clientX);
    const distStart = Math.abs(t - startSeconds);
    const distEnd = Math.abs(t - endSeconds);
    if (distStart <= distEnd) {
      setDragging("start");
      onChange(clampRange(t, endSeconds));
    } else {
      setDragging("end");
      onChange(clampRange(startSeconds, t));
    }
  };

  const startPct = duration > 0 ? (startSeconds / duration) * 100 : 0;
  const endPct = duration > 0 ? (endSeconds / duration) * 100 : 0;
  const mid = duration > 0 ? Math.floor(duration / 2) : 0;

  return (
    <div className={`grid gap-2 ${disabled ? "opacity-45" : ""}`}>
      <div
        ref={trackRef}
        className="relative h-8 cursor-pointer touch-none select-none"
        onPointerDown={onTrackPointerDown}
        role="group"
        aria-label="Clip time range"
        aria-disabled={disabled}
      >
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--bg-input)]" />
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--accent)]"
          style={{ left: `${startPct}%`, width: `${Math.max(endPct - startPct, 0)}%` }}
        />
        <Handle
          pct={startPct}
          label="Start"
          active={dragging === "start"}
          disabled={disabled}
          onPointerDown={(e) => {
            if (disabled) return;
            e.preventDefault();
            e.stopPropagation();
            setDragging("start");
          }}
        />
        <Handle
          pct={endPct}
          label="End"
          active={dragging === "end"}
          disabled={disabled}
          onPointerDown={(e) => {
            if (disabled) return;
            e.preventDefault();
            e.stopPropagation();
            setDragging("end");
          }}
        />
      </div>
      <div className="flex justify-between text-[11px] tabular-nums text-[var(--fg-muted)]">
        <span>{secondsToTs(0)}</span>
        <span>{duration > 0 ? secondsToTs(mid) : "—"}</span>
        <span>{duration > 0 ? secondsToTs(duration) : "—"}</span>
      </div>
    </div>
  );
}

function Handle({
  pct,
  label,
  active,
  disabled,
  onPointerDown,
}: {
  pct: number;
  label: string;
  active: boolean;
  disabled: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      className={`absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg)] bg-[var(--accent)] shadow transition-transform ${
        active ? "scale-110" : "hover:scale-105"
      }`}
      style={{ left: `${pct}%`, width: HANDLE, height: HANDLE }}
      onPointerDown={onPointerDown}
    />
  );
}
