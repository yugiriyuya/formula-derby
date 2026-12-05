import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import type { RaceHorse } from '../race/RaceHorse';
import { facingGroup, TurfVisionScreen } from './turfVision';
import type { Venue, VenueLayout } from './venue';
import { Boxes, Occupancy } from './venueKit';
import { seededRandom } from './spectators';
import { rippleNormalMap } from './kyoto';

/**
 * モナコ市街地の作り込み（モナコのときだけ置く）。
 *  - 地面は舗装の街。コースの内側の大半は港（ハーバー）、トンネル〜港の外側は海。どちらも地面を描かず、下に水面を張る
 *    （ワールド＝コース全体を囲む四角形の外は描かない）
 *  - 海沿いのトンネル（屋根・壁・照明）。トンネルの中の馬を外から見るカメラ（中継俯瞰など）では屋根・壁を半透明にする
 *  - ホームストレートの内側、ピットの裏の建物の壁面に大型スクリーン（スタンドの方を向く）
 *  - 地中海風の建物（クリーム・ピーチ・パステル・オークル、瓦屋根・バルコニー）、カジノ、トンネルの上手のホテル、
 *    港のポンツーンとヨット、ヤシの並木
 * 建物の高さは、コースからの距離に応じて抑える（中継俯瞰のカメラ：コースから約 60m・高さ約 40m の視線をふさがない）
 */

type TopAt = (x: number, z: number) => number;

export const MONACO_COURSE_ID = 'monaco';

/** 区間（m）。コースの定義（circuits.ts の MONACO）に合わせる */
const ZONE = {
  /** ホームストレート（アントニー・ノーグの出口〜ゴール板の先） */
  home: [1300, 60],
  /** サン・デボーテ〜カジノ〜ヘアピン〜ポルティエ（丘の上の街） */
  hill: [60, 545],
  /** トンネル */
  tunnel: [560, 735],
  /** コースの外側が海になる所（トンネル〜シケイン〜港〜プール） */
  sea: [520, 960],
  /** 中継俯瞰などのカメラと馬の間に入ったら透かす建物の区間（アントニー・ノーグの手前〜ホームストレート〜サン・デボーテ） */
  homeFade: [1240, 150],
};
/** ワールドの余白（コースの外側の街。ブロック） */
const MARGIN = 46;
/** 港の岸壁：内側の地面を残す幅（中心線から、ブロック） */
const QUAY = 13;
/** スクリーンを貼る建物の正面（中心線から内側へ。中継俯瞰のカメラ＝内側約 48 ブロックより奥） */
const SCREEN_BUILDING = { front: 54, depth: 16, width: 100, height: 38 };
const SCREEN = { width: 72, height: 17, bottom: 9 };
/** トンネルの高さ（路面から屋根の下まで、ブロック） */
const TUNNEL_H = 6;
/** 水面の高さ（地面を描かない所の下に見える） */
const WATER_Y = -0.6;
/** 鳥瞰カメラのおよその高さ（外周の建物の屋上がコースにかぶらないように） */
const TOPDOWN_HEIGHT = 300;

const lambert = (color: number) => new THREE.MeshLambertMaterial({ color });

/** 区間の判定と、内側の地面を残す幅 */
function zones(track: CourseTrack) {
  const mpb = track.def.metersPerBlock;
  const st = track.def.stands;
  const inRange = (s: number, [a, b]: number[]) => {
    const m = track.wrap(s) * mpb;
    return a <= b ? m >= a && m <= b : m >= a || m <= b;
  };
  /** 内側に地面を残す所（中心線からの横位置。これより内側＝港） */
  const landInside = (s: number) => {
    if (inRange(s, ZONE.hill)) return Infinity;
    if (inRange(s, ZONE.home)) return Math.abs(track.diff(s, st.centerS)) < SCREEN_BUILDING.width / 2 + 14 ? SCREEN_BUILDING.front + SCREEN_BUILDING.depth + 4 : 46;
    if (inRange(s, ZONE.tunnel)) return track.halfWidthAt(s) + 32;
    return track.halfWidthAt(s) + QUAY;
  };
  const isHarbor = (s: number, lateral: number, x: number, z: number) => lateral > landInside(s) && track.insideLoop(x, z);
  const isSea = (s: number, lateral: number, x: number, z: number) =>
    inRange(s, ZONE.sea) && lateral < -(track.halfWidthAt(s) + 7) && !track.insideLoop(x, z);
  return { inRange, landInside, isHarbor, isSea };
}

export function monacoLayout(track: CourseTrack): VenueLayout {
  const z = zones(track);
  return {
    margin: MARGIN,
    footprint: [],
    paved: true,
    keep: (s, lateral, x, zz) => !z.isHarbor(s, lateral, x, zz) && !z.isSea(s, lateral, x, zz),
  };
}

// ---------------------------------------------------------------- トンネル

interface Tunnel {
  group: THREE.Group;
  /** s がトンネルの中か（前後 pad ブロックの余裕つき） */
  contains(s: number, pad?: number): boolean;
  /** カメラがトンネルの中（屋根の下）にいるか */
  cameraInside(p: THREE.Vector3): boolean;
  /** 屋根・壁の不透明度（1 = 不透明） */
  setOpacity(o: number): void;
  opacity: number;
  /** 一緒に透かす物（トンネルの上のホテル） */
  addFading(meshes: THREE.Mesh[]): void;
}

function buildTunnel(track: CourseTrack, topAt: TopAt): Tunnel {
  const mpb = track.def.metersPerBlock;
  const s0 = ZONE.tunnel[0] / mpb;
  const s1 = ZONE.tunnel[1] / mpb;
  const walls = new Boxes();
  const roof = new Boxes();
  const lamps = new Boxes();
  const STEP = 1.5;
  for (let s = s0; s <= s1; s += STEP) {
    const f = track.frameAt(s, 0);
    const rot = Math.atan2(-f.dir.z, f.dir.x);
    const rail = track.railLateralAt(s);
    const y = topAt(f.position.x, f.position.z);
    const portal = s - s0 < 2 || s1 - s < 2;
    for (const side of [-1, 1]) {
      const p = track.frameAt(s, side * (rail + 1.1)).position;
      // 海側（外）の壁には窓（柱の間をあける）。入口・出口は厚い石の門
      const open = side === -1 && !portal && Math.floor(s / 6) % 2 === 1;
      walls.add(p.x, y + (open ? TUNNEL_H - 1.2 : TUNNEL_H / 2), p.z, STEP + 0.05, open ? 2.4 : TUNNEL_H, portal ? 2.2 : 1, rot, portal ? 0xd8cdb4 : 0xc9bfa8);
    }
    roof.add(f.position.x, y + TUNNEL_H + 0.45, f.position.z, STEP + 0.05, 0.9, 2 * (rail + 1.6), rot, portal ? 0xd8cdb4 : 0xb7ad97);
    // 天井の照明（オレンジ色のナトリウム灯）
    if (Math.round(s / STEP) % 4 === 0) lamps.add(f.position.x, y + TUNNEL_H - 0.1, f.position.z, 0.6, 0.15, 1.6, rot, 0xffb347);
  }
  const wallMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: false });
  const roofMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: false });
  const group = new THREE.Group();
  group.name = 'monaco-tunnel';
  const meshes = [walls.build(wallMat), roof.build(roofMat)].filter((m): m is THREE.InstancedMesh => m !== null);
  for (const m of meshes) group.add(m);
  const lampMesh = lamps.build(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true }), false);
  if (lampMesh) group.add(lampMesh);
  const mats: THREE.Material[] = [wallMat, roofMat];
  const fadeMeshes: THREE.Mesh[] = [...meshes];

  const tunnel: Tunnel = {
    group,
    opacity: 1,
    contains(s, pad = 0) {
      const d0 = track.diff(s, s0);
      const d1 = track.diff(s, s1);
      return d0 >= -pad && d1 <= pad;
    },
    cameraInside(p) {
      const pr = track.project(p.x, p.z);
      if (!tunnel.contains(pr.s, 1)) return false;
      const f = track.frameAt(pr.s, 0);
      return Math.abs(pr.lateral) < track.railLateralAt(pr.s) + 1 && p.y < topAt(f.position.x, f.position.z) + TUNNEL_H;
    },
    setOpacity(o) {
      if (Math.abs(o - tunnel.opacity) < 0.001) return;
      tunnel.opacity = o;
      const fading = o < 0.99;
      for (const m of mats) {
        if (m.transparent !== fading) {
          m.transparent = fading;
          m.needsUpdate = true;
        }
        m.opacity = o;
        m.depthWrite = !fading;
      }
      if (lampMesh) (lampMesh.material as THREE.MeshBasicMaterial).opacity = o;
      // 半透明の間は影も落とさない（トンネルの中の馬が暗くならないように）
      for (const m of fadeMeshes) m.castShadow = o > 0.6;
    },
    addFading(list) {
      for (const m of list) {
        fadeMeshes.push(m);
        const mat = m.material as THREE.Material;
        if (!mats.includes(mat)) mats.push(mat);
      }
    },
  };
  return tunnel;
}

// ---------------------------------------------------------------- 建物

const WALLS = [0xf3e6c8, 0xf2c9a5, 0xeab8b0, 0xe2b86b, 0xf6f2ea, 0xe9a07e, 0xf1dc9a, 0xd99a74, 0xf4d8c0, 0xe8cfa8];
const ROOF_TILE = [0xb5532e, 0xa4442b, 0xc0623a];
const SHUTTER = [0x4f7f5a, 0x3f6f8f, 0x33424f];
const shade = (c: number, k: number) => new THREE.Color(c).multiplyScalar(k).getHex();

/** ヤシの木 */
function palm(b: Boxes, leaves: Boxes, x: number, y: number, z: number, k: number, rand: () => number) {
  const h = (6 + rand() * 2) * k;
  b.add(x, y + h / 2, z, 0.5 * k, h, 0.5 * k, 0, 0x8a7356);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + rand();
    leaves.add(x + Math.cos(a) * 1.4 * k, y + h - 0.2, z - Math.sin(a) * 1.4 * k, 3.2 * k, 0.25, 0.9 * k, a, i % 2 ? 0x3f8f3a : 0x4fa04a, 0, -0.35);
  }
}

// ---------------------------------------------------------------- 視線をふさぐ建物の透かし

/** 建物の範囲（向き付きの箱）。中心 (x, z)・向き rot（ローカル +x の方向）・半分の幅 hw / 奥行き hd・高さ y0〜y1 */
interface Obb {
  x: number;
  z: number;
  rot: number;
  hw: number;
  hd: number;
  y0: number;
  y1: number;
}

/** 線分 a→b が箱を通るか（箱のローカル座標に直して、3 軸のスラブで判定） */
function segmentHitsObb(a: THREE.Vector3, b: THREE.Vector3, o: Obb): boolean {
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
class FadeUnit {
  opacity = 1;
  private readonly materials: THREE.Material[] = [];
  constructor(
    private readonly meshes: THREE.Mesh[],
    readonly boxes: Obb[],
  ) {
    for (const m of meshes) {
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (!this.materials.includes(mat)) this.materials.push(mat);
    }
  }
  /** 視線（a→b のどれか）が箱を通るか */
  blocks(segments: [THREE.Vector3, THREE.Vector3][]) {
    return segments.some(([a, b]) => this.boxes.some((o) => segmentHitsObb(a, b, o)));
  }
  step(target: number, dt: number) {
    let o = this.opacity + (target - this.opacity) * Math.min(1, dt * 8);
    if (Math.abs(target - o) < 0.01) o = target;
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
const meshesOf = (...roots: THREE.Object3D[]) => {
  const out: THREE.Mesh[] = [];
  for (const r of roots) r.traverse((o) => (o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh));
  return out;
};

function buildTown(
  track: CourseTrack,
  topAt: TopAt,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  occ: Occupancy,
  z: ReturnType<typeof zones>,
): { group: THREE.Group; faders: FadeUnit[] } {
  const st = track.def.stands;
  const rand = seededRandom(377);
  const parts = new Boxes();
  /** ホームストレート周りの建物は 1 棟ずつ別のメッシュにして、視線をふさぐ時に透かす */
  const homeBuildings: { boxes: Boxes; obb: Obb }[] = [];
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
  const ext = track.extent();
  const cx = (ext.minX + ext.maxX) / 2;
  const cz = (ext.minZ + ext.maxZ) / 2;

  /** 置いてよい地面か：描く地面（港・海でない）で、ピット・スタンド・スクリーンの建物の近くでない */
  const landOk = (x: number, zz: number) => {
    const p = track.project(x, zz);
    if (z.isHarbor(p.s, p.lateral, x, zz) || z.isSea(p.s, p.lateral, x, zz)) return null;
    // ホームストレートの外側（メインスタンドとその裏）と内側（ピット・厩舎・スクリーンの建物）
    if (z.inRange(p.s, ZONE.home)) {
      if (p.lateral > 0 && p.lateral < z.landInside(p.s) + 2) return null;
      if (p.lateral < 0 && Math.abs(track.diff(p.s, st.centerS)) < st.length / 2 + 12 && -p.lateral < st.offset + 36) return null;
      if (Math.abs(track.diff(p.s, track.def.finishS)) < 26 && p.lateral < 0 && -p.lateral < track.halfWidthAt(p.s) + 26) return null;
    }
    return p;
  };

  /** 建物 1 棟（ローカル +z がコース側）。高さ h は呼ぶ側で抑えておく */
  const building = (x: number, zz: number, rot: number, base: number, w: number, d: number, h: number, fadeable: boolean) => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const list = fadeable ? new Boxes() : parts;
    // 屋根・バルコニーのはみ出しも含めた範囲
    if (fadeable) homeBuildings.push({ boxes: list, obb: { x, z: zz, rot, hw: w / 2 + 0.6, hd: d / 2 + 1, y0: base - 1, y1: base + h + 3.5 } });
    const at = (ox: number, oy: number, oz: number, bw: number, bh: number, bd: number, color: number, tiltX = 0) =>
      list.add(x + ox * c + oz * s, base + oy + bh / 2, zz - ox * s + oz * c, bw, bh, bd, rot, color, tiltX);
    const wall = pick(WALLS);
    at(0, 0, 0, w, h, d, wall);
    const floorH = 3;
    const shutter = pick(SHUTTER);
    // 階ごとの窓（よろい戸の色の帯）と、コース側の白いバルコニー
    for (let y = 1.1; y < h - 1.4; y += floorH) {
      at(0, y, 0, w + 0.15, 1.2, d + 0.15, y < 2 ? shade(wall, 0.6) : shutter);
      if (y > 2 && rand() < 0.8) at(0, y - 0.35, d / 2 + 0.35, w * 0.86, 0.22, 0.7, 0xf8f6f0);
    }
    // 窓の間の壁（縦の帯）
    for (let u = -w / 2 + 1.6; u < w / 2 - 0.8; u += 2.6) at(u, 0.9, 0, 0.7, h - 0.9, d + 0.3, wall);
    for (let v = -d / 2 + 1.6; v < d / 2 - 0.8; v += 2.6) at(0, 0.9, v, w + 0.3, h - 0.9, 0.7, wall);
    if (h < 16 && rand() < 0.75) {
      // 低い建物は瓦の切妻屋根
      const tile = pick(ROOF_TILE);
      const pitch = 0.4;
      const slab = d / 2 / Math.cos(pitch) + 0.5;
      const rise = (Math.tan(pitch) * d) / 4;
      for (const side of [-1, 1]) at(0, h + rise - 0.2, (side * d) / 4, w + 0.8, 0.3, slab, tile, side * pitch);
    } else {
      // 高い建物は屋上テラス（白い縁・パラソル代わりの小屋）
      at(0, h, 0, w + 0.4, 0.6, d + 0.4, 0xf6f2ea);
      if (rand() < 0.6) at(w * 0.2, h + 0.6, -d * 0.15, w * 0.3, 2.2, d * 0.3, pick(ROOF_TILE));
    }
  };

  for (let tries = 0; tries < 9000; tries++) {
    const x = bounds.minX + 4 + rand() * (bounds.maxX - bounds.minX - 8);
    const zz = bounds.minZ + 4 + rand() * (bounds.maxZ - bounds.minZ - 8);
    const p0 = landOk(x, zz);
    if (!p0) continue;
    const f = track.frameAt(p0.s, 0);
    // コースに沿った向き（ローカル +z がコースの方）
    // facingGroup と同じ向き（ローカル +z = コースの内側）。コースの内側にある建物は半回転して、正面（+z）をコースへ
    const rot = Math.atan2(-f.dir.z, f.dir.x) + (track.side === 1 ? 0 : Math.PI) + (p0.lateral > 0 ? Math.PI : 0);
    const w = 7 + rand() * 9;
    const d = 7 + rand() * 6;
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    let ok = true;
    let base = Infinity;
    let edge = Infinity;
    for (const [u, v] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      const px = x + u * w * c + v * d * sn;
      const pz = zz - u * w * sn + v * d * c;
      if (px < bounds.minX + 1 || px > bounds.maxX - 1 || pz < bounds.minZ + 1 || pz > bounds.maxZ - 1) {
        ok = false;
        break;
      }
      const p = landOk(px, pz);
      if (!p) {
        ok = false;
        break;
      }
      const e = Math.abs(p.lateral) - track.halfWidthAt(p.s);
      if (e < 6) {
        ok = false;
        break;
      }
      edge = Math.min(edge, e);
      base = Math.min(base, topAt(px, pz));
    }
    if (!ok || !occ.free(x, zz, rot, w, d, 1)) continue;
    // 高さ：コースから離れるほど高く（丘に重なる街並み）。中継俯瞰・鳥瞰のカメラの視線をふさがない高さまで
    const r = Math.hypot(x - cx, zz - cz);
    // コースの内側（中継俯瞰のカメラ側）は、カメラから馬への視線より十分低く。外側（馬の向こう＝背景）は高層も建てる
    const camCap = p0.lateral > 0 ? 0.45 * (edge + 7) : 48;
    const cap = Math.min(camCap, ((edge - 6) * TOPDOWN_HEIGHT) / Math.max(1, r));
    const want = 9 + rand() * 30 * Math.min(1, edge / 30);
    const h = Math.floor(Math.min(want, cap) / 3) * 3 + 0.5;
    if (h < 6) continue;
    occ.take(x, zz, rot, w, d, 1);
    building(x, zz, rot, base - 0.2, w, d, h, z.inRange(p0.s, ZONE.homeFade));
  }
  const g = new THREE.Group();
  g.name = 'monaco-town';
  const m = parts.build();
  if (m) g.add(m);
  const faders: FadeUnit[] = [];
  for (const hb of homeBuildings) {
    // 1 棟ずつ自分のマテリアル（透かす時に、ほかの建物まで透けないように）
    const mesh = hb.boxes.build(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    if (!mesh) continue;
    g.add(mesh);
    faders.push(new FadeUnit([mesh], [hb.obb]));
  }
  return { group: g, faders };
}

/** カジノ（カジノのコーナーの外側）：中央のドームと両脇の塔、緑青の屋根 */
function buildCasino(track: CourseTrack, topAt: TopAt, occ: Occupancy): THREE.Group {
  const mpb = track.def.metersPerBlock;
  const s = 290 / mpb;
  const lateral = -(track.halfWidthAt(s) + 22);
  const f = track.frameAt(s, lateral);
  const g = facingGroup(track, s, lateral, topAt(f.position.x, f.position.z));
  g.name = 'monaco-casino';
  // facingGroup：ローカル -z = 外側。コースは +z 側
  const stone = lambert(0xf1e3c4);
  const copper = lambert(0x6f9f8a);
  const dark = lambert(0x3b3a36);
  const add = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, zz: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y + h / 2, zz);
    b.castShadow = true;
    b.receiveShadow = true;
    g.add(b);
    return b;
  };
  add(34, 8, 16, stone, 0, 0, 0);
  for (let x = -14; x <= 14; x += 4) add(1.6, 4, 0.3, dark, x, 1.5, 8.05); // アーチの窓
  add(36, 0.8, 18, stone, 0, 8, 0);
  for (const x of [-15, 15]) {
    add(6, 12, 6, stone, x, 0, 5);
    add(4.6, 2.4, 4.6, copper, x, 12, 5);
    add(2.4, 2, 2.4, copper, x, 14.4, 5);
  }
  // 中央のドーム（段々の緑青）
  add(10, 2.6, 8, copper, 0, 8.8, 1);
  add(7, 2.2, 6, copper, 0, 11.4, 1);
  add(4, 1.8, 3.5, copper, 0, 13.6, 1);
  add(0.4, 2.4, 0.4, lambert(0xd8b94a), 0, 15.4, 1);
  // 正面の庭（緑の植え込み）
  add(22, 0.6, 6, lambert(0x4f8f3a), 0, 0, 12);
  occ.take(f.position.x, f.position.z, Math.atan2(-f.dir.z, f.dir.x), 42, 32, 2);
  return g;
}

/**
 * トンネルの上に建つホテル（本物のモナコのように、トンネルはホテルの下をくぐる）：横に長い 4 階建て、海側にバルコニー。
 * トンネルと一緒に透かすので、トンネルの中の馬を外から見ても隠れない
 */
function buildHotel(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; meshes: THREE.Mesh[] } {
  const mpb = track.def.metersPerBlock;
  const s = (ZONE.tunnel[0] + ZONE.tunnel[1]) / 2 / mpb;
  const lateral = 4;
  const f = track.frameAt(s, lateral);
  const c = track.frameAt(s, 0).position;
  const g = facingGroup(track, s, lateral, topAt(c.x, c.z) + TUNNEL_H + 0.9);
  g.name = 'monaco-hotel';
  const W = 60;
  const D = 24;
  const H = 12;
  const wall = lambert(0xf6f2ea);
  const glass = lambert(0x33424f);
  const white = lambert(0xffffff);
  const meshes: THREE.Mesh[] = [];
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, zz: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y + h / 2, zz);
    b.castShadow = true;
    b.receiveShadow = true;
    g.add(b);
    meshes.push(b);
  };
  // facingGroup：ローカル -z = 外側（海側）
  box(W, H, D, wall, 0, 0, 0);
  for (let y = 1.2; y < H - 1; y += 3) {
    box(W + 0.2, 1.3, D + 0.2, glass, 0, y, 0);
    box(W * 0.95, 0.25, 1.2, white, 0, y - 0.3, -D / 2 - 0.6);
  }
  box(W + 1, 0.8, D + 1, lambert(0xd8cdb4), 0, H, 0);
  occ.take(f.position.x, f.position.z, Math.atan2(-f.dir.z, f.dir.x), W + 4, D + 6, 1);
  return { group: g, meshes };
}

/** スクリーンを貼る建物（ホームストレートの内側、ピットの裏）。正面はスタンド（外側）の方 */
function buildScreenBuilding(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; obb: Obb } {
  const st = track.def.stands;
  const { front, depth: D, width: W, height: H } = SCREEN_BUILDING;
  const lateral = front + D / 2;
  const f = track.frameAt(st.centerS, lateral);
  const g = facingGroup(track, st.centerS, lateral, topAt(f.position.x, f.position.z));
  g.name = 'monaco-screen-building';
  const wall = lambert(0xf2d9b8);
  const glass = lambert(0x33424f);
  const trim = lambert(0xf8f6f0);
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, zz: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y + h / 2, zz);
    b.castShadow = true;
    b.receiveShadow = true;
    g.add(b);
  };
  box(W, H, D, wall, 0, 0, 0);
  const screenTop = SCREEN.bottom + SCREEN.height + 2;
  const sideW = (W - SCREEN.width - 4) / 2;
  for (let y = 1.2; y < H - 1.4; y += 3) {
    if (y > SCREEN.bottom - 2 && y < screenTop) {
      // スクリーンの左右だけ窓（正面）と、側面・裏面
      for (const sx of [-1, 1]) box(sideW, 1.3, 0.3, glass, sx * (W / 2 - sideW / 2), y, -D / 2 - 0.1);
      box(W + 0.2, 1.3, D - 0.4, glass, 0, y, 0.3);
    } else box(W + 0.2, 1.3, D + 0.2, glass, 0, y, 0);
  }
  // 1 階のアーケード（列柱）と屋上
  for (let x = -W / 2 + 3; x <= W / 2 - 3; x += 6) box(1, 5, 1, trim, x, 0, -D / 2 - 2.5);
  box(W, 0.6, 3.2, trim, 0, 5, -D / 2 - 1.6);
  box(W + 1, 1, D + 1, trim, 0, H, 0);
  occ.take(f.position.x, f.position.z, Math.atan2(-f.dir.z, f.dir.x), W + 6, D + 10, 1);
  // 透かしの判定用の範囲（正面のアーケードと、壁に貼ったスクリーンも含める）
  const obb: Obb = { x: f.position.x, z: f.position.z, rot: g.rotation.y, hw: W / 2 + 1, hd: D / 2 + 4.5, y0: g.position.y - 1, y1: g.position.y + H + 2 };
  return { group: g, obb };
}

// ---------------------------------------------------------------- 港（ポンツーン・ヨット）とヤシの並木

function buildHarbor(
  track: CourseTrack,
  topAt: TopAt,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  z: ReturnType<typeof zones>,
): { group: THREE.Group; faders: FadeUnit[] } {
  const rand = seededRandom(911);
  const g = new THREE.Group();
  g.name = 'monaco-harbor';
  const faders: FadeUnit[] = [];
  const solid = new Boxes();
  const leaves = new Boxes();
  const water = (x: number, zz: number) => {
    const p = track.project(x, zz);
    return z.isHarbor(p.s, p.lateral, x, zz) || z.isSea(p.s, p.lateral, x, zz);
  };
  const harbor = (x: number, zz: number) => {
    const p = track.project(x, zz);
    return z.isHarbor(p.s, p.lateral, x, zz);
  };
  // 岸（水面に接する地面）と、港の中心
  const shore: { x: number; z: number; harbor: boolean }[] = [];
  let hx = 0;
  let hz = 0;
  let hn = 0;
  for (let x = Math.floor(bounds.minX) + 1; x < bounds.maxX - 1; x += 2) {
    for (let zz = Math.floor(bounds.minZ) + 1; zz < bounds.maxZ - 1; zz += 2) {
      const w = water(x, zz);
      if (w && harbor(x, zz)) {
        hx += x;
        hz += zz;
        hn++;
      }
      if (w) continue;
      for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
        if (water(x + dx, zz + dz)) {
          shore.push({ x, z: zz, harbor: harbor(x + dx, zz + dz) });
          break;
        }
      }
    }
  }
  const boat = (x: number, zz: number, rot: number, len: number) => {
    const wid = len * 0.32;
    solid.add(x, WATER_Y + 0.45, zz, len, 0.9, wid, rot, 0xf8f8f8);
    solid.add(x, WATER_Y + 0.95, zz, len * 0.95, 0.15, wid * 0.95, rot, 0x2f5f8f); // 喫水線の帯
    solid.add(x - Math.cos(rot) * len * 0.05, WATER_Y + 1.35, zz + Math.sin(rot) * len * 0.05, len * 0.45, 0.8, wid * 0.7, rot, rand() < 0.5 ? 0xf2efe6 : 0xdfe8f0);
    if (rand() < 0.4) solid.add(x, WATER_Y + 1 + len * 0.6, zz, 0.15, len * 1.2, 0.15, rot, 0xe8e8e8); // マスト
  };
  // 港：岸から港の中心へ向かうポンツーン（桟橋）と、その両側に並ぶヨット
  if (hn > 0) {
    const cx = hx / hn;
    const cz = hz / hn;
    let last = { x: Infinity, z: Infinity };
    for (const p of shore) {
      if (!p.harbor || Math.hypot(p.x - last.x, p.z - last.z) < 16 || rand() < 0.4) continue;
      const dx = cx - p.x;
      const dz = cz - p.z;
      const dl = Math.hypot(dx, dz) || 1;
      const ux = dx / dl;
      const uz = dz / dl;
      let len = 0;
      while (len < 22 && water(p.x + ux * (len + 2), p.z + uz * (len + 2))) len += 1;
      if (len < 8) continue;
      last = p;
      const rot = Math.atan2(-uz, ux);
      solid.add(p.x + ux * (len / 2 + 1), WATER_Y + 0.35, p.z + uz * (len / 2 + 1), len, 0.3, 1.4, rot, 0x8a6a4a);
      for (let t = 4; t < len; t += 3.6) {
        for (const side of [-1, 1]) {
          const bl = 6 + rand() * 6;
          const bx = p.x + ux * t - uz * side * (0.7 + bl * 0.5);
          const bz = p.z + uz * t + ux * side * (0.7 + bl * 0.5);
          if (water(bx, bz) && rand() < 0.85) boat(bx, bz, rot + Math.PI / 2, bl);
        }
      }
    }
  }
  // 海：沖に停泊する大型ヨット
  let placed = 0;
  for (let tries = 0; tries < 400 && placed < 7; tries++) {
    const x = bounds.minX + rand() * (bounds.maxX - bounds.minX);
    const zz = bounds.minZ + rand() * (bounds.maxZ - bounds.minZ);
    const p = track.project(x, zz);
    if (!z.isSea(p.s, p.lateral, x, zz) || -p.lateral < track.halfWidthAt(p.s) + 24) continue;
    const len = 18 + rand() * 14;
    const rot = rand() * Math.PI;
    let ok = true;
    for (const t of [-0.5, 0.5]) if (!water(x + Math.cos(rot) * len * t, zz - Math.sin(rot) * len * t)) ok = false;
    if (!ok) continue;
    placed++;
    const wid = len * 0.22;
    solid.add(x, WATER_Y + 0.7, zz, len, 1.4, wid, rot, 0xfafafa);
    solid.add(x, WATER_Y + 1.9, zz, len * 0.7, 1.1, wid * 0.85, rot, 0xf0f0f0);
    solid.add(x, WATER_Y + 1.9, zz, len * 0.72, 0.45, wid * 0.9, rot, 0x22303e);
    solid.add(x, WATER_Y + 2.9, zz, len * 0.4, 0.9, wid * 0.7, rot, 0xf0f0f0);
  }
  // ヤシの並木：港の岸と海沿いの散歩道（コースから少し離れた所）
  let lastPalm = { x: Infinity, z: Infinity };
  for (const p of shore) {
    if (Math.hypot(p.x - lastPalm.x, p.z - lastPalm.z) < 15 || rand() < 0.3) continue;
    const pr = track.project(p.x, p.z);
    if (Math.abs(pr.lateral) - track.halfWidthAt(pr.s) < 3.5) continue;
    lastPalm = p;
    const k = 0.9 + rand() * 0.3;
    const y = topAt(p.x, p.z);
    if (z.inRange(pr.s, ZONE.homeFade)) {
      // ホームストレート周りのヤシは 1 本ずつ別のメッシュにして、カメラと馬の間に入ったら透かす（建物と同じ）
      const trunk = new Boxes();
      const fronds = new Boxes();
      palm(trunk, fronds, p.x, y, p.z, k, rand);
      const meshes = [trunk.build(new THREE.MeshLambertMaterial({ color: 0xffffff })), fronds.build(new THREE.MeshLambertMaterial({ color: 0xffffff }))].filter(
        (m): m is THREE.InstancedMesh => m !== null,
      );
      for (const m of meshes) g.add(m);
      faders.push(new FadeUnit(meshes, [{ x: p.x, z: p.z, rot: 0, hw: 3.6 * k, hd: 3.6 * k, y0: y, y1: y + 9.5 * k }]));
    } else palm(solid, leaves, p.x, y, p.z, k, rand);
  }
  for (const m of [solid.build(), leaves.build()]) if (m) g.add(m);
  return { group: g, faders };
}

// ---------------------------------------------------------------- まとめ

export function buildMonacoVenue(track: CourseTrack, topAt: TopAt, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): Venue {
  const st = track.def.stands;
  const z = zones(track);
  const group = new THREE.Group();
  group.name = 'monaco-venue';
  const occ = new Occupancy();

  // 水面（ワールドの四角形の中だけ。地面を描かない港・海の所で見える）
  const ripple = rippleNormalMap();
  ripple.repeat.set((bounds.maxX - bounds.minX) / 24, (bounds.maxZ - bounds.minZ) / 24);
  const waterMat = new THREE.MeshPhongMaterial({
    color: 0x1f6f95,
    emissive: 0x06202e,
    specular: 0x7fa8c0,
    shininess: 50,
    normalMap: ripple,
    normalScale: new THREE.Vector2(0.4, 0.4),
  });
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ), waterMat);
  sea.rotation.x = -Math.PI / 2;
  sea.position.set((bounds.minX + bounds.maxX) / 2, WATER_Y, (bounds.minZ + bounds.maxZ) / 2);
  sea.receiveShadow = true;
  sea.name = 'monaco-sea';
  group.add(sea);

  const tunnel = buildTunnel(track, topAt);
  group.add(tunnel.group);

  const screenBuilding = buildScreenBuilding(track, topAt, occ);
  group.add(screenBuilding.group);
  const screen = new TurfVisionScreen(track, topAt, {
    s: st.centerS,
    lateral: SCREEN_BUILDING.front - 1.3,
    width: SCREEN.width,
    height: SCREEN.height,
    bottom: SCREEN.bottom,
    sign: 'CIRCUIT DE MONACO  TURF VISION',
    heading: 'モナコ',
    welcome: ['MONACO', 'モナコ市街地コースへようこそ'],
    wallMounted: true,
    // 市街地で建物が多いので、中継カメラは高い所から（ヘリ中継のように）
    videoCam: { lateral: 24, height: 36 },
  });
  group.add(screen.group);
  group.add(buildCasino(track, topAt, occ));
  const hotel = buildHotel(track, topAt, occ);
  group.add(hotel.group);
  tunnel.addFading(hotel.meshes);
  const harbor = buildHarbor(track, topAt, bounds, z);
  group.add(harbor.group);
  const town = buildTown(track, topAt, bounds, occ, z);
  group.add(town.group);
  // ホームストレート周りで、カメラと馬の間に入ったら透かす建物（スクリーンの建物はスクリーンごと）
  const faders = [...town.faders, ...harbor.faders, new FadeUnit(meshesOf(screenBuilding.group, screen.group), [screenBuilding.obb])];
  const eye = new THREE.Vector3();
  const segments: [THREE.Vector3, THREE.Vector3][] = [];
  const horsePoint = (h: RaceHorse) => {
    const p = track.frameAt(h.s, h.lateral).position;
    return new THREE.Vector3(p.x, topAt(p.x, p.z) + 1.6, p.z);
  };

  const hideInVideo: THREE.Object3D[] = [];
  const mpb = track.def.metersPerBlock;
  const near = 25 / mpb;
  let opacity = 1;
  let saved = 1;
  const inTunnel = (h: RaceHorse | null) => h !== null && !h.retired && tunnel.contains(h.s, near);
  return {
    group,
    screenCenter: screen.center.clone(),
    hideInVideo,
    update(dt, renderer, scene, viewer, race, live) {
      waterMat.normalMap!.offset.x += dt * 0.01;
      waterMat.normalMap!.offset.y += dt * 0.006;
      // トンネルの透かし：見ている馬（または中継で追う馬）がトンネルの近くにいて、カメラがトンネルの外にいる時は屋根・壁を半透明に。
      // カメラがトンネルの中（後方・騎手視点）の時は、トンネルらしく不透明のまま
      const focus = live ? race.focus : null;
      const fade = inTunnel(focus) && !tunnel.cameraInside(viewer.position);
      const target = fade ? 0.18 : 1;
      opacity += (target - opacity) * Math.min(1, dt * 6);
      if (Math.abs(target - opacity) < 0.01) opacity = target;
      tunnel.setOpacity(opacity);
      // ホームストレート周りの建物：カメラから「見ている馬」と「その周りの馬群の中心」への視線をふさぐ建物だけ透かす
      segments.length = 0;
      if (focus && !focus.retired) {
        eye.copy(viewer.position);
        const target = horsePoint(focus);
        segments.push([eye, target]);
        const pack = race.horses.filter((h) => h !== focus && !h.retired && !h.inPit && Math.abs(track.diff(h.s, focus.s)) < 30 / mpb);
        if (pack.length) {
          const c = new THREE.Vector3();
          for (const h of pack) c.add(horsePoint(h));
          segments.push([eye, c.divideScalar(pack.length)]);
        }
      }
      for (const u of faders) u.step(segments.length && u.blocks(segments) ? 0.15 : 1, dt);
      // 大型スクリーンの中継映像（先頭の馬を外から映す）も、先頭がトンネルの近くなら透かして映す
      screen.update(dt, renderer, scene, viewer, race, live, hideInVideo, {
        before: (leader) => {
          saved = tunnel.opacity;
          if (inTunnel(leader)) tunnel.setOpacity(0.18);
        },
        after: () => tunnel.setOpacity(saved),
      });
    },
  };
}
