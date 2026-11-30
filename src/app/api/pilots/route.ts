import { NextResponse } from "next/server";
import { readClientBody } from "@/lib/multiplayer/pose";
import { publishPilot, relayMode, wireJson } from "@/lib/multiplayer/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store" };

/** Live presence. Each flying client posts its pose a few times a second and receives every other pilot. */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400, headers });
  }
  const now = Date.now();
  const parsed = readClientBody(body, now);
  if (!parsed) return NextResponse.json({ error: "bad pose" }, { status: 400, headers });
  try {
    const raw = "wire" in parsed ? wireJson(parsed.wire) : null;
    const { pilots, relay } = await publishPilot(parsed.id, raw, now);
    return NextResponse.json({ now, relay, pilots }, { headers });
  } catch (e) {
    console.warn("[pilots]", (e as Error).message);
    return NextResponse.json({ error: "relay unavailable", relay: relayMode() }, { status: 503, headers });
  }
}
