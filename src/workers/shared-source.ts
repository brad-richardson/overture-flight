import { EtagMismatch, PMTiles, type RangeResponse, type Source } from 'pmtiles';
import type { RangeReply } from '../shared-downloads.js';

/** The worker's end of shared-downloads.ts */

interface Waiting {
  resolve: (response: RangeResponse) => void;
  reject: (error: Error) => void;
}

let port: MessagePort | null = null;
const waiting = new Map<number, Waiting>();
let nextId = 0;

function receive({ data: reply }: MessageEvent<RangeReply>): void {
  const caller = waiting.get(reply.id);
  waiting.delete(reply.id);
  if ('response' in reply) caller?.resolve(reply.response);
  // PMTiles reads the file's index again if it gets exactly this error.
  else caller?.reject(reply.isEtagMismatch ? new EtagMismatch(reply.error) : new Error(reply.error));
}

/** A reply arrived that can't be read, so nobody knows whose it was. */
function failAll(): void {
  const callers = [...waiting.values()];
  waiting.clear();
  for (const { reject } of callers) reject(new Error('Unreadable reply from the page'));
}

/** Call this before the worker sets its own `onmessage`, which must not see the page's first message. */
export function joinSharedDownloads(scope: Pick<EventTarget, 'addEventListener'>): void {
  scope.addEventListener('message', event => {
    const { data } = event as MessageEvent<{ type?: string; port: MessagePort }>;
    if (data?.type !== 'SHARED_DOWNLOADS') return;
    event.stopImmediatePropagation();
    port = data.port;
    port.onmessage = receive;
    port.onmessageerror = failAll;
  });
}

/**
 * Read a map file through the page, or directly if the page doesn't offer that.
 * @param isLast - Nobody else needs what this worker reads from it
 */
export function openTiles(url: string, isLast = false): PMTiles {
  const connected = port;
  if (!connected) return new PMTiles(url);
  const source: Source = {
    getKey: () => url,
    getBytes: (offset, length, _signal, etag) => new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      connected.postMessage({ id, url, offset, length, etag, isLast });
    }),
  };
  return new PMTiles(source);
}
