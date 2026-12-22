/**
 * Remembers in this browser how the last ?perf=1 session ended. A page that dies
 * while it is on screen never gets to say goodbye, which is how a crash shows.
 */

const STORAGE_KEY = 'overture-flight:perf-session';

export interface SessionRecord {
  state: 'visible' | 'hidden' | 'closed';
  seconds: number;
  gpuBytes: number;
}

function parseRecord(text: string | null): SessionRecord | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as Partial<SessionRecord> | null;
    if (value?.state !== 'visible' && value?.state !== 'hidden' && value?.state !== 'closed') return null;
    if (!Number.isFinite(value.seconds) || !Number.isFinite(value.gpuBytes)) return null;
    return value as SessionRecord;
  } catch {
    return null;
  }
}

export class SessionMarker {
  /** The session before this one, or null when there is no record of it. */
  readonly previous: SessionRecord | null;
  private record: SessionRecord = { state: 'visible', seconds: 0, gpuBytes: 0 };

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null) {
    let text: string | null = null;
    try {
      text = storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      // Storage is blocked, so there is nothing to compare with
    }
    this.previous = parseRecord(text);
    this.save({});
  }

  /** Progress so far, so a crash leaves a recent record. */
  progress(seconds: number, gpuBytes: number): void {
    this.save({ seconds, gpuBytes });
  }

  show(): void {
    this.save({ state: 'visible' });
  }

  hide(): void {
    // Browsers also report a closing page as hidden, just after it closed
    if (this.record.state !== 'closed') this.save({ state: 'hidden' });
  }

  close(): void {
    this.save({ state: 'closed' });
  }

  private save(changes: Partial<SessionRecord>): void {
    this.record = { ...this.record, ...changes };
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.record));
    } catch {
      // The next report will say there is no record
    }
  }
}
