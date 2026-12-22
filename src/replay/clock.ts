// The night's clock for a replay: `sleep` moves time forward instead of waiting.
import type { NightClock } from "../night/types.js";

export class ReplayClock implements NightClock {
  private timers = new Set<{ next: number; ms: number; tick: () => void }>();

  constructor(private time = Date.now()) {}

  now(): number {
    return this.time;
  }

  every(ms: number, tick: () => void): () => void {
    const timer = { next: this.time + ms, ms, tick };
    this.timers.add(timer);
    return () => void this.timers.delete(timer);
  }

  async sleep(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      this.time = due.next;
      due.next += due.ms;
      due.tick();
    }
    this.time = end;
  }
}
