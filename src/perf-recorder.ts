/** Gathers the numbers for the ?perf=1 report while the game runs. */

import { BUILD_HASH } from './build-info.js';
import { startDownloadMeter } from './download-meter.js';
import { FrameTimes, formatReport, nameBrowser, readGpuMemory, type GpuMemory, type ReportData } from './perf-report.js';
import type { RendererType } from './renderer/renderer-factory.js';
import { SessionMarker } from './session-marker.js';

/** How often to note progress, in ms, so a crash leaves a recent record. */
const SAVE_INTERVAL = 2000;

type GameState = Pick<
  ReportData,
  'renderer' | 'antialiased' | 'quality' | 'width' | 'height' | 'pixelRatio' | 'reduced' | 'tiles'
>;

interface ReportingRenderer {
  domElement: HTMLCanvasElement;
  info: { memory: Parameters<typeof readGpuMemory>[0] };
  /** WebGPU only. three stops drawing in its own handler, so that one must still run. */
  onDeviceLost?: (info: { message?: string; reason?: string | null }) => void;
}

function openStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // Blocked
  }
}

export class PerfRecorder {
  private readonly frames = new FrameTimes();
  private readonly downloadedBytes = startDownloadMeter();
  private readonly session = new SessionMarker(openStorage());
  private renderer: ReportingRenderer | null = null;
  private deviceLost: ReportData['deviceLost'] = null;
  private peakGpuBytes = 0;
  private lastSave = 0;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      this.frames.pause();
      if (document.hidden) this.session.hide();
      else this.session.show();
    });
    window.addEventListener('pagehide', () => this.session.close());
    window.addEventListener('pageshow', () => {
      if (!document.hidden) this.session.show();
    });
  }

  watchRenderer(renderer: ReportingRenderer, type: RendererType): void {
    this.renderer = renderer;
    const lost = (reason: string): void => {
      this.deviceLost ??= { reason, seconds: this.frames.seconds };
    };
    if (type === 'webgl') {
      renderer.domElement.addEventListener('webglcontextlost', () => lost('WebGL context lost'));
      return;
    }
    const original = renderer.onDeviceLost;
    renderer.onDeviceLost = info => {
      lost(info.message || info.reason || 'no reason given');
      original?.call(renderer, info);
    };
  }

  frame(now: number): void {
    this.frames.add(now);
    if (now - this.lastSave < SAVE_INTERVAL) return;
    this.lastSave = now;
    const { bufferBytes, textureBytes } = this.memory();
    const gpuBytes = (bufferBytes ?? 0) + (textureBytes ?? 0);
    this.peakGpuBytes = Math.max(this.peakGpuBytes, gpuBytes);
    this.session.progress(this.frames.seconds, gpuBytes);
  }

  report(state: GameState): string {
    return formatReport({
      ...state,
      build: BUILD_HASH,
      browser: nameBrowser(navigator.userAgent),
      frames: this.frames.read(),
      memory: this.memory(),
      peakGpuBytes: this.peakGpuBytes,
      memorylessBuffers: 'GPUTextureUsage' in window && 'TRANSIENT_ATTACHMENT' in GPUTextureUsage,
      downloadedBytes: this.downloadedBytes(),
      deviceLost: this.deviceLost,
      previousSession: this.session.previous,
    });
  }

  private memory(): GpuMemory {
    return readGpuMemory(this.renderer?.info.memory ?? { geometries: 0, textures: 0 });
  }
}

/** A button that copies the report, or shows it as text to select if copying is refused. */
export function createCopyButton(getReport: () => string): HTMLElement {
  const box = document.createElement('div');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Copy report';
  button.style.cssText = `
    pointer-events: auto;
    display: block;
    width: 100%;
    min-height: 44px;
    margin-top: 4px;
    font: inherit;
    color: #0f0;
    background: rgba(255, 255, 255, 0.15);
    border: 1px solid #0f0;
    border-radius: 4px;
  `;
  const text = document.createElement('textarea');
  text.readOnly = true;
  text.hidden = true;
  text.rows = 8;
  // Below 16px, iOS zooms the page in when the text is selected.
  text.style.cssText = 'pointer-events: auto; width: 60vw; font: 16px monospace;';

  text.addEventListener('blur', () => { text.hidden = true; });
  button.addEventListener('click', async () => {
    const report = getReport();
    try {
      await navigator.clipboard.writeText(report);
      text.hidden = true;
      button.textContent = 'Copied';
    } catch {
      text.value = report;
      text.hidden = false;
      text.select();
      button.textContent = 'Select the text to copy it';
    }
    setTimeout(() => { button.textContent = 'Copy report'; }, 2000);
  });
  box.append(button, text);
  return box;
}
