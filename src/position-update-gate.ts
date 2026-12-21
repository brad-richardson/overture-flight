import type { PositionData } from './multiplayer-protocol.js';

const POSITION_FIELDS: readonly (keyof PositionData)[] = [
  'lat', 'lng', 'altitude', 'heading', 'pitch', 'roll', 'speed',
];

export interface PositionUpdateGateOptions {
  /** Minimum ms between updates. */
  updateInterval: number;
  /** Resend an unchanged position after this many ms. */
  keepaliveInterval: number;
}

/** Decides when a position is worth sending: on change, or as a keepalive. */
export class PositionUpdateGate {
  private lastSent: PositionData | null = null;
  private lastSentAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: PositionUpdateGateOptions) {}

  shouldSend(position: PositionData, now: number): boolean {
    const elapsed = now - this.lastSentAt;
    if (elapsed < this.options.updateInterval) return false;
    const { lastSent } = this;
    return !lastSent
      || elapsed >= this.options.keepaliveInterval
      || POSITION_FIELDS.some(field => position[field] !== lastSent[field]);
  }

  markSent(position: PositionData, now: number): void {
    this.lastSent = { ...position };
    this.lastSentAt = now;
  }

  /** Forget what the server knows, so the next position is always sent. */
  reset(): void {
    this.lastSent = null;
  }
}
