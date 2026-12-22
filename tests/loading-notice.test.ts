import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import page from '../index.html?raw';

describe('loading notice', () => {
  const remove = vi.fn();
  let notice: typeof import('../src/loading-notice.js');

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    remove.mockClear();
    vi.stubGlobal('document', {
      getElementById: (id: string) => (id === 'loading-notice' && remove.mock.calls.length === 0 ? { remove } : null),
    });
    notice = await import('../src/loading-notice.js');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is in the page before any code has loaded', () => {
    expect(page.indexOf('id="loading-notice"')).toBeGreaterThan(0);
    expect(page.indexOf('id="loading-notice"')).toBeLessThan(page.indexOf('<script'));
  });

  it('stays until both the picture and the ground are there, in any order', () => {
    notice.onGroundLoaded();
    notice.onGroundLoaded();
    vi.advanceTimersByTime(60_000);
    expect(remove).not.toHaveBeenCalled();
    notice.onFirstPicture();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('goes as soon as the ground follows the picture', () => {
    notice.onFirstPicture();
    expect(remove).not.toHaveBeenCalled();
    notice.onGroundLoaded();
    expect(remove).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('does not stay for ever when the ground never comes', () => {
    notice.onFirstPicture();
    vi.advanceTimersByTime(4999);
    expect(remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(remove).toHaveBeenCalledOnce();
  });
});
