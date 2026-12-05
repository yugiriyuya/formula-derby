import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import type { Race } from '../race/Race';
import type { RaceHorse } from '../race/RaceHorse';

/** 作り込んだコースの施設を並べる道具（京都以外のコースで共通） */

/** 置いた物が占めるマス（スタンド・建物どうしが重ならないように） */
export class Occupancy {
  private readonly cells = new Set<number>();
  private key(x: number, z: number) {
    return Math.floor(x + 4096) * 8192 + Math.floor(z + 4096);
  }
  /** 中心 (cx, cz)・向き rot（ローカル +x の方向）・幅 w × 奥行き d の長方形のマス（pad だけ広げる） */
  private cellsOf(cx: number, cz: number, rot: number, w: number, d: number, pad: number) {
    const out: number[] = [];
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    for (let u = -w / 2 - pad; u <= w / 2 + pad; u += 0.9) {
      for (let v = -d / 2 - pad; v <= d / 2 + pad; v += 0.9) {
        out.push(this.key(cx + u * c + v * s, cz - u * s + v * c));
      }
    }
    return out;
  }
  free(cx: number, cz: number, rot: number, w: number, d: number, pad = 0.5) {
    return this.cellsOf(cx, cz, rot, w, d, pad).every((k) => !this.cells.has(k));
  }
  take(cx: number, cz: number, rot: number, w: number, d: number, pad = 0.5) {
    for (const k of this.cellsOf(cx, cz, rot, w, d, pad)) this.cells.add(k);
  }
}

/** 箱をまとめて描く（向き・傾き付き。足元ではなく中心で置く） */
export class Boxes {
  private readonly list: { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3; color: number }[] = [];
  add(x: number, y: number, z: number, w: number, h: number, d: number, rotY: number, color: number, tiltX = 0, tiltZ = 0) {
    this.list.push({
      p: new THREE.Vector3(x, y, z),
      q: new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, rotY, tiltZ, 'YXZ')),
      s: new THREE.Vector3(w, h, d),
      color,
    });
  }
  /** @param material 省略時は光を受ける白（色は 1 個ずつ）。夜の窓の明かりなどは MeshBasicMaterial */
  build(material: THREE.Material = new THREE.MeshLambertMaterial({ color: 0xffffff }), shadows = true): THREE.InstancedMesh | null {
    if (this.list.length === 0) return null;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, this.list.length);
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    this.list.forEach((b, i) => {
      mesh.setMatrixAt(i, m.compose(b.p, b.q, b.s));
      mesh.setColorAt(i, c.setHex(b.color));
    });
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    return mesh;
  }
}


// ---------------------------------------------------------------- 視線をふさぐ物の透かし（モナコ・スパ）

/** 建物の範囲（向き付きの箱）。中心 (x, z)・向き rot（ローカル +x の方向）・半分の幅 hw / 奥行き hd・高さ y0〜y1 */
export interface Obb {
  x: number;
  z: number;
  rot: number;
  hw: number;
  hd: number;
  y0: number;
  y1: number;
}

/** 線分 a→b が箱を通るか（箱のローカル座標に直して、3 軸のスラブで判定） */
export function segmentHitsObb(a: THREE.Vector3, b: THREE.Vector3, o: Obb): boolean {
  const c = Math.cos(o.rot);
  const s = Math.sin(o.rot);
  const local = (p: THREE.Vector3) => {
    const dx = p.x - o.x;
    const dz = p.z - o.z;
    return [dx * c - dz * s, p.y, dx * s + dz * c];
  };
  const pa = local(a);
  const pb = local(b);
  const lo = [-o.hw, o.y0, -o.hd];
  const hi = [o.hw, o.y1, o.hd];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 3; i++) {
    const d = pb[i] - pa[i];
    if (Math.abs(d) < 1e-9) {
      if (pa[i] < lo[i] || pa[i] > hi[i]) return false;
      continue;
    }
    let ta = (lo[i] - pa[i]) / d;
    let tb = (hi[i] - pa[i]) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * 透かせる建物 1 棟分（トンネルと同じ仕組み）：カメラから馬への視線が箱を通る間だけ半透明にし、影も落とさない
 */
export class FadeUnit {
  opacity = 1;
  private readonly materials: THREE.Material[] = [];
  /**
   * @param boxes 透かす判定の範囲（木 1 本・建物 1 棟ずつ）
   * @param bound boxes 全体を囲む範囲（あれば先にこれで判定して、遠い時は細かく調べない）
   */
  constructor(
    private readonly meshes: THREE.Mesh[],
    readonly boxes: Obb[],
    private readonly bound?: Obb,
  ) {
    for (const m of meshes) {
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (!this.materials.includes(mat)) this.materials.push(mat);
    }
  }
  /** 視線（a→b のどれか）が箱を通るか */
  blocks(segments: [THREE.Vector3, THREE.Vector3][]) {
    const bound = this.bound;
    return segments.some(([a, b]) => (!bound || segmentHitsObb(a, b, bound)) && this.boxes.some((o) => segmentHitsObb(a, b, o)));
  }
  step(target: number, dt: number) {
    let o = this.opacity + (target - this.opacity) * Math.min(1, dt * 8);
    if (Math.abs(target - o) < 0.01) o = target;
    this.set(o);
  }
  /** すぐにこの不透明度にする（大型スクリーンの中継映像を描く間だけ透かす時など） */
  set(o: number) {
    if (o === this.opacity) return;
    this.opacity = o;
    const fading = o < 0.99;
    for (const m of this.materials) {
      if (m.transparent !== fading) {
        m.transparent = fading;
        m.needsUpdate = true;
      }
      m.opacity = o;
      m.depthWrite = !fading;
    }
    for (const m of this.meshes) m.castShadow = o > 0.6;
  }
}

/** グループの中のメッシュを全部集める */
export const meshesOf = (...roots: THREE.Object3D[]) => {
  const out: THREE.Mesh[] = [];
  for (const r of roots) r.traverse((o) => (o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh));
  return out;
};


/** 置いた物全体を囲む範囲（ワールドの軸にそろえた箱。スタンドなど、形の込み入った物の透かしの判定に） */
export function obbOfObject(obj: THREE.Object3D, pad = 0.5): Obb {
  obj.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(obj);
  return {
    x: (b.min.x + b.max.x) / 2,
    z: (b.min.z + b.max.z) / 2,
    rot: 0,
    hw: (b.max.x - b.min.x) / 2 + pad,
    hd: (b.max.z - b.min.z) / 2 + pad,
    y0: b.min.y - pad,
    y1: b.max.y + pad,
  };
}

/** 範囲のリスト全体を囲む箱（FadeUnit の bound に） */
export function boundOf(list: readonly Obb[]): Obb {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const o of list) {
    const r = Math.hypot(o.hw, o.hd);
    x0 = Math.min(x0, o.x - r);
    x1 = Math.max(x1, o.x + r);
    z0 = Math.min(z0, o.z - r);
    z1 = Math.max(z1, o.z + r);
    y0 = Math.min(y0, o.y0);
    y1 = Math.max(y1, o.y1);
  }
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, rot: 0, hw: (x1 - x0) / 2, hd: (z1 - z0) / 2, y0, y1 };
}

/**
 * カメラから「見ている馬」と「その周り（前後 30m）の馬群の中心」への視線（透かしの判定に使う）。
 * レース中でなければ空
 */
export function sightLines(
  viewer: THREE.Vector3,
  race: Race,
  track: CourseTrack,
  topAt: (x: number, z: number) => number,
  live: boolean,
): [THREE.Vector3, THREE.Vector3][] {
  const focus = live ? race.focus : null;
  if (!focus || focus.retired) return [];
  const point = (h: RaceHorse) => {
    const p = track.frameAt(h.s, h.lateral).position;
    return new THREE.Vector3(p.x, topAt(p.x, p.z) + 1.6, p.z);
  };
  const eye = viewer.clone();
  const out: [THREE.Vector3, THREE.Vector3][] = [[eye, point(focus)]];
  const mpb = track.def.metersPerBlock;
  const pack = race.horses.filter((h) => h !== focus && !h.retired && !h.inPit && Math.abs(track.diff(h.s, focus.s)) < 30 / mpb);
  if (pack.length) {
    const c = new THREE.Vector3();
    for (const h of pack) c.add(point(h));
    out.push([eye, c.divideScalar(pack.length)]);
  }
  return out;
}
