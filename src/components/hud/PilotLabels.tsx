"use client";

import { useEffect, useRef } from "react";
import { PILOT_LABEL_MAX, telemetry } from "@/stores/telemetry";

function fmtKm(km: number) {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString("en-US")} km`;
}

/** Name tags for other pilots, updated straight from telemetry so the sim loop never re-renders React. */
export function PilotLabels() {
  const els = useRef<Array<HTMLDivElement | null>>([]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const n = telemetry.pilots.labels;
      for (let i = 0; i < PILOT_LABEL_MAX; i++) {
        const el = els.current[i];
        if (!el) continue;
        if (i < n) {
          const L = telemetry.pilots.items[i];
          el.style.display = "block";
          const w = el.parentElement?.clientWidth ?? 1024;
          const flip = L.x > w - 220;
          el.style.transform = flip
            ? `translate(${Math.round(L.x - 12)}px, ${Math.round(L.y - 12)}px) translateX(-100%)`
            : `translate(${Math.round(L.x + 12)}px, ${Math.round(L.y - 12)}px)`;
          const text = `${L.name} · ${fmtKm(L.km)}`;
          if (el.dataset.t !== text) {
            el.dataset.t = text;
            el.textContent = text;
          }
        } else if (el.style.display !== "none") {
          el.style.display = "none";
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {Array.from({ length: PILOT_LABEL_MAX }, (_, i) => (
        <div
          key={i}
          ref={(el) => {
            els.current[i] = el;
          }}
          className="absolute left-0 top-0 whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.14em] text-cyan-100"
          style={{ display: "none", textShadow: "0 0 6px rgba(0,0,0,0.9), 0 0 2px rgba(0,0,0,0.9)" }}
        />
      ))}
    </div>
  );
}
