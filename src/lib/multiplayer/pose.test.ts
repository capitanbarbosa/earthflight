import { describe, expect, it } from "vitest";
import { blockedByEarth, callsign, mutateRoom, predictPosition, readClientBody } from "./pose";

const id = "a".repeat(32);
const other = "b".repeat(32);

function pose(over: Record<string, unknown> = {}) {
  return {
    id,
    pos: [6378137, 0, 0],
    q: [0, 0, 0, 1],
    vel: [0, 10, 0],
    length: 40,
    thrust: 0.2,
    ...over,
  };
}

describe("multiplayer pose", () => {
  it("derives a stable callsign from the id", () => {
    expect(callsign(id)).toEqual(callsign(id));
    expect(callsign(id).name).not.toBe(callsign(other).name);
    expect(callsign(id).hue).toBeGreaterThanOrEqual(0);
    expect(callsign(id).hue).toBeLessThan(360);
  });

  it("rejects a malformed pose and accepts a sign-off", () => {
    expect(readClientBody({ id: "nope" }, 1)).toBeNull();
    expect(readClientBody(pose({ pos: [1, 2] }), 1)).toBeNull();
    expect(readClientBody(pose({ q: [0, 0, 0, 0] }), 1)).toBeNull();
    const bye = readClientBody({ id, bye: true }, 5);
    expect(bye).toEqual({ id, bye: true });
  });

  it("names the pilot and stamps the server time", () => {
    const got = readClientBody(pose(), 1_000);
    expect(got && "wire" in got && got.wire.seen).toBe(1_000);
    expect(got && "wire" in got && got.wire.name).toBe(callsign(id).name);
    expect(got && "wire" in got && got.wire.pos[1]).toBe(0);
  });

  it("keeps other pilots, drops expired ones, and removes a sign-off", () => {
    const room = new Map<string, string>();
    const a = readClientBody(pose(), 1_000);
    const b = readClientBody(pose({ id: other, pos: [7e6, 0, 0] }), 1_000);
    if (!a || !("wire" in a) || !b || !("wire" in b)) throw new Error("expected wires");
    mutateRoom(room, id, JSON.stringify(a.wire), 1_000);
    const live = mutateRoom(room, other, JSON.stringify(b.wire), 1_200);
    expect(live.map((p) => p.id)).toEqual([id]);
    const afterBye = mutateRoom(room, id, null, 1_300);
    expect(afterBye.map((p) => p.id)).toEqual([other]);
    room.set(other, JSON.stringify({ ...b.wire, seen: 1_000 }));
    expect(mutateRoom(room, id, null, 1_000 + 6_000)).toEqual([]);
  });

  it("coasts along the reported velocity and stops the Earth hiding a ship on the same side", () => {
    const wire = readClientBody(pose({ vel: [0, 100, 0] }), 0);
    if (!wire || !("wire" in wire)) throw new Error("expected wire");
    const pos = predictPosition(wire.wire, 500);
    expect(pos[1]).toBeCloseTo(50, 0);
    const cam: [number, number, number] = [7e6, 0, 0];
    expect(blockedByEarth(cam, [8e6, 0, 0])).toBe(false);
    expect(blockedByEarth(cam, [-8e6, 0, 0])).toBe(true);
  });
});
