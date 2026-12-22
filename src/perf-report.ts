/**
 * The ?perf=1 report: a short text to copy from a phone that has no developer
 * tools. It holds no location, and nothing is sent anywhere.
 */

import type { SessionRecord } from './session-marker.js';

/** Bytes per pixel of the 4x color and depth buffers that three leaves out of its totals. */
const UNCOUNTED_ANTIALIAS_BYTES = 4 * 8 + 3 * 4;

export interface FrameSummary {
  seconds: number;
  fps: number;
  p50: number;
  p95: number;
  p99: number;
  slowest: number;
  over50: number;
  over100: number;
}

/** Every frame time since the page opened, leaving out time in the background. */
export class FrameTimes {
  private times: number[] = [];
  private last: number | null = null;
  private total = 0;

  add(now: number): void {
    if (this.last !== null) {
      this.times.push(now - this.last);
      this.total += now - this.last;
    }
    this.last = now;
  }

  /** The next frame starts a new stretch, so the gap before it doesn't count. */
  pause(): void {
    this.last = null;
  }

  get seconds(): number {
    return this.total / 1000;
  }

  read(): FrameSummary {
    const sorted = Float64Array.from(this.times).sort();
    const at = (share: number): number => sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
    return {
      seconds: this.seconds,
      fps: this.total > 0 ? sorted.length / this.seconds : 0,
      p50: at(0.5),
      p95: at(0.95),
      p99: at(0.99),
      slowest: at(1),
      over50: sorted.filter(time => time > 50).length,
      over100: sorted.filter(time => time > 100).length,
    };
  }
}

export interface GpuMemory {
  /** Null when the renderer only counts how many there are. */
  bufferBytes: number | null;
  textureBytes: number | null;
  geometries: number;
  textures: number;
}

/** What three says it holds. WebGPU gives sizes, WebGL only counts. */
export function readGpuMemory(memory: {
  geometries: number;
  textures: number;
  attributesSize?: number;
  indexAttributesSize?: number;
  uniformBuffersSize?: number;
  storageAttributesSize?: number;
  texturesSize?: number;
}): GpuMemory {
  const { geometries, textures, texturesSize, attributesSize } = memory;
  if (attributesSize === undefined || texturesSize === undefined) {
    return { bufferBytes: null, textureBytes: null, geometries, textures };
  }
  return {
    bufferBytes: attributesSize + (memory.indexAttributesSize ?? 0)
      + (memory.uniformBuffersSize ?? 0) + (memory.storageAttributesSize ?? 0),
    textureBytes: texturesSize,
    geometries,
    textures,
  };
}

/** Browser name and main version, and nothing else from the user agent. */
export function nameBrowser(userAgent: string): string {
  // Order matters: most browsers also claim to be Chrome or Safari.
  const patterns: Array<[string, RegExp]> = [
    ['Edge', /Edg(?:A|iOS)?\/(\d+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+)/],
    ['Safari', /Version\/(\d+(?:\.\d+)?).*Safari\//],
  ];
  for (const [name, pattern] of patterns) {
    const match = pattern.exec(userAgent);
    if (match) return `${name} ${match[1]}`;
  }
  return 'Unknown browser';
}

export interface ReportData {
  build: string;
  browser: string;
  renderer: 'webgpu' | 'webgl';
  antialiased: boolean;
  quality: string;
  width: number;
  height: number;
  pixelRatio: number;
  /** The game is drawing at a lower resolution because it ran slowly. */
  reduced: boolean;
  frames: FrameSummary;
  memory: GpuMemory;
  peakGpuBytes: number;
  /** The browser offers buffers that live only on the GPU chip. */
  memorylessBuffers: boolean;
  tiles: { near: number; withBuildings: number; far: number; farWithBuildings: number };
  downloadedBytes: number;
  /** Why the GPU device was lost and when, or null if it wasn't. */
  deviceLost: { reason: string; seconds: number } | null;
  previousSession: SessionRecord | null;
}

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;
const milliseconds = (time: number): string => `${time.toFixed(1)} ms`;

function duration(seconds: number): string {
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

function describeMemory(data: ReportData): string[] {
  const { bufferBytes, textureBytes, geometries, textures } = data.memory;
  if (bufferBytes === null || textureBytes === null) {
    return [`GPU memory: size unknown with WebGL (${geometries} shapes, ${textures} textures)`];
  }
  const extra = data.antialiased
    ? `, plus up to ${megabytes(data.width * data.height * UNCOUNTED_ANTIALIAS_BYTES)} for antialiasing`
    : '';
  return [
    `GPU buffers: ${megabytes(bufferBytes)}`,
    `GPU textures: ${megabytes(textureBytes)}${extra}`,
    `Most GPU memory so far: ${megabytes(data.peakGpuBytes)}, without antialiasing`,
    `Memoryless buffers: ${data.memorylessBuffers ? 'available' : 'not available'} in this browser`,
  ];
}

function describePreviousSession(record: SessionRecord | null): string {
  if (!record) return 'no record';
  const after = `after ${duration(record.seconds)}`;
  if (record.state === 'closed') return `closed normally ${after}`;
  if (record.state === 'hidden') return `ended in the background ${after}`;
  const memory = record.gpuBytes > 0 ? `, with ${megabytes(record.gpuBytes)} of GPU memory` : '';
  return `probably crashed: ended while on screen ${after}${memory}`;
}

export function formatReport(data: ReportData): string {
  const { frames, tiles, deviceLost } = data;
  return [
    'Overture Flight performance report',
    `Build ${data.build}, ${data.browser}`,
    `${data.renderer === 'webgpu' ? 'WebGPU' : 'WebGL'}, antialiasing ${data.antialiased ? 'on' : 'off'}, ${data.quality} quality`,
    `Resolution: ${data.width}x${data.height} (${data.pixelRatio}x)${data.reduced ? ', lowered to keep up' : ''}`,
    `Time on screen: ${duration(frames.seconds)}`,
    `Average: ${frames.fps.toFixed(1)} frames per second`,
    `Frame time: median ${milliseconds(frames.p50)}, 95% within ${milliseconds(frames.p95)}, 99% within ${milliseconds(frames.p99)}, slowest ${milliseconds(frames.slowest)}`,
    `Long frames: ${frames.over50} over 50 ms, of which ${frames.over100} over 100 ms`,
    ...describeMemory(data),
    `Tiles: ${tiles.near} near (${tiles.withBuildings} with buildings), ${tiles.far} far (${tiles.farWithBuildings} with buildings)`,
    `Downloaded: ${megabytes(data.downloadedBytes)}, including anything from the browser cache`,
    `GPU device lost: ${deviceLost ? `yes, after ${duration(deviceLost.seconds)} (${deviceLost.reason})` : 'no'}`,
    `Last session: ${describePreviousSession(data.previousSession)}`,
  ].join('\n');
}
