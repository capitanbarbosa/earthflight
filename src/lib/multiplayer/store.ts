import { mutateRoom, type PilotWire } from "./pose";

/**
 * One shared room of live pilots.
 * Redis (Upstash REST) is what makes this work across Vercel instances.
 * Without those env vars, a single server process keeps the room in memory,
 * which is enough for local play and not enough for the hosted site.
 */
const KEY = "ef:pilots:v1";

type Mem = Map<string, string>;

function memoryRoom(): Mem {
  const g = globalThis as { __earthflightPilots?: Mem };
  if (!g.__earthflightPilots) g.__earthflightPilots = new Map();
  return g.__earthflightPilots;
}

function redisEnv(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ""), token };
}

export function relayMode(): "redis" | "local" {
  return redisEnv() ? "redis" : "local";
}

function pairs(result: unknown): Array<[string, string]> {
  if (Array.isArray(result)) {
    const out: Array<[string, string]> = [];
    for (let i = 0; i < result.length - 1; i += 2) out.push([String(result[i]), String(result[i + 1])]);
    return out;
  }
  if (result && typeof result === "object") return Object.entries(result as Record<string, unknown>).map(([k, v]) => [k, String(v)]);
  return [];
}

async function redisPipeline(commands: unknown[][]): Promise<unknown[]> {
  const env = redisEnv();
  if (!env) throw new Error("redis is not configured");
  const res = await fetch(`${env.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
    cache: "no-store",
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`redis HTTP ${res.status}`);
  const data = (await res.json()) as Array<{ result?: unknown }>;
  return data.map((row) => row?.result);
}

/** Publish this pilot (or remove them) and return everyone else still in the room. */
export async function publishPilot(id: string, raw: string | null, now: number): Promise<{ pilots: PilotWire[]; relay: "redis" | "local" }> {
  if (!redisEnv()) {
    const pilots = mutateRoom(memoryRoom(), id, raw, now);
    return { pilots, relay: "local" };
  }
  const write = raw === null ? ["HDEL", KEY, id] : ["HSET", KEY, id, raw];
  const results = await redisPipeline([write, ["HGETALL", KEY]]);
  const fetched = new Map(pairs(results[1]));
  const room: Mem = new Map(fetched);
  const pilots = mutateRoom(room, id, raw, now);
  const drop = [...fetched.keys()].filter((k) => !room.has(k));
  if (drop.length) await redisPipeline([["HDEL", KEY, ...drop]]);
  return { pilots, relay: "redis" };
}

export function wireJson(wire: PilotWire): string {
  return JSON.stringify(wire);
}
