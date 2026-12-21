import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaneState } from '../src/plane.js';

type Listener = (event: { data?: string }) => void;

const sockets: FakeSocket[] = [];

class FakeSocket {
  readyState = 0;
  readonly sent: { type: string; data: Record<string, unknown> }[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor() {
    sockets.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(message: string): void {
    this.sent.push(JSON.parse(message));
  }

  close(): void {}

  open(): void {
    this.readyState = 1;
    this.listeners.get('open')?.forEach(listener => listener({}));
  }
}

vi.mock('partysocket', () => ({ default: FakeSocket }));
vi.mock('../src/ui.js', () => ({ updateConnectionStatus: vi.fn() }));

const plane: PlaneState = {
  id: 'local', lat: 43.77, lng: 11.25, altitude: 400, heading: 50, pitch: 0, roll: 0,
  speed: 40, color: '#ef4444', name: 'Ada',
};

async function connect() {
  vi.resetModules();
  const { createConnection } = await import('../src/network.js');
  const connection = createConnection('test', {
    onWelcome: vi.fn(),
    onSync: vi.fn(),
    onPlayerUpdated: vi.fn(),
    onPlayerJoined: vi.fn(),
    onPlayerLeft: vi.fn(),
  });
  return { connection, socket: sockets[sockets.length - 1] };
}

describe('multiplayer connection', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('sends nothing before the socket opens, then the first position at once', async () => {
    const { connection, socket } = await connect();
    connection.sendPosition(plane);
    connection.sendName('Ada');
    expect(socket.sent).toEqual([]);

    socket.open();
    connection.sendPosition(plane);
    expect(socket.sent).toHaveLength(1);
    // The wire format is unchanged: identity and name are never part of a position.
    expect(Object.keys(socket.sent[0].data).sort())
      .toEqual(['altitude', 'heading', 'lat', 'lng', 'pitch', 'roll', 'speed']);
  });

  it('skips unchanged positions but keeps the connection alive', async () => {
    const { connection, socket } = await connect();
    socket.open();
    for (let elapsed = 0; elapsed <= 30_000; elapsed += 50) {
      connection.sendPosition(plane);
      vi.advanceTimersByTime(50);
    }
    expect(socket.sent).toHaveLength(3); // t = 0, 15 s, 30 s
  });

  it('resends an unchanged position after a teleport and after reconnecting', async () => {
    const { connection, socket } = await connect();
    socket.open();
    connection.sendPosition(plane);
    connection.sendTeleport(1, 2);
    vi.advanceTimersByTime(50);
    connection.sendPosition(plane);
    socket.open();
    vi.advanceTimersByTime(50);
    connection.sendPosition(plane);
    expect(socket.sent.map(message => message.type))
      .toEqual(['position', 'teleport', 'position', 'position']);
  });

  it('sends the player name', async () => {
    const { connection, socket } = await connect();
    socket.open();
    connection.sendName('Ada');
    expect(socket.sent).toEqual([{ type: 'setName', data: { name: 'Ada' } }]);
  });
});
