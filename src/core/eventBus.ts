import type { RealtimeEvent } from "../shared/types.ts";

export type EventListener = (event: RealtimeEvent) => void;

export class RealtimeEventBus {
  private listeners = new Set<EventListener>();

  subscribe(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  emit(event: RealtimeEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Ignore broken listener
      }
    }
  }
}
