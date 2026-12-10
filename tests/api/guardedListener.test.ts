import { describe, it, expect, vi } from "vitest";
import { guardedListen } from "@/lib/utils/guardedListener";

function fakeSource() {
  let ok: (v: number) => void = () => {}; let err: (e: unknown) => void = () => {};
  const unsub = vi.fn();
  return { subscribe: (o: (v: number) => void, e: (x: unknown) => void) => { ok = o; err = e; return unsub; }, emit: (v: number) => ok(v), fail: (e: unknown) => err(e), unsub };
}
describe("B-1 guarded listener", () => {
  it("really unsubscribes on cleanup, exactly once", () => {
    const s = fakeSource(); const stop = guardedListen(s.subscribe, () => {}, () => {});
    stop(); stop();
    expect(s.unsub).toHaveBeenCalledTimes(1);
  });
  it("late data and late errors from the old wing are ignored after cleanup", () => {
    const s = fakeSource(); const data = vi.fn(); const errf = vi.fn();
    const stop = guardedListen(s.subscribe, data, errf);
    s.emit(1); stop(); s.emit(2); s.fail(new Error("permission-denied"));
    expect(data.mock.calls).toEqual([[1]]);
    expect(errf).not.toHaveBeenCalled();
  });
  it("rapid A -> B -> C switching: only the last subscription can update", () => {
    const a = fakeSource(), b = fakeSource(), c = fakeSource(); const seen: string[] = [];
    const sa = guardedListen(a.subscribe, (v) => seen.push("A" + v), () => {});
    sa(); const sb = guardedListen(b.subscribe, (v) => seen.push("B" + v), () => {});
    sb(); guardedListen(c.subscribe, (v) => seen.push("C" + v), () => {});
    a.emit(1); b.emit(2); c.emit(3);
    expect(seen).toEqual(["C3"]);
    expect(a.unsub).toHaveBeenCalledTimes(1); expect(b.unsub).toHaveBeenCalledTimes(1); expect(c.unsub).not.toHaveBeenCalled();
  });
});
