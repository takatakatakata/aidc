import { EventEmitter } from "node:events";
import type { ChangeEvent } from "@aidc/shared";

/** 状態の変化を画面に知らせるための通り道 */
export class ChangeBus {
  private readonly ee = new EventEmitter();
  constructor() {
    this.ee.setMaxListeners(100);
  }
  emit(...events: ChangeEvent[]) {
    for (const e of events) this.ee.emit("change", e);
  }
  subscribe(fn: (e: ChangeEvent) => void): () => void {
    this.ee.on("change", fn);
    return () => this.ee.off("change", fn);
  }
}
