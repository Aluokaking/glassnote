import type { RepeatMode, StreamResult, Track } from "./types";
import { onVisibilityChange, windowHidden } from "./window-visibility.ts";

// A failed startup file check strips both path and URL. Such a selection
// still belongs to the local library and must never become a NetEase lookup.
export function isLocalTrack(track: Track) {
  return !!track.localPath || !!track.url?.startsWith("glassnote-local://audio/") ||
    (typeof track.id === "string" && track.id.startsWith("local-"));
}

type Stream = StreamResult & { cached?: boolean };
export class UnavailableTrack extends Error {}
interface PlaybackEvents {
  resolve(track: Track, fresh: boolean): Promise<Stream>;
  position(): number;
  starting(resumePosition?: number): void;
  loaded(stream: Stream): void;
  started(track: Track): void;
  failed(error: unknown): void;
}

// The same <audio> survives every queue edit. Only its current attempt may
// touch it after an await, including CORS fallback and signed URL recovery.
export function createPlayback(audio: HTMLAudioElement, events: PlaybackEvents) {
  let generation = 0;
  let pending = false;
  let requested = false;
  let retry: Track | undefined;
  let rejectPlay: ((error?: unknown) => void) | undefined;
  const mediaError = () => new Error("这首歌曲暂时无法播放，请检查网络或切换音质后重试。");
  const sourceFailed = (error: unknown) => !!audio.error || (error instanceof DOMException &&
    (error.name === "NotSupportedError" || error.name === "NetworkError"));

  function pause() {
    generation++;
    pending = requested = false;
    rejectPlay?.();
    rejectPlay = undefined;
    audio.pause();
  }

  function clear() {
    pause();
    retry = undefined;
    audio.onloadedmetadata = null;
    audio.removeAttribute("src");
    audio.removeAttribute("crossorigin");
    audio.load();
  }

  function fail(error: unknown) {
    pause();
    retry = undefined;
    events.failed(error);
  }

  // Some media errors arrive before play() rejects, others after it resolves.
  // Route both through the same attempt and consume its retry exactly once.
  function onError() {
    if (!audio.error || !audio.src || !requested) return;
    if (rejectPlay) rejectPlay(mediaError());
    else if (retry) void attempt(retry, "fresh");
    else fail(mediaError());
  }
  audio.addEventListener("error", onError);

  function playAudio() {
    return new Promise<void>((resolve, reject) => {
      rejectPlay = reject;
      audio.play().then(resolve, reject);
    });
  }

  function attach(url: string) {
    const applyPosition = () => {
      if (audio.onloadedmetadata !== applyPosition || !audio.readyState || audio.error) return;
      audio.onloadedmetadata = null;
      const position = events.position();
      if (position > 0 && Number.isFinite(audio.duration))
        audio.currentTime = Math.min(position, Math.max(0, audio.duration - 1));
    };
    audio.onloadedmetadata = applyPosition;
    audio.src = url;
  }

  async function attempt(track: Track, mode: "load" | "resume" | "fresh"): Promise<void> {
    const fresh = mode === "fresh";
    // A media error can arrive between two timeupdate events. Save the
    // precise position before load() resets it, including a paused retry.
    const resumePosition = fresh && audio.currentTime > 0 && Number.isFinite(audio.currentTime)
      ? audio.currentTime : undefined;
    if (mode !== "resume") clear();
    const token = generation;
    pending = requested = true;
    try {
      let fallback: string | undefined;
      if (mode !== "resume") {
        events.starting(resumePosition);
        if (!track.url && isLocalTrack(track)) throw new UnavailableTrack("找不到本地音频文件，请检查文件位置或重新导入。");
        const stream: Stream = track.url ? { url: track.url } : await events.resolve(track, fresh);
        if (generation !== token) return;
        if (stream.unavailable) throw new UnavailableTrack(stream.message || "当前账号暂无这首歌曲的播放权限。");
        if (!stream.url) throw new Error(stream.message || "暂时无法获取播放地址，请重试。");
        if (stream.cached && !fresh) retry = track;
        events.loaded(stream);
        if (stream.allowAudioCapture || stream.url.startsWith("glassnote-local://audio/")) {
          audio.crossOrigin = "anonymous";
          fallback = stream.url;
        }
        attach(stream.url);
      }
      try {
        await playAudio();
        // An error event may have raced an already-settled play promise.
        if (audio.error) throw mediaError();
      } catch (error) {
        if (generation !== token || !fallback || retry || !sourceFailed(error)) throw error;
        // A redirect can leave the CORS-enabled CDN. The replacement URL
        // gets the same native playback fallback as a regular network load.
        audio.removeAttribute("crossorigin");
        attach(fallback);
        await playAudio();
        if (audio.error) throw mediaError();
      }
      if (generation === token) events.started(track);
    } catch (error) {
      if (generation !== token) return;
      if (retry && sourceFailed(error)) return attempt(retry, "fresh");
      fail(error);
    } finally {
      if (generation === token) {
        rejectPlay = undefined;
        pending = false;
      }
    }
  }

  async function resume(track: Track) {
    if (!audio.paused || pending) return;
    if (audio.src && !audio.error) return attempt(track, "resume");
    return attempt(track, retry ? "fresh" : "load");
  }

  return {
    start: (track: Track) => attempt(track, "load"),
    pause, resume, clear,
    get pending() { return pending; },
    get requested() { return requested; },
    dispose() {
      audio.removeEventListener("error", onError);
      clear();
    },
  };
}

// Store queue slots, not IDs. Distinct copies of a song can be visited,
// removed or moved independently. The next slot is the end of this stack.
function shuffledSlots(length: number, current: number) {
  const slots = Array.from({ length }, (_, i) => i);
  if (current >= 0) slots.splice(current, 1);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return slots;
}

export class QueueOrder {
  private history: number[] = [];
  private remaining?: number[];
  private nextCycle?: number;

  reset() {
    this.history = [];
    this.remaining = undefined;
    this.nextCycle = undefined;
  }

  peek(length: number, index: number, shuffle: boolean, repeat: RepeatMode) {
    if (!length || repeat === "one") return -1;
    if (!shuffle || length === 1 || index < 0) {
      if (index + 1 < length) return index + 1;
      return repeat === "all" ? 0 : -1;
    }
    this.remaining ??= shuffledSlots(length, index);
    // Deleting the intervening slot can make the same slot adjacent across
    // two cycles. Skip that duplicate in either direction.
    while (this.remaining.at(-1) === index) this.remaining.pop();
    if (this.remaining.length) return this.remaining.at(-1)!;
    if (repeat === "off") return -1;
    // Looking ahead must not start a new cycle until the step is taken.
    if (this.nextCycle === index) this.nextCycle = undefined;
    return this.nextCycle ??= (index + 1 + Math.floor(Math.random() * (length - 1))) % length;
  }

  advance(length: number, index: number, shuffle: boolean, repeat: RepeatMode) {
    // Repeat-one loops the existing audio on ended. An explicit skip still works.
    const next = this.peek(length, index, shuffle, repeat === "one" ? "all" : repeat);
    if (next >= 0 && shuffle && length > 1 && index >= 0) {
      this.history.push(index);
      if (this.history.length > 500) this.history.shift();
      if (this.remaining?.length) this.remaining.pop();
      else this.remaining = shuffledSlots(length, next);
      this.nextCycle = undefined;
    }
    return next;
  }

  previous(index: number) {
    while (this.history.at(-1) === index) this.history.pop();
    const last = this.history.pop();
    if (last !== undefined) this.remaining!.push(index);
    return last;
  }

  insert(length: number, current: number, count: number, playNext: boolean) {
    if (!count || current < 0) return;
    this.remaining ??= shuffledSlots(length, current);
    const first = playNext ? current + 1 : length;
    const shift = (slot: number) => slot < first ? slot : slot + count;
    this.history = this.history.map(shift);
    this.remaining = this.remaining.map(shift);
    const additions = Array.from({ length: count }, (_, i) => first + count - 1 - i);
    if (playNext) this.remaining.push(...additions);
    else this.remaining.unshift(...additions);
    this.nextCycle = undefined;
  }

  remove(index: number) {
    const remap = (slots: number[]) => slots.filter(i => i !== index).map(i => i > index ? i - 1 : i);
    this.history = remap(this.history);
    if (this.remaining) this.remaining = remap(this.remaining);
    if (this.nextCycle === index) this.nextCycle = undefined;
    else if (this.nextCycle !== undefined && this.nextCycle > index) this.nextCycle--;
  }
}

type Api = (action: string, args?: Record<string, unknown>) => Promise<unknown>;

export function warmTrack(track: Track, quality: string, api: Api, signal: AbortSignal, cancel?: () => void) {
  const { id, artwork } = track;
  if (signal.aborted || track.url || track.localPath || !Number.isSafeInteger(Number(id)) || Number(id) < 1) return;
  const expiry = api("stream", { id, quality, prefetch: true }).then(
    value => typeof value === "number" ? value : undefined, () => undefined,
  );
  const lyrics = api("lyrics", { id, prefetch: true }).catch(() => {});
  if (cancel) {
    signal.addEventListener("abort", cancel, { once: true });
    void Promise.all([expiry, lyrics]).then(() => signal.removeEventListener("abort", cancel));
  }
  if (!artwork?.startsWith("https://")) return expiry;
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.decoding = "async";
  image.fetchPriority = "low";
  const stop = () => image.removeAttribute("src");
  const done = () => signal.removeEventListener("abort", stop);
  signal.addEventListener("abort", stop, { once: true });
  image.src = artwork;
  void image.decode().then(done, done);
  return expiry;
}

// Only audio events advance this clock. A seek cannot jump over the settling
// period, and a long track can refresh its signed URL without a polling timer.
export function afterStablePlayback(audio: HTMLAudioElement, warm: (signal: AbortSignal) => Promise<number | undefined> | void) {
  const events = new AbortController();
  const { signal } = events;
  let work: AbortController | undefined;
  let due: number | undefined;
  const reset = () => {
    due = undefined;
    work?.abort();
    work = undefined;
  };
  const check = () => {
    if (audio.paused || audio.ended || audio.seeking || audio.error || audio.readyState < 3 ||
        windowHidden() || !navigator.onLine) return reset();
    const now = performance.now();
    due ??= now + 1250;
    if (now < due) return;
    work?.abort();
    const current = work = new AbortController();
    const maxAge = 8 * 60 * 1000;
    due = now + maxAge;
    void warm(current.signal)?.then(expiresAt => {
      if (work !== current || expiresAt === undefined || !Number.isFinite(expiresAt)) return;
      // Hits retain the original signature's age even after a pause or seek.
      due = performance.now() + Math.min(maxAge, Math.max(1250, expiresAt - Date.now()));
    });
  };
  for (const event of ["pause", "waiting", "seeking", "emptied", "error", "ended"])
    audio.addEventListener(event, reset, { signal });
  audio.addEventListener("playing", check, { signal });
  audio.addEventListener("timeupdate", check, { signal });
  onVisibilityChange(reset, signal);
  window.addEventListener("offline", reset, { signal });
  check();
  return () => {
    events.abort();
    reset();
  };
}
