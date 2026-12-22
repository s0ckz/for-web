import { StatsCounters } from "./screenShareTelemetry.ts";

const PLAYBACK_SAMPLE_MS = 4000;

export type ScreenSharePlaybackFailure =
  | "no-first-frame"
  | "decode"
  | "presentation";

export function monitorScreenSharePlayback(
  video: HTMLVideoElement,
  readStats: () => Promise<RTCStatsReport | undefined>,
  isActive: () => boolean,
  recover: (failure: ScreenSharePlaybackFailure) => void,
  onProgress: () => void,
) {
  let stopped = false;
  const counters = new StatsCounters();
  let lastPresented: number | undefined;
  let stalledSamples = 0;
  let hasPresented = false;

  const reset = () => {
    counters.reset();
    lastPresented = undefined;
    stalledSamples = 0;
  };

  async function sample() {
    if (!isActive()) {
      reset();
      return;
    }
    const report = await readStats();
    if (stopped || !isActive() || !report) {
      reset();
      return;
    }

    const frames = Array.from(report.values()).filter(
      (entry) =>
        entry.type === "inbound-rtp" &&
        (entry.kind ?? entry.mediaType) === "video",
    );
    const { delta } = counters.read(frames, video);
    const quality = video.getVideoPlaybackQuality();
    const presented = quality.totalVideoFrames - quality.droppedVideoFrames;
    hasPresented ||= presented > 0;

    let failure: ScreenSharePlaybackFailure | undefined;
    if (lastPresented !== undefined) {
      if (presented > lastPresented) onProgress();
      else if (frames.some((frame) => (delta(frame, "framesDecoded") ?? 0) > 0))
        failure = "presentation";
      else if (
        frames.some(
          (frame) =>
            (delta(frame, "framesReceived") ?? 0) > 0 &&
            delta(frame, "framesDecoded") === 0,
        )
      )
        failure = "decode";
      else if (!hasPresented) failure = "no-first-frame";
    }
    lastPresented = presented;
    // A static share can go quiet. After startup, require evidence that
    // frames still advance one stage before treating the next stage as stuck.
    stalledSamples = failure ? stalledSamples + 1 : 0;
    if (failure && stalledSamples === 2) recover(failure);
  }

  async function check() {
    try {
      await sample();
    } catch {
      reset();
    } finally {
      if (!stopped) timer = setTimeout(check, PLAYBACK_SAMPLE_MS);
    }
  }
  let timer = setTimeout(check, PLAYBACK_SAMPLE_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
