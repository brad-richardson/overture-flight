import { describe, expect, it } from 'vitest';
import { TileQueue, type TileWork } from '../src/tile-queue.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function setUp() {
  const queue = new TileQueue();
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const add = (kind: TileWork, name: string): Promise<void> => queue.run(kind, () => {
    started.push(name);
    return new Promise<void>(resolve => finish.set(name, resolve));
  });
  const end = async (...names: string[]) => { for (const name of names) finish.get(name)!(); await settle(); };
  return { queue, started, add, end };
}

describe('tile queue', () => {
  it('works on three ground tiles at a time, in the order they came', async () => {
    const { started, add, end } = setUp();
    for (const name of ['a', 'b', 'c', 'd', 'e']) void add('ground', name);
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);
    await end('b');
    expect(started).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps buildings going when ground gets no answer, and the other way round', async () => {
    const { started, add } = setUp();
    for (let i = 0; i < 9; i++) void add('ground', `ground ${i}`);
    for (let i = 0; i < 9; i++) void add('buildings', `buildings ${i}`);
    await settle();
    expect(started).toContain('buildings 0');
    expect(started).toContain('ground 0');
  });

  it('starts far ground only when nothing near is waiting or being worked on', async () => {
    const { started, add, end } = setUp();
    for (const name of ['a', 'b', 'c', 'd']) void add('ground', name);
    void add('farGround', 'far');
    void add('buildings', 'house');
    await settle();
    await end('a', 'b', 'c', 'house');
    expect(started).not.toContain('far');
    await end('d');
    expect(started.at(-1)).toBe('far');
  });

  it('starts near ground at once while far ground gets no answer', async () => {
    const { started, add } = setUp();
    for (let i = 0; i < 5; i++) void add('farGround', `far ${i}`);
    await settle();
    void add('ground', 'near');
    await settle();
    expect(started.at(-1)).toBe('near');
  });

  it('starts bridges after near ground, painted tiles too, and lets nothing wait for them', async () => {
    const { started, add, end } = setUp();
    for (const name of ['a', 'b', 'c', 'd']) void add('ground', name);
    for (const name of ['bridge 1', 'bridge 2', 'bridge 3']) void add('bridges', name);
    await settle();
    await end('a', 'b', 'c');
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    await end('d');
    expect(started.slice(4)).toEqual(['bridge 1', 'bridge 2']);
    // Neither gets an answer
    for (const kind of ['ground', 'buildings'] as const) void add(kind, kind);
    await settle();
    expect(started.slice(6)).toEqual(['ground', 'buildings']);
  });

  it('goes on after a failure', async () => {
    const { queue, started, add } = setUp();
    await expect(queue.run('ground', () => Promise.reject(new Error('broken')))).rejects.toThrow('broken');
    expect(queue.countRunning('ground')).toBe(0);
    void add('farGround', 'far');
    await settle();
    expect(started).toEqual(['far']);
  });
});
