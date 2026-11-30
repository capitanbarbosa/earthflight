import type { Quat, Vec3 } from "@/engine/math3";
import { add, dot, len, scale, sub } from "@/engine/math3";

/** Drop a pilot who has not checked in for this long. */
export const PILOT_TTL_MS = 5_000;
/** How far ahead of the last update we are willing to coast on the reported velocity. */
export const PREDICT_MAX_S = 0.55;
export const PILOT_CAP = 40;
const EARTH_OCCLUDE_R = 6.356e6;

const ADJ = ["amber", "swift", "quiet", "bright", "silver", "lunar", "solar", "cobalt", "crimson", "golden", "misty", "rapid", "calm", "vivid", "polar", "northern"];
const NOUN = ["comet", "vector", "aurora", "horizon", "drift", "falcon", "nova", "glider", "spark", "orbit", "zenith", "beacon", "ranger", "arrow", "vortex", "heron"];

export interface PilotWire {
  id: string;
  name: string;
  hue: number;
  seen: number;
  pos: Vec3;
  q: Quat;
  vel: Vec3;
  length: number;
  thrust: number;
}

export interface ClientPose {
  pos: Vec3;
  q: Quat;
  vel: Vec3;
  length: number;
  thrust: number;
}

/** Stable display name and accent hue from the anonymous id. The server is the authority. */
export function callsign(id: string): { name: string; hue: number } {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const u = h >>> 0;
  const name = `${ADJ[(u >>> 8) % ADJ.length]} ${NOUN[(u >>> 16) % NOUN.length]}`;
  return { name, hue: u % 360 };
}

export function pilotIdOk(id: unknown): id is string {
  return typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
}

function finiteVec(v: unknown, n: number, lim: number): number[] | null {
  if (!Array.isArray(v) || v.length !== n) return null;
  const out: number[] = [];
  for (const x of v) {
    const y = typeof x === "number" ? x : Number.NaN;
    if (!Number.isFinite(y) || Math.abs(y) > lim) return null;
    out.push(y);
  }
  return out;
}

function round(n: number, dp: number) {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/** Accept a pose from a browser, or a sign-off. Returns null when the body is unusable. */
export function readClientBody(body: unknown, now: number): { id: string; bye: true } | { id: string; wire: PilotWire } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!pilotIdOk(b.id)) return null;
  if (b.bye === true) return { id: b.id, bye: true };
  const pos = finiteVec(b.pos, 3, 1.5e8);
  const vel = finiteVec(b.vel, 3, 5e6);
  const q = finiteVec(b.q, 4, 2);
  const length = typeof b.length === "number" ? b.length : Number.NaN;
  const thrust = typeof b.thrust === "number" ? b.thrust : Number.NaN;
  if (!pos || !vel || !q) return null;
  const ql = Math.hypot(q[0], q[1], q[2], q[3]);
  if (ql < 0.5 || ql > 1.5) return null;
  if (!Number.isFinite(length) || length < 1 || length > 300_000) return null;
  if (!Number.isFinite(thrust) || thrust < 0 || thrust > 1.5) return null;
  const { name, hue } = callsign(b.id);
  const wire: PilotWire = {
    id: b.id,
    name,
    hue,
    seen: now,
    pos: [round(pos[0], 0), round(pos[1], 0), round(pos[2], 0)],
    q: [round(q[0] / ql, 4), round(q[1] / ql, 4), round(q[2] / ql, 4), round(q[3] / ql, 4)],
    vel: [round(vel[0], 1), round(vel[1], 1), round(vel[2], 1)],
    length: round(length, 0),
    thrust: Math.min(1, round(thrust, 2)),
  };
  return { id: b.id, wire };
}

export function parseWire(raw: string): PilotWire | null {
  try {
    const v = JSON.parse(raw) as PilotWire;
    if (!pilotIdOk(v?.id) || typeof v.seen !== "number" || !Array.isArray(v.pos)) return null;
    return v;
  } catch {
    return null;
  }
}

/** Insert or remove one pilot and drop anyone who timed out. `room` is mutated. */
export function mutateRoom(room: Map<string, string>, id: string, raw: string | null, now: number): PilotWire[] {
  if (raw === null) room.delete(id);
  else if (room.has(id) || room.size < PILOT_CAP) room.set(id, raw);
  const stale: string[] = [];
  const out: PilotWire[] = [];
  for (const [k, value] of room) {
    const wire = parseWire(value);
    if (!wire || now - wire.seen > PILOT_TTL_MS) {
      stale.push(k);
      continue;
    }
    if (k !== id) out.push(wire);
  }
  for (const k of stale) room.delete(k);
  return out;
}

/** Where a pilot should be drawn, coasting on their last velocity for a short time. */
export function predictPosition(p: PilotWire, now: number): Vec3 {
  const age = Math.min(PREDICT_MAX_S, Math.max(0, (now - p.seen) / 1000));
  return [p.pos[0] + p.vel[0] * age, p.pos[1] + p.vel[1] * age, p.pos[2] + p.vel[2] * age];
}

/** True when the Earth sits between the camera and the other ship. */
export function blockedByEarth(cam: Vec3, target: Vec3): boolean {
  const d = sub(target, cam);
  const L = len(d);
  if (L < 1) return false;
  const dir = scale(d, 1 / L);
  const t = -dot(cam, dir);
  if (t <= 0 || t >= L) return false;
  return len(add(cam, scale(dir, t))) < EARTH_OCCLUDE_R;
}
