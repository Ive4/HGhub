import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import workerPath from "hls.js/dist/hls.worker.js?url";
import type { PreparedMedia } from "../plugins/client";
import { hlsPlaybackPath } from "../plugins/mediaCapabilities";

type Props = {
  media: Pick<PreparedMedia, "url" | "format">;
  ready: boolean;
  time: number;
  duration: number;
  label: string;
};

export default function SeekPreview({ media: { url, format }, ready, time, duration, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frameTime, setFrameTime] = useState<number | null>(null);
  const target = Math.min(time, Math.max(0, duration - .15));

  useEffect(() => {
    if (!ready || frameTime === time) return;
    let stop: (() => void) | undefined;
    const hoverTimer = window.setTimeout(() => {
      if (document.hidden) return;
      const surface = canvas.current!;
      const context = surface.getContext("2d");
      if (!context) return;

      const video = document.createElement("video");
      const path = format === "hls" ? hlsPlaybackPath(video) : "native";
      if (path === "unsupported") return;
      video.crossOrigin = "anonymous";
      video.preload = "metadata";
      video.muted = true;
      video.playsInline = true;

      const hls = path === "mse" ? new Hls({
        workerPath, startPosition: target, startLevel: 0, maxMaxBufferLength: 3,
        interstitialsController: undefined, contentSteeringController: undefined, enableInterstitialPlayback: false,
      }) : null;
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      const release = () => {
        stop = undefined;
        window.clearTimeout(timeout);
        listeners.abort();
        hls?.destroy();
        video.removeAttribute("src");
        video.load();
      };
      const timeout = window.setTimeout(release, 4000);
      stop = release;

      const withinTarget = () => Math.abs(video.currentTime - target) < .05;
      const capture = () => {
        if (video.seeking || video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth || !withinTarget()) return;
        const scale = Math.min(surface.width / video.videoWidth, surface.height / video.videoHeight);
        const width = video.videoWidth * scale, height = video.videoHeight * scale;
        context.clearRect(0, 0, surface.width, surface.height);
        context.drawImage(video, (surface.width - width) / 2, (surface.height - height) / 2, width, height);
        setFrameTime(time);
        release();
      };
      video.addEventListener("loadedmetadata", () => {
        if (!withinTarget()) video.currentTime = target;
      }, options);
      video.addEventListener("loadeddata", capture, options);
      video.addEventListener("seeked", capture, options);
      video.addEventListener("error", release, options);
      document.addEventListener("visibilitychange", () => { if (document.hidden) release(); }, options);

      if (hls) {
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) release(); });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else {
        video.src = url;
        video.currentTime = target;
      }
    }, 180);
    return () => {
      window.clearTimeout(hoverTimer);
      stop?.();
    };
  }, [url, format, ready, time, target, frameTime]);

  return (
    <div className="desktop-seek-preview" aria-hidden="true"
      style={{ left: `clamp(min(88px, 50%), ${time / duration * 100}%, max(50%, calc(100% - 88px)))` }}>
      <canvas ref={canvas} width={320} height={180} hidden={frameTime !== time} />
      <span>{label}</span>
    </div>
  );
}
