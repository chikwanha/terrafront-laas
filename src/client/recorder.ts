/**
 * F9 录屏：把游戏 canvas 直接录成 MP4，停止时自动下载。
 *
 * 不抓桌面，不带 HUD/浏览器边框——录的是 WebGPU 画布本身 + 游戏混音抽头
 * （枪声/命中/远处弹道），不含系统声音。Chrome 157 的 MediaRecorder 原生
 * 支持 avc1 + mp4a.40.2 同装 MP4，老浏览器退回 WebM/opus。
 */

import { audio } from './audio.js';

const MP4_TYPES = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'];
const VIDEO_ONLY_MP4 = ['video/mp4;codecs=avc1'];
const FALLBACK_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
const VIDEO_KBPS = 20_000_000;
const AUDIO_KBPS = 256_000;
/** Output is always 720p regardless of the browser window / device pixel ratio. */
const REC_W = 1280;
const REC_H = 720;
const REC_FPS = 30;
const FRAME_MS = 1000 / REC_FPS;

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export interface GameRecorder {
  readonly active: boolean;
  readonly mimeType: string;
  readonly hasAudio: boolean;
  toggle(): void;
  stop(): void;
}

/**
 * 挂 F9 全局监听并返回控制句柄。指示器是独立 DOM，不依赖 HUD 是否显示。
 */
export function initGameRecorder(
  canvas: HTMLCanvasElement,
  toast: (text: string) => void,
): GameRecorder {
  const indicator = document.createElement('div');
  indicator.id = 'rec-indicator';
  indicator.classList.add('hidden');
  const dot = document.createElement('span');
  dot.className = 'dot';
  const label = document.createElement('span');
  label.textContent = '00:00';
  indicator.append(dot, label);
  document.body.append(indicator);

  let rec: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  /** Only used when the live canvas isn't already 1280x720: a 720p blit
   * target, so window size / DPR can never change the recorded resolution. */
  let blitCanvas: HTMLCanvasElement | null = null;
  let blitCtx: CanvasRenderingContext2D | null = null;
  /** captureStream(0) track: frames are pushed manually via requestFrame(). */
  let frameTrack: CanvasCaptureMediaStreamTrack | null = null;
  let blitRaf = 0;
  let lastPush = 0;
  let audioTap: ReturnType<typeof audio.captureStream> = null;
  let chunks: Blob[] = [];
  let mimeType = '';
  let hasAudio = false;
  let startedAt = 0;
  let ticker = 0;

  const clearTicker = () => {
    if (ticker) clearInterval(ticker);
    ticker = 0;
  };
  const paintTime = () => {
    const s = Math.floor((performance.now() - startedAt) / 1000);
    label.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  const release = () => {
    if (blitRaf) cancelAnimationFrame(blitRaf);
    blitRaf = 0;
    lastPush = 0;
    frameTrack = null;
    blitCanvas = null;
    blitCtx = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    audioTap?.dispose();
    audioTap = null;
    clearTicker();
    indicator.classList.add('hidden');
  };

  const start = () => {
    if (rec) return;
    if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      toast('当前浏览器不支持录像');
      return;
    }
    audioTap = audio.captureStream();
    hasAudio = !!audioTap?.stream.getAudioTracks().length;
    const types = [...(hasAudio ? MP4_TYPES : VIDEO_ONLY_MP4), ...FALLBACK_TYPES]
      .filter((t) => MediaRecorder.isTypeSupported(t));
    if (!types.length) {
      audioTap?.dispose();
      audioTap = null;
      toast('当前浏览器不支持录像');
      return;
    }
    mimeType = types[0];
    try {
      // Always blit into a private 720p canvas. captureStream(30) samples the
      // canvas on its own schedule and silently leaves a PTS hole whenever the
      // main thread stalls (the game's render loop hiccups, GC, input events).
      // Audio keeps flowing through the hole -> permanent A/V offset. Manual
      // captureStream(0) + requestFrame() pushes exactly one frame per tick. A
      // second canvas also dodges Chrome's bug where drawing the source canvas
      // pushes unrequested frames into a 0-fps stream.
      blitCanvas = document.createElement('canvas');
      blitCanvas.width = REC_W;
      blitCanvas.height = REC_H;
      blitCtx = blitCanvas.getContext('2d', { alpha: false });
      if (!blitCtx) throw new Error('无法创建录制画布');
      stream = blitCanvas.captureStream(0);
      frameTrack = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
      if (!frameTrack) throw new Error('无法创建视频轨');
      if (audioTap) stream.addTrack(audioTap.stream.getAudioTracks()[0]);
      rec = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: VIDEO_KBPS,
        audioBitsPerSecond: AUDIO_KBPS,
      });
      chunks = [];
      const active = rec;
      active.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      active.onerror = () => {
        toast('录像出错，已停止');
        rec = null;
        release();
      };
      active.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType.split(';')[0] });
        chunks = [];
        rec = null;
        release();
        if (!blob.size) return;
        const ext = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
        const name = `${stamp()}_terrafront_clip.${ext}`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        toast(`录像已保存 ${name} (${(blob.size / 1048576).toFixed(1)} MB)`);
      };
      active.start(1000);
      // rAF, not setInterval: the blit must run after the game presented its
      // frame, otherwise drawImage can read an empty WebGPU texture and the
      // whole clip comes out black. Throttled to REC_FPS; a late frame beats a
      // black one.
      const pump = (t: number) => {
        if (!blitCtx || !blitCanvas || !frameTrack) return;
        if (t - lastPush >= FRAME_MS - 2) {
          lastPush = t;
          try {
            blitCtx.drawImage(canvas, 0, 0, REC_W, REC_H);
            frameTrack.requestFrame();
          } catch { /* a dropped frame is better than killing the recording */ }
        }
        blitRaf = requestAnimationFrame(pump);
      };
      lastPush = 0;
      blitRaf = requestAnimationFrame(pump);
      startedAt = performance.now();
      paintTime();
      ticker = window.setInterval(paintTime, 250);
      indicator.classList.remove('hidden');
      toast(`F9 开始录像 · ${hasAudio ? '含游戏声音 · ' : ''}再按 F9 停止`);
    } catch (e) {
      rec = null;
      release();
      toast(`录像启动失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const stop = () => {
    const active = rec;
    if (!active || active.state === 'inactive') return;
    rec = null;
    try {
      active.stop();
    } catch {
      release();
    }
    clearTicker();
    label.textContent = '保存中…';
  };

  addEventListener('keydown', (e) => {
    if (e.code !== 'F9' || e.repeat) return;
    e.preventDefault();
    if (rec) stop();
    else start();
  });

  return {
    get active() { return rec !== null; },
    get mimeType() { return mimeType; },
    get hasAudio() { return hasAudio; },
    toggle: () => { if (rec) stop(); else start(); },
    stop,
  };
}
