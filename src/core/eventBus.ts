import type { RealtimeEvent } from "../shared/types.ts";

export interface SequencedRealtimeEvent {
  id: number;
  event: RealtimeEvent;
}

export type EventListener = (event: RealtimeEvent, eventId: number) => void;

/**
 * In-process pub/sub bus with a bounded ring buffer for zero-loss SSE `Last-Event-ID` replay.
 */
export class RealtimeEventBus {
  private listeners = new Set<EventListener>();
  private nextId = 1;
  private readonly maxBufferSize: number;
  private buffer: SequencedRealtimeEvent[] = [];

  constructor(maxBufferSize = 256) {
    this.maxBufferSize = maxBufferSize;
  }

  get latestId(): number {
    return this.nextId - 1;
  }

  subscribe(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  emit(event: RealtimeEvent): number {
    const id = this.nextId++;
    this.buffer.push({ id, event });
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.shift();
    }
    for (const fn of this.listeners) {
      try {
        fn(event, id);
      } catch {
        // Ignore broken listener
      }
    }
    return id;
  }

  /**
   * Returns missed events strictly after `lastEventId`.
   * If `lastEventId` has already aged out of the ring buffer, returns `{ gap: true, events: [] }`
   * so the server can emit `sync:required` to trigger a clean client state refresh.
   */
  replaySince(lastEventId: number): { gap: boolean; events: SequencedRealtimeEvent[] } {
    if (!Number.isFinite(lastEventId) || lastEventId <= 0) {
      return { gap: false, events: [] };
    }
    const currentLatest = this.latestId;
    if (lastEventId >= currentLatest) {
      if (lastEventId > currentLatest) {
        // Server restarted (event counter reset) -> ask client to re-bootstrap cleanly
        return { gap: true, events: [] };
      }
      return { gap: false, events: [] };
    }
    const oldestBuffered = this.buffer[0]?.id;
    if (oldestBuffered === undefined || lastEventId < oldestBuffered - 1) {
      return { gap: true, events: [] };
    }
    return {
      gap: false,
      events: this.buffer.filter((entry) => entry.id > lastEventId),
    };
  }
}
