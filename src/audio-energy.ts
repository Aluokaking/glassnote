import { useLayoutEffect, useRef, type RefObject } from "react";
import { onVisibilityChange, windowHidden } from "./window-visibility";

type CapturableAudio = HTMLAudioElement & { captureStream?: () => MediaStream };
type EnergyMeter = ReturnType<typeof createMeter>;

const clamp = (n: number) => Math.max(0, Math.min(1, n));

function follow(value: number, target: number, dt: number, attack: number, release: number) {
  return value + (target - value) * (1 - Math.exp(-dt / (target > value ? attack : release)));
}

// Keep narrow peaks (a kick or a sung note) audible to the meter while
// allowing wider harmonics to lift the level. Compile bin bounds only once.
function band(spectrum: Float32Array, binHz: number, low: number, high: number, floor: number) {
  const first = Math.ceil(low / binHz);
  const end = Math.min(spectrum.length, Math.floor(high / binHz) + 1);
  return () => {
    let peak = 0, sum = 0;
    for (let i = first; i < end; i++) {
      const level = clamp((spectrum[i] - floor) / 50);
      peak = Math.max(peak, level);
      sum += level;
    }
    return 0.75 * peak + 0.25 * sum / Math.max(1, end - first);
  };
}

// Only observe a copy of decoded samples. The media element always owns its
// original output, even when capture is denied, interrupted or disposed.
function createMeter(audio: CapturableAudio) {
  if (audio.crossOrigin !== "anonymous" || !audio.captureStream || audio.readyState < 2) return;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  function dispose() {
    stream?.getTracks().forEach(track => track.stop());
    if (context) void context.close().catch(() => {});
  }
  try {
    stream = audio.captureStream();
    if (!stream.getAudioTracks().length) {
      dispose();
      return;
    }
    const ctx = context = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.25;
    ctx.createMediaStreamSource(stream).connect(analyser);
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});

    const binHz = ctx.sampleRate / analyser.fftSize;
    const spectrum = new Float32Array(Math.min(analyser.frequencyBinCount, Math.floor(2400 / binHz) + 1));
    const samples = new Float32Array(analyser.fftSize);
    const low = band(spectrum, binHz, 35, 140, -60);
    const mid = band(spectrum, binHz, 220, 2400, -68);
    let last = -1;
    let bass = 0, vocal = 0, sustain = 0;
    function sample() {
      if (ctx.state !== "running") return;
      const time = audio.currentTime;
      analyser.getFloatFrequencyData(spectrum);
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (let i = 0; i < samples.length; i++) power += samples[i] * samples[i];
      const rms = Math.sqrt(power / samples.length);
      const level = clamp((20 * Math.log10(rms) + 46) / 36);
      const dt = time - last;
      if (last < 0 || dt < 0 || dt > 0.5) {
        bass = low();
        vocal = mid();
        sustain = level;
      } else {
        bass = follow(bass, low(), dt, 0.012, 0.135);
        vocal = follow(vocal, mid(), dt, 0.065, 0.26);
        sustain = follow(sustain, level, dt, 0.055, 0.42);
      }
      last = time;
      return { bass, warmth: Math.max(vocal, sustain) };
    }
    return { sample, dispose };
  } catch {
    dispose();
    return;
  }
}

/** The ambient canvas samples the audio only on frames it actually paints. */
export function useAudioEnergy(audio: RefObject<HTMLAudioElement | null>, enabled: boolean) {
  const meter = useRef<EnergyMeter>(undefined);
  useLayoutEffect(() => {
    const media = audio.current;
    if (!enabled || !media) return;
    const stop = () => {
      meter.current?.dispose();
      meter.current = undefined;
    };
    const sync = () => {
      if (windowHidden() || document.documentElement.dataset.motion === "reduce" || media.paused) stop();
      else if (!meter.current) meter.current = createMeter(media);
    };
    sync();
    media.addEventListener("playing", sync);
    media.addEventListener("pause", stop);
    media.addEventListener("emptied", stop);
    const unsubscribe = onVisibilityChange(sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributeFilter: ["data-motion"] });
    return () => {
      stop();
      observer.disconnect();
      media.removeEventListener("playing", sync);
      media.removeEventListener("pause", stop);
      media.removeEventListener("emptied", stop);
      unsubscribe();
    };
  }, [audio, enabled]);
  return meter;
}
