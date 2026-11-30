import { qSlerp, type Quat, type Vec3 } from "@/engine/math3";
import { callsign, predictPosition, type PilotWire } from "./pose";
import { telemetry } from "@/stores/telemetry";

export interface RemoteDraw {
  id: string;
  name: string;
  hue: number;
  pos: Vec3;
  q: Quat;
  length: number;
  thrust: number;
}

interface Track {
  wire: PilotWire;
  pos: Vec3;
  q: Quat;
}

const SEND_MS = 280;

function hexId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function loadId(): string {
  const key = "ef-pilot";
  try {
    const have = sessionStorage.getItem(key);
    if (have && /^[a-f0-9]{32}$/.test(have)) return have;
    const id = hexId();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return hexId();
  }
}

/**
 * Posts this ship's pose while flying and keeps a smoothed copy of everyone else.
 * Rendering reads `sample()` every frame; the network runs on its own timer.
 */
export class PilotSync {
  readonly id = loadId();
  readonly self = callsign(this.id);
  private pose: { pos: Vec3; q: Quat; vel: Vec3; length: number; thrust: number } | null = null;
  private active = false;
  private joined = false;
  private stopped = false;
  private inflight = false;
  private timer = 0;
  private skew = 0;
  private tracks = new Map<string, Track>();
  private lastMs = 0;

  constructor() {
    telemetry.pilots.self = this.self.name;
  }

  start() {
    if (this.timer) return;
    const tick = () => void this.flush();
    this.timer = window.setInterval(tick, SEND_MS);
    window.addEventListener("pagehide", this.onHide);
  }

  /** Latest ship state. Called every simulation frame while flying. */
  offer(p: { pos: Vec3; q: Quat; vel: Vec3; length: number; thrust: number }) {
    this.active = true;
    this.pose = {
      pos: [p.pos[0], p.pos[1], p.pos[2]],
      q: [p.q[0], p.q[1], p.q[2], p.q[3]],
      vel: [p.vel[0], p.vel[1], p.vel[2]],
      length: p.length,
      thrust: p.thrust,
    };
  }

  /** Not flying: drop out of the room so the ship disappears for everyone else. */
  idle() {
    this.active = false;
    this.pose = null;
    telemetry.pilots.count = 0;
    telemetry.pilots.labels = 0;
    if (this.joined) {
      this.joined = false;
      this.tracks.clear();
      this.bye();
    }
  }

  /** Smoothed poses for the renderer. */
  sample(): RemoteDraw[] {
    const nowMs = performance.now();
    const dt = this.lastMs ? Math.min(0.1, (nowMs - this.lastMs) / 1000) : 0.016;
    this.lastMs = nowMs;
    const serverNow = Date.now() + this.skew;
    const k = 1 - Math.exp(-dt / 0.14);
    const out: RemoteDraw[] = [];
    for (const t of this.tracks.values()) {
      const target = predictPosition(t.wire, serverNow);
      t.pos = [
        t.pos[0] + (target[0] - t.pos[0]) * k,
        t.pos[1] + (target[1] - t.pos[1]) * k,
        t.pos[2] + (target[2] - t.pos[2]) * k,
      ];
      t.q = qSlerp(t.q, t.wire.q, k);
      out.push({
        id: t.wire.id,
        name: t.wire.name,
        hue: t.wire.hue,
        pos: t.pos,
        q: t.q,
        length: t.wire.length,
        thrust: t.wire.thrust,
      });
    }
    telemetry.pilots.count = out.length;
    return out;
  }

  stop() {
    this.stopped = true;
    window.clearInterval(this.timer);
    this.timer = 0;
    window.removeEventListener("pagehide", this.onHide);
    this.idle();
  }

  private onHide = () => {
    if (!this.joined) return;
    this.joined = false;
    this.bye();
  };

  private bye() {
    const body = JSON.stringify({ id: this.id, bye: true });
    try {
      if (navigator.sendBeacon("/api/pilots", new Blob([body], { type: "application/json" }))) return;
    } catch { /* fall through */ }
    void fetch("/api/pilots", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => undefined);
  }

  private async flush() {
    if (this.stopped || !this.active || !this.pose || this.inflight) return;
    const pose = this.pose;
    this.inflight = true;
    this.joined = true;
    try {
      const res = await fetch("/api/pilots", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: this.id, ...pose }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { now?: number; pilots?: PilotWire[] };
      if (typeof data.now === "number") this.skew = data.now - Date.now();
      if (this.active) this.ingest(Array.isArray(data.pilots) ? data.pilots : []);
    } catch {
      /* keep coasting on the last good room */
    } finally {
      this.inflight = false;
    }
  }

  private ingest(pilots: PilotWire[]) {
    const seen = new Set<string>();
    const serverNow = Date.now() + this.skew;
    for (const wire of pilots) {
      if (!wire || wire.id === this.id || !Array.isArray(wire.pos)) continue;
      seen.add(wire.id);
      const have = this.tracks.get(wire.id);
      if (have) {
        have.wire = wire;
      } else {
        const pos = predictPosition(wire, serverNow);
        this.tracks.set(wire.id, { wire, pos, q: [...wire.q] as Quat });
      }
    }
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id);
  }
}
