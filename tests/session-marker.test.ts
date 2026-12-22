import { describe, expect, it } from 'vitest';
import { SessionMarker } from '../src/session-marker.js';

function createStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

describe('SessionMarker', () => {
  it('has no record the first time', () => {
    expect(new SessionMarker(createStorage()).previous).toBeNull();
  });

  it('shows a session that died on screen, with its last progress', () => {
    const storage = createStorage();
    new SessionMarker(storage).progress(192, 310e6);
    expect(new SessionMarker(storage).previous).toEqual({ state: 'visible', seconds: 192, gpuBytes: 310e6 });
  });

  it('counts a close as normal, though the page is hidden right after', () => {
    const storage = createStorage();
    const marker = new SessionMarker(storage);
    marker.close();
    marker.hide();
    expect(new SessionMarker(storage).previous?.state).toBe('closed');
  });

  it('follows a page that goes to the background and comes back', () => {
    const storage = createStorage();
    const marker = new SessionMarker(storage);
    marker.hide();
    expect(JSON.parse(storage.getItem('overture-flight:perf-session')!).state).toBe('hidden');
    marker.show();
    expect(new SessionMarker(storage).previous?.state).toBe('visible');
  });

  it('works without storage and ignores a damaged record', () => {
    expect(new SessionMarker(null).previous).toBeNull();
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(new SessionMarker(blocked).previous).toBeNull();
    for (const text of ['{', 'null', '{"state":"visible"}', '{"state":"flying","seconds":1,"gpuBytes":1}']) {
      expect(new SessionMarker({ getItem: () => text, setItem: () => {} }).previous).toBeNull();
    }
  });
});
