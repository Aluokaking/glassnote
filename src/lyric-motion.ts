import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { LyricLine, LyricWord } from "./types";
import { onVisibilityChange, windowHidden } from "./window-visibility";

type LyricContainer = RefObject<HTMLDivElement | null>;

interface TimelineOptions {
  container: LyricContainer;
  lines: LyricLine[];
  clock: () => number;
  playing: boolean;
  position: number;
  reduceMotion?: boolean;
  horizontal?: boolean;
}

interface TimedWord {
  element: HTMLElement;
  start: number;
  duration: number;
  progress: number;
}

function reduced() {
  return document.documentElement.dataset.motion === "reduce";
}

const cueLead = 0.08;
const wordSegments = new Intl.Segmenter(undefined, { granularity: "word" });
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const syllabic = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function lineDuration(line: LyricLine, nextTime?: number) {
  const last = line.words?.at(-1);
  if (last) {
    if (line.end && line.end > line.time) return line.end - line.time;
    if (last.start + last.duration > line.time) return last.start + last.duration - line.time;
  }
  // Plain LRC end times can be the next verse, well past a long interlude.
  const end = line.end && line.end > line.time ? line.end : nextTime;
  return end && end > line.time ? Math.min(8, end - line.time) : 4;
}

/** A display-only estimate for the current plain LRC line. Never replace the
 * provider's words or use estimated boundaries as seek targets. */
export function estimateLyricProgress(line: LyricLine, nextTime?: number): LyricWord[] {
  const units: { text: string; weight: number }[] = [];
  const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(line.text);
  for (const { segment, isWordLike } of wordSegments.segment(line.text)) {
    if (syllabic.test(segment)) {
      for (const { segment: text } of graphemes.segment(segment)) {
        // A kanji often spans several morae, small kana modify the preceding one.
        const weight = japanese && /\p{Script=Han}/u.test(text) ? 1.6
          : /[ぁぃぅぇぉゃゅょァィゥェォャュョ]/u.test(text) ? 0.35 : 1;
        units.push({ text, weight });
      }
    } else if (isWordLike) {
      units.push({ text: segment, weight: Math.min(3.5, 0.8 + segment.length * 0.22) });
    } else {
      // Retain every space and punctuation mark, without singing a full beat for it.
      units.push({ text: segment, weight: /[,，、。…!?！？]/u.test(segment) ? 0.42 : 0.1 });
    }
  }
  const weight = units.reduce((total, unit) => total + unit.weight, 0);
  const duration = lineDuration(line, nextTime);
  const available = Math.max(duration * 0.5, duration - cueLead - Math.min(0.24, duration * 0.05));
  const beat = Math.min(available, 0.8 + 0.48 * weight) / Math.max(0.1, weight);
  let time = line.time;
  return units.map(unit => {
    const start = time;
    const duration = unit.weight * beat;
    time += duration;
    return { text: unit.text, start, duration };
  });
}

// Keep the desktop window, mini player and scrolling stage on the same cue.
export function lyricIndexAt(lines: readonly LyricLine[], time: number) {
  let lower = 0, upper = lines.length;
  while (lower < upper) {
    const middle = (lower + upper) >>> 1;
    if (lines[middle].time <= time + cueLead) lower = middle + 1;
    else upper = middle;
  }
  return lower - 1;
}

/** Keep the playback clock off React's render path between line changes. */
export function useLyricTimeline({
  container,
  lines,
  clock,
  playing,
  position,
  reduceMotion,
  horizontal,
}: TimelineOptions) {
  const [active, setActive] = useState(-1);
  const cached = useRef<{
    row: HTMLElement | null;
    words: TimedWord[];
  }>({ row: null, words: [] });

  const synchronize = useCallback(() => {
    const sample = clock();
    const time = Number.isFinite(sample) ? sample : position;
    const threshold = time + cueLead;
    const next = lyricIndexAt(lines, time);
    const lower = next + 1;
    if (next !== active) {
      // The LRC spans exist only on the active line. Read them in the next
      // layout effect after React commits that row, still before paint.
      setActive(next);
      return Infinity;
    }

    if (horizontal && container.current && !reduceMotion) {
      const line = lines[next];
      const fraction = line ? (time - line.time) / lineDuration(line, lines[lower]?.time) : 0;
      const glide = Math.max(0, Math.min(1, (fraction - .1) / .8));
      container.current.style.setProperty("--glide", glide.toFixed(4));
    }
    const row = cached.current.row?.isConnected
      ? cached.current.row
      : next >= 0
        ? (container.current?.querySelector<HTMLElement>(`[data-line="${next}"]`) ?? null)
        : null;

    if (cached.current.row !== row) {
      cached.current = {
        row,
        words: row
          ? Array.from(
              row.querySelectorAll<HTMLElement>(
                ".lyric-unit[data-word-start][data-word-duration]",
              ),
            ).map((element) => ({
              element,
              progress: -1,
              start: Number(element.dataset.wordStart),
              duration: Math.max(Number(element.dataset.wordDuration) || 0, 0.001),
            }))
          : [],
      };
    }

    let delay = lower < lines.length ? lines[lower].time - threshold : Infinity;
    for (const word of cached.current.words) {
      const progress = Number.isFinite(word.start)
        ? Math.max(0, Math.min(1, (time - word.start) / word.duration))
        : 0;
      if (progress < 1 && Number.isFinite(word.start)) {
        delay = Math.min(delay, Math.max(0, word.start - time));
      }
      if (progress === word.progress) continue;
      word.progress = progress;
      const singing = progress > 0 && progress < 1;
      const sung = progress >= 1;
      word.element.style.setProperty("--word-progress", `${(progress * 100).toFixed(3)}%`);
      word.element.classList.toggle("singing", singing);
      word.element.classList.toggle("sung", sung);
      word.element.classList.toggle("upcoming", !singing && !sung);
    }

    return delay;
  }, [active, container, lines, clock, position, horizontal, reduceMotion]);

  useLayoutEffect(() => {
    for (const { element } of cached.current.words) {
      if (!element.isConnected) continue;
      element.classList.remove("singing", "sung", "upcoming");
      element.style.removeProperty("--word-progress");
    }
    cached.current = { row: null, words: [] };
  }, [active, lines]);

  useLayoutEffect(() => {
    let frame = 0;
    let timer = 0;
    const element = container.current;
    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    const tick = () => {
      const live = playing && !windowHidden() && !reduceMotion && !reduced();
      if (element && element.dataset.lyricLive !== String(live)) {
        element.dataset.lyricLive = String(live);
      }
      if (windowHidden()) return;
      const delay = synchronize();
      if (!live || !Number.isFinite(delay)) return;
      if (delay <= 0) frame = requestAnimationFrame(tick);
      else timer = window.setTimeout(tick, Math.min(10000, Math.ceil(delay * 1000)));
    };
    const resume = () => { stop(); tick(); };
    tick();
    const unsubscribe = onVisibilityChange(resume);
    const observer = new MutationObserver(resume);
    observer.observe(document.documentElement, { attributeFilter: ["data-motion"] });
    return () => {
      stop();
      observer.disconnect();
      unsubscribe();
    };
  }, [active, playing, reduceMotion, container, synchronize]);

  return active;
}

interface FollowOptions {
  container: LyricContainer;
  active: number;
  lines: LyricLine[];
  following: boolean;
  focusOffset: number;
  reduceMotion: boolean;
  /** Include settings that change heights of preceding lyric rows. */
  layoutKey?: string;
}

// Scroll the list as one surface. Native smooth scrolling can be interrupted
// by a wheel or touch gesture and keeps the glass anchored to the same text.
export function useLyricFollow({
  container, active, lines, following, focusOffset, reduceMotion, layoutKey,
}: FollowOptions): void {
  const previous = useRef<{ lines: LyricLine[]; index: number; layout?: string } | null>(null);
  useLayoutEffect(() => {
    const element = container.current;
    const row = element?.querySelector<HTMLElement>(`[data-line="${active}"]`);
    if (!element || !following || !row) {
      previous.current = null;
      if (element && following && active < 0) element.scrollTop = 0;
      return;
    }
    const last = previous.current;
    const step = last?.lines === lines && last.layout === layoutKey && last.index + 1 === active;
    previous.current = { lines, index: active, layout: layoutKey };

    // A clicked cue can be above or below the current one, even on pause.
    const selected = row === document.activeElement && !!element.querySelector(".lyric-bubble");
    const live = () => !reduceMotion && !windowHidden() && !reduced()
      && (selected || element.dataset.lyricLive !== "false");
    const target = () => Math.max(0, row.offsetTop + row.offsetHeight / 2 - focusOffset);
    let top = target();
    const nearby = Math.abs(top - element.scrollTop) < element.clientHeight;
    element.scrollTo({ top, behavior: (step || (selected && nearby)) && live() ? "smooth" : "instant" });

    // The first resize notification should not interrupt a cue in flight.
    const align = () => {
      const next = target();
      if (next !== top || !live()) {
        top = next;
        element.scrollTo({ top, behavior: "instant" });
      }
    };
    const observer = new ResizeObserver(align);
    observer.observe(element);
    observer.observe(row);
    const gate = new MutationObserver(align);
    gate.observe(element, { attributeFilter: ["data-lyric-live"] });
    gate.observe(document.documentElement, { attributeFilter: ["data-motion"] });
    const unsubscribe = onVisibilityChange(align);
    return () => {
      observer.disconnect();
      gate.disconnect();
      unsubscribe();
    };
  }, [container, active, lines, following, focusOffset, layoutKey, reduceMotion]);
}
