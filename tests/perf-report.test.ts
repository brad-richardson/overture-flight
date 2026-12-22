import { describe, expect, it } from 'vitest';
import { FrameTimes, formatReport, nameBrowser, readGpuMemory, type ReportData } from '../src/perf-report.js';

const data: ReportData = {
  build: 'abc1234',
  browser: 'Safari 26.1',
  renderer: 'webgpu',
  antialiased: true,
  quality: 'balanced',
  width: 1434,
  height: 660,
  pixelRatio: 1.5,
  reduced: false,
  frames: { seconds: 192, fps: 59.64, p50: 16.7, p95: 16.8, p99: 33.4, slowest: 271.2, over50: 14, over100: 3 },
  memory: { bufferBytes: 73e6, textureBytes: 69e6, geometries: 40, textures: 20 },
  peakGpuBytes: 260e6,
  memorylessBuffers: true,
  tiles: { near: 9, withBuildings: 8, far: 72, farWithBuildings: 12 },
  downloadedBytes: 84.4e6,
  deviceLost: null,
  previousSession: null,
};

describe('FrameTimes', () => {
  it('reports percentiles, the slowest frame and long frames', () => {
    const frames = new FrameTimes();
    let now = 0;
    frames.add(now);
    for (let i = 0; i < 97; i++) frames.add(now += 10);
    for (const long of [60, 80, 200]) frames.add(now += long);
    expect(frames.read()).toEqual({
      seconds: 1.31, fps: 100 / 1.31, p50: 10, p95: 10, p99: 80, slowest: 200, over50: 3, over100: 1,
    });
  });

  it('leaves out time in the background, but keeps earlier frames', () => {
    const frames = new FrameTimes();
    frames.add(0);
    frames.add(10);
    frames.pause();
    frames.add(60_000);
    frames.add(60_020);
    expect(frames.read()).toMatchObject({ seconds: 0.03, slowest: 20 });
  });

  it('has an answer before the first frame', () => {
    expect(new FrameTimes().read()).toMatchObject({ fps: 0, p50: 0, slowest: 0 });
  });
});

describe('readGpuMemory', () => {
  it('adds up every kind of buffer on WebGPU', () => {
    expect(readGpuMemory({
      geometries: 1, textures: 2, attributesSize: 100, indexAttributesSize: 20, uniformBuffersSize: 3, texturesSize: 50,
    })).toEqual({ bufferBytes: 123, textureBytes: 50, geometries: 1, textures: 2 });
  });

  it('admits that WebGL has no sizes', () => {
    expect(readGpuMemory({ geometries: 1, textures: 2 })).toMatchObject({ bufferBytes: null, textureBytes: null });
  });
});

describe('nameBrowser', () => {
  const webkit = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
  it.each([
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${webkit} Version/26.1 Mobile/15E148 Safari/604.1`, 'Safari 26.1'],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${webkit} CriOS/159.0.8154.80 Mobile/15E148 Safari/604.1`, 'Chrome 159'],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${webkit} FxiOS/150.0 Mobile/15E148 Safari/605.1.15`, 'Firefox 150'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0', 'Edge 159'],
    ['something else', 'Unknown browser'],
  ])('%s', (userAgent, name) => {
    expect(nameBrowser(userAgent)).toBe(name);
  });
});

describe('formatReport', () => {
  it('reads as plain text', () => {
    expect(formatReport(data)).toBe([
      'Overture Flight performance report',
      'Build abc1234, Safari 26.1',
      'WebGPU, antialiasing on, balanced quality',
      'Resolution: 1434x660 (1.5x)',
      'Time on screen: 3 min 12 s',
      'Average: 59.6 frames per second',
      'Frame time: median 16.7 ms, 95% within 16.8 ms, 99% within 33.4 ms, slowest 271.2 ms',
      'Long frames: 14 over 50 ms, of which 3 over 100 ms',
      'GPU buffers: 73 MB',
      'GPU textures: 69 MB, plus up to 42 MB for antialiasing',
      'Most GPU memory so far: 260 MB, without antialiasing',
      'Memoryless buffers: available in this browser',
      'Tiles: 9 near (8 with buildings), 72 far (12 with buildings)',
      'Downloaded: 84 MB, including anything from the browser cache',
      'GPU device lost: no',
      'Last session: no record',
    ].join('\n'));
  });

  it('says when things went wrong', () => {
    const report = formatReport({
      ...data,
      reduced: true,
      deviceLost: { reason: 'out of memory', seconds: 75 },
      previousSession: { state: 'visible', seconds: 192, gpuBytes: 310e6 },
    });
    expect(report).toContain('(1.5x), lowered to keep up');
    expect(report).toContain('GPU device lost: yes, after 1 min 15 s (out of memory)');
    expect(report).toContain(
      'Last session: probably crashed: ended while on screen after 3 min 12 s, with 310 MB of GPU memory'
    );
  });

  it('does not call a page closed in the background a crash', () => {
    const report = formatReport({ ...data, previousSession: { state: 'hidden', seconds: 50, gpuBytes: 1 } });
    expect(report).toContain('Last session: ended in the background after 50 s');
  });

  it('gives counts where WebGL has no sizes', () => {
    const report = formatReport({
      ...data, renderer: 'webgl', memory: { bufferBytes: null, textureBytes: null, geometries: 40, textures: 20 },
    });
    expect(report).toContain('GPU memory: size unknown with WebGL (40 shapes, 20 textures)');
    expect(report).not.toContain('GPU buffers');
  });
});
