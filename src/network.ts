import PartySocket from 'partysocket';
import { PARTYKIT_HOST, NETWORK } from './constants.js';
import { updateConnectionStatus } from './ui.js';
import type { PlaneState } from './plane.js';
import {
  parseServerMessage,
  type ClientMessage,
  type PositionData,
  type ServerMessage,
} from './multiplayer-protocol.js';
import { PositionUpdateGate } from './position-update-gate.js';

// WebSocket readyState constants (not available in ES modules)
const WS_OPEN = 1;

let socket: PartySocket | null = null;
const positionGate = new PositionUpdateGate({
  updateInterval: NETWORK.UPDATE_RATE,
  keepaliveInterval: NETWORK.KEEPALIVE_INTERVAL,
});
let isConnected = false;
let hasEverConnected = false;

/**
 * Send a message if the socket is open
 */
function send(message: ClientMessage): boolean {
  if (!socket || socket.readyState !== WS_OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

/**
 * Welcome message from server
 */
export type WelcomeMessage = Extract<ServerMessage, { type: 'welcome' }>;

/**
 * Player joined message
 */
export interface PlayerJoinedMessage {
  type: 'playerJoined';
  player: PlaneState;
}

/**
 * Player left message
 */
export interface PlayerLeftMessage {
  type: 'playerLeft';
  id: string;
}

/**
 * Sync message from server
 */
export interface SyncMessage {
  type: 'sync';
  planes: Record<string, PlaneState>;
}

/**
 * Network callbacks interface
 */
export interface NetworkCallbacks {
  onWelcome: (msg: WelcomeMessage) => void;
  onSync: (planes: Record<string, PlaneState>) => void;
  onPlayerUpdated: (player: PlaneState) => void;
  onPlayerLeft: (id: string) => void;
  onPlayerJoined: (player: PlaneState) => void;
  onDisconnect?: () => void;
  onReconnect?: () => void;
}

/**
 * Connection interface
 */
export interface Connection {
  sendPosition: (planeState: PlaneState) => void;
  sendTeleport: (lat: number, lng: number) => void;
  sendName: (name: string) => void;
  isConnected: () => boolean;
  close: () => void;
}

/**
 * Connect to the PartyKit server
 */
export function createConnection(roomId: string, callbacks: NetworkCallbacks): Connection {
  if (!PARTYKIT_HOST) {
    console.error('PartyKit host not configured');
    return createDisconnectedInterface();
  }

  socket = new PartySocket({
    host: PARTYKIT_HOST,
    room: roomId,
  });

  socket.addEventListener('open', () => {
    const wasConnected = isConnected;
    isConnected = true;
    // Every connection starts from the server's spawn state.
    positionGate.reset();
    updateConnectionStatus('connected');

    if (wasConnected === false && hasEverConnected && callbacks.onReconnect) {
      callbacks.onReconnect();
    }
    hasEverConnected = true;
  });

  socket.addEventListener('message', (event) => {
    try {
      const msg = parseServerMessage(JSON.parse(event.data as string));
      if (!msg) {
        console.warn('Ignoring invalid server message');
        return;
      }

      switch (msg.type) {
        case 'welcome':
          callbacks.onWelcome(msg);
          break;
        case 'sync':
          callbacks.onSync(msg.planes);
          break;
        case 'playerJoined':
          callbacks.onPlayerJoined(msg.player);
          break;
        case 'playerUpdated':
          callbacks.onPlayerUpdated(msg.player);
          break;
        case 'playerLeft':
          callbacks.onPlayerLeft(msg.id);
          break;
        case 'error':
          console.warn('Multiplayer server:', msg.message);
          break;
      }
    } catch (e) {
      console.error('Failed to parse message:', e);
    }
  });

  socket.addEventListener('close', () => {
    const wasConnected = isConnected;
    isConnected = false;
    updateConnectionStatus('connecting'); // Will auto-reconnect

    if (wasConnected && callbacks.onDisconnect) {
      callbacks.onDisconnect();
    }
    // PartySocket auto-reconnects by default
  });

  socket.addEventListener('error', (e) => {
    console.error('WebSocket error:', e);
  });

  return {
    /**
     * Send position update to server (throttled, and skipped while unchanged)
     */
    sendPosition: (planeState: PlaneState): void => {
      const now = performance.now();
      const { lat, lng, altitude, heading, pitch, roll, speed } = planeState;
      const data: PositionData = { lat, lng, altitude, heading, pitch, roll, speed };
      if (!positionGate.shouldSend(data, now)) return;
      if (send({ type: 'position', data })) positionGate.markSent(data, now);
    },

    /**
     * Send teleport notification
     */
    sendTeleport: (lat: number, lng: number): void => {
      send({ type: 'teleport', data: { lat, lng } });
      // The server resets altitude and attitude, so follow up with the real ones.
      positionGate.reset();
    },

    /**
     * Send the local player's display name
     */
    sendName: (name: string): void => {
      send({ type: 'setName', data: { name } });
    },

    /**
     * Check if connected
     */
    isConnected: (): boolean => isConnected,

    /**
     * Close the connection
     */
    close: (): void => {
      const wasConnected = isConnected;
      isConnected = false;
      const activeSocket = socket;
      socket = null;
      activeSocket?.close();
      if (wasConnected && callbacks.onDisconnect) {
        callbacks.onDisconnect();
      }
    },
  };
}

/**
 * Create a disconnected interface for when server is not configured
 */
function createDisconnectedInterface(): Connection {
  // Update UI to show offline status
  updateConnectionStatus('disconnected');

  return {
    sendPosition: (): void => {},
    sendTeleport: (): void => {},
    sendName: (): void => {},
    isConnected: (): boolean => false,
    close: (): void => {},
  };
}
