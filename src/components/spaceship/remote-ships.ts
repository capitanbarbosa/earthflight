import * as THREE from "three";
import type { Vec3 } from "@/engine/math3";
import { len, sub } from "@/engine/math3";
import { blockedByEarth } from "@/lib/multiplayer/pose";
import type { RemoteDraw } from "@/lib/multiplayer/sync";
import { PILOT_LABEL_MAX, type PilotLabel } from "@/stores/telemetry";
import { createShipModel, type ShipModel } from "./ship-model";

const MAX_MODELS = 6;
/** Hide ships past this. Closer ones are the full mesh, held at a readable size. */
const POINT_RANGE_M = 12_000_000;

/** True size when the ship is already big; otherwise grow it until it reads on screen. */
function readableScale(trueScale: number, distScene: number, pxPerRad: number, minPx: number, maxBoostPx: number) {
  if (!(pxPerRad > 0)) return trueScale;
  const d = Math.max(distScene, 1e-3);
  const minScale = (minPx / pxPerRad) * d;
  const maxScale = (maxBoostPx / pxPerRad) * d;
  return Math.min(Math.max(trueScale, minScale), Math.max(trueScale, maxScale));
}

interface Slot {
  id: string;
  model: ShipModel;
  hue: number;
}

/**
 * Other players' ships, drawn in the same camera-relative ECEF frame as the local ship.
 * The mesh keeps a minimum size on screen so a distant ship stays recognizable.
 * Ships past the model cap are a point of light. Anything behind the Earth is hidden.
 */
export class RemoteShipLayer {
  private scene = new THREE.Scene();
  private sun = new THREE.DirectionalLight(0xfff2e0, 3.2);
  private fill = new THREE.HemisphereLight(0x6fa8ff, 0x0a0c12, 0.45);
  private slots: Slot[] = [];
  private points: THREE.Points;
  private pointGeo = new THREE.BufferGeometry();
  private posAttr: THREE.BufferAttribute;
  private colAttr: THREE.BufferAttribute;
  private tmp = new THREE.Vector3();
  private env: THREE.Texture;

  constructor(env: THREE.Texture) {
    this.env = env;
    const positions = new Float32Array(64 * 3);
    const colors = new Float32Array(64 * 3);
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.colAttr = new THREE.BufferAttribute(colors, 3);
    this.pointGeo.setAttribute("position", this.posAttr);
    this.pointGeo.setAttribute("color", this.colAttr);
    const mat = new THREE.PointsMaterial({
      size: 7,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.pointGeo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.scene.add(this.points, this.sun, this.fill);
    this.scene.add(this.sun.target);
  }

  render(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    frame: { camPos: Vec3; sunDir: Vec3; daylight: number; length: number; time: number; shipPos: Vec3 },
    pilots: RemoteDraw[],
  ): PilotLabel[] {
    const L = Math.max(frame.length, 1e-3);
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    const fovY = (camera.fov * Math.PI) / 180;
    const pxPerRad = h / (2 * Math.tan(fovY / 2));
    const shortSide = Math.max(1, Math.min(w, h));
    const minPx = shortSide * 0.16;
    const maxBoostPx = shortSide * 0.28;
    const used = new Set<string>();
    let far = 80;
    let pointCount = 0;
    const labels: PilotLabel[] = [];
    const ranked: Array<{ p: RemoteDraw; dist: number; rel: Vec3; scale: number }> = [];

    for (const p of pilots) {
      if (blockedByEarth(frame.camPos, p.pos)) continue;
      const rel: Vec3 = [p.pos[0] - frame.camPos[0], p.pos[1] - frame.camPos[1], p.pos[2] - frame.camPos[2]];
      const dist = Math.hypot(rel[0], rel[1], rel[2]);
      if (dist > POINT_RANGE_M || dist < 1) continue;
      const scale = readableScale(Math.max(p.length / L, 1e-4), dist / L, pxPerRad, minPx, maxBoostPx);
      ranked.push({ p, dist, rel, scale });
      far = Math.max(far, dist / L + scale);
    }
    ranked.sort((a, b) => a.dist - b.dist);

    const prevNear = camera.near;
    const prevFar = camera.far;
    camera.near = 0.05;
    camera.far = Math.min(far * 1.2, 5e6);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const pos = this.posAttr.array as Float32Array;
    const col = this.colAttr.array as Float32Array;
    const color = new THREE.Color();
    let modelsLeft = MAX_MODELS;

    for (const item of ranked) {
      const { p, rel } = item;
      const sx = rel[0] / L;
      const sy = rel[1] / L;
      const sz = rel[2] / L;
      if (modelsLeft > 0) {
        modelsLeft--;
        const slot = this.slotFor(p);
        used.add(p.id);
        slot.model.group.visible = true;
        slot.model.group.position.set(sx, sy, sz);
        slot.model.group.quaternion.set(p.q[0], p.q[1], p.q[2], p.q[3]);
        slot.model.group.scale.setScalar(item.scale);
        slot.model.update(frame.time, p.thrust, 0);
      } else if (pointCount < 64) {
        const o = pointCount * 3;
        pos[o] = sx;
        pos[o + 1] = sy;
        pos[o + 2] = sz;
        color.setHSL(p.hue / 360, 0.85, 0.62);
        col[o] = color.r;
        col[o + 1] = color.g;
        col[o + 2] = color.b;
        pointCount++;
      }
      if (labels.length < PILOT_LABEL_MAX) {
        this.tmp.set(sx, sy, sz);
        const ndc = this.tmp.project(camera);
        if (ndc.z < 1 && Math.abs(ndc.x) < 1.08 && Math.abs(ndc.y) < 1.08) {
          labels.push({
            x: (ndc.x * 0.5 + 0.5) * w,
            y: (0.5 - ndc.y * 0.5) * h,
            name: p.name,
            km: len(sub(p.pos, frame.shipPos)) / 1000,
          });
        }
      }
    }

    for (const slot of this.slots) if (!used.has(slot.id)) slot.model.group.visible = false;
    this.pointGeo.setDrawRange(0, pointCount);
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    this.points.visible = pointCount > 0;
    (this.points.material as THREE.PointsMaterial).size = 14 * Math.min(renderer.getPixelRatio(), 2);

    this.sun.position.set(frame.sunDir[0] * 10, frame.sunDir[1] * 10, frame.sunDir[2] * 10);
    this.sun.target.position.set(0, 0, 0);
    this.sun.intensity = 0.35 + 3.0 * frame.daylight;
    this.fill.intensity = 0.22 + 0.4 * frame.daylight;

    renderer.render(this.scene, camera);
    camera.near = prevNear;
    camera.far = prevFar;
    camera.updateProjectionMatrix();
    return labels;
  }

  private slotFor(p: RemoteDraw): Slot {
    let slot = this.slots.find((s) => s.id === p.id);
    if (slot) return slot;
    const free = this.slots.find((s) => !s.model.group.visible && s.id === "");
    if (free) {
      free.id = p.id;
      free.hue = p.hue;
      this.tint(free.model, p.hue);
      return free;
    }
    if (this.slots.length >= MAX_MODELS) {
      const reuse = this.slots.find((s) => !s.model.group.visible) ?? this.slots[0];
      reuse.id = p.id;
      reuse.hue = p.hue;
      this.tint(reuse.model, p.hue);
      return reuse;
    }
    const model = createShipModel(this.env, { lights: false });
    this.tint(model, p.hue);
    this.scene.add(model.group);
    slot = { id: p.id, model, hue: p.hue };
    this.slots.push(slot);
    return slot;
  }

  private tint(model: ShipModel, hue: number) {
    const color = new THREE.Color().setHSL(hue / 360, 0.8, 0.55);
    model.group.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!mat?.emissive) return;
      if (mat.userData.pilotAccent || mat.emissive.getHex() === 0x22d3ee) {
        mat.userData.pilotAccent = true;
        mat.emissive.copy(color);
      }
    });
  }

  dispose() {
    for (const s of this.slots) s.model.dispose();
    this.slots = [];
    this.pointGeo.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}
