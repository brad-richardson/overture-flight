import { describe, expect, it, vi } from 'vitest';
import FlightServer from '../party/index.js';
import { MULTIPLAYER_LIMITS } from '../src/multiplayer-protocol.js';

function createRoom() {
  const connections = new Map<string, ReturnType<typeof createConnection>>();
  const broadcast = vi.fn();
  const room = { getConnections: () => connections.values(), broadcast };
  const server = new FlightServer(room as never);
  const createConnection = (id: string) => {
    const connection = {
      id,
      state: null as unknown,
      setState(state: unknown) { connection.state = state; },
      send: vi.fn(),
      close: vi.fn(),
    };
    return connection;
  };
  const join = (id: string) => {
    const connection = createConnection(id);
    connections.set(id, connection);
    server.onConnect(connection as never);
    broadcast.mockClear();
    return connection;
  };
  return { server, broadcast, join };
}

describe('party server names', () => {
  it('cleans and bounds a name before relaying it to other players', () => {
    const { server, broadcast, join } = createRoom();
    const sender = join('sender');
    server.onMessage(JSON.stringify({
      type: 'setName',
      data: { name: `\u202E Ada\n${'x'.repeat(100)}` },
    }), sender as never);

    expect(broadcast).toHaveBeenCalledOnce();
    const [message, excluded] = broadcast.mock.calls[0];
    const { type, player } = JSON.parse(message);
    expect(type).toBe('playerUpdated');
    expect(player.name).toBe(`Ada ${'x'.repeat(MULTIPLAYER_LIMITS.MAX_NAME_LENGTH - 4)}`);
    expect(excluded).toEqual(['sender']);
  });

  it('keeps the name in later position updates and in the welcome for new players', () => {
    const { server, broadcast, join } = createRoom();
    const sender = join('sender');
    server.onMessage('{"type":"setName","data":{"name":"Ada"}}', sender as never);
    broadcast.mockClear();
    server.onMessage(JSON.stringify({
      type: 'position',
      data: { lat: 1, lng: 2, altitude: 3, heading: 4, pitch: 5, roll: 6, speed: 7 },
    }), sender as never);
    expect(JSON.parse(broadcast.mock.calls[0][0]).player).toMatchObject({ name: 'Ada', lat: 1 });

    const welcome = JSON.parse(join('newcomer').send.mock.calls[0][0]);
    expect(welcome.planes.sender.name).toBe('Ada');
  });

  it('rejects names that are not strings', () => {
    const { server, broadcast, join } = createRoom();
    const sender = join('sender');
    server.onMessage('{"type":"setName","data":{"name":{"html":"<b>"}}}', sender as never);
    expect(broadcast).not.toHaveBeenCalled();
    expect(JSON.parse(sender.send.mock.lastCall![0]).type).toBe('error');
  });
});
