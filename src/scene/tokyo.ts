import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import type { RaceHorse } from '../race/RaceHorse';
import { TurfVisionScreen } from './turfVision';
import type { Venue, VenueLayout } from './venue';
import { boundOf, Boxes, FadeUnit, meshesOf, obbOfObject, Occupancy, sightLines, type Obb } from './venueKit';
import { seededRandom } from './spectators';

/**
 * 東京競馬場の作り込み（東京のときだけ置く）。
 *  - 内馬場の大型スクリーン（ピットの裏、中継俯瞰のカメラ＝内側約 60m より奥）。メインスタンドの方を向く
 *  - 内馬場の調教コース（ウッドチップ・ダートの周回レーンと白いラチ）と、その内側の厩舎エリア（馬房の棟・ウォーカー・乾草庫）
 *  - 3 コーナーの内側の大ケヤキ（中継俯瞰で馬の手前に入ったら透かす。中継映像を描く間も透かす）
 *  - 外ラチのすぐ外の並木（2 列）、その外の府中の街並み（住宅・集合住宅・中層ビル）。その外の地面は描かない
 * どれもコース（芝の端 ＋ 余裕）・ラチ・ピットレーン・厩舎（ピット）・メインスタンドにはかからない。当たり判定は持たない
 */

type TopAt = (x: number, z: number) => number;

export const TOKYO_COURSE_ID = 'tokyo';

/** 外ラチの外の並木（芝の端からの距離、ブロック） */
const TREE_ROWS = [5.5, 10];
/** 街並みの帯（芝の端からの距離、ブロック）。この外の地面は描かない */
const CITY_FROM_DEFAULT = 16;
const CITY_TO_DEFAULT = 62;
const KEEP_OUTSIDE_DEFAULT = CITY_TO_DEFAULT + 4;
/** スクリーン：スタンド中央の正面、厩舎（ピット）の裏 */
const SCREEN = { lateral: 56, width: 72, height: 17, bottom: 8 };
/** 調教コース：中心線から内側への距離（ブロック）。ウッドチップとダートの 2 本 */
const RINGS = [
  { from: 72, to: 79, color: 0x6b4a30 },
  { from: 84, to: 92, color: 0xb48c5a },
];
/** 厩舎エリア：調教コースより内側 */
const STABLE_FROM = 100;
/** 大ケヤキ：3 コーナー（約 1,280m）の内側 */
const KEYAKI = { s: 1283, gap: 26 };

const lambert = (color: number) => new THREE.MeshLambertMaterial({ color });

export function tokyoLayout(track: CourseTrack): VenueLayout {
  const half = track.def.trackWidth / 2;
  return {
    margin: Math.ceil(half + KEEP_OUTSIDE_DEFAULT + 2),
    footprint: [],
    keep: (_s, lateral) => lateral > -(half + KEEP_OUTSIDE_DEFAULT),
  };
}

// ---------------------------------------------------------------- 調教コース

/** 周回レーン（コースに沿った帯）と、両側の白いラチ */
function buildTrainingTracks(track: CourseTrack, topAt: TopAt): THREE.Group {
  const g = new THREE.Group();
  g.name = 'tokyo-training';
  const rails = new Boxes();
  const STEP = 1;
  for (const ring of RINGS) {
    const pos: number[] = [];
    const idx: number[] = [];
    const point = (s: number, lat: number) => {
      const p = track.frameAt(s, lat).position;
      return [p.x, topAt(p.x, p.z) + 0.08, p.z];
    };
    // 帯が成り立つ所（カーブの内側で中心を越えない・ほかの区間のほうが近くない）
    const valid = (s: number) => {
      if (track.curvatureAt(s) * ring.to > 0.92) return false;
      const p = track.frameAt(s, ring.to).position;
      const pr = track.project(p.x, p.z);
      return Math.abs(track.diff(pr.s, s)) < 4 && track.insideLoop(p.x, p.z);
    };
    let prev: { lo: number[]; hi: number[] } | null = null;
    let prevRail: { s: number } | null = null;
    for (let s = 0; s <= track.length; s += STEP) {
      if (!valid(s)) {
        prev = null;
        prevRail = null;
        continue;
      }
      const cur = { lo: point(s, ring.from), hi: point(s, ring.to) };
      if (prev) {
        const base = pos.length / 3;
        pos.push(...prev.lo, ...prev.hi, ...cur.hi, ...cur.lo);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      prev = cur;
      // ラチ（内・外）：3 ブロックごとに柱、柱どうしを横木でつなぐ
      if (Math.round(s) % 3 === 0) {
        const f = track.frameAt(s, 0);
        const rot = Math.atan2(-f.dir.z, f.dir.x);
        for (const lat of [ring.from - 0.4, ring.to + 0.4]) {
          const p = track.frameAt(s, lat).position;
          const y = topAt(p.x, p.z);
          rails.add(p.x, y + 0.5, p.z, 0.18, 1, 0.18, rot, 0xf4f4f4);
          if (prevRail) {
            const q = track.frameAt(prevRail.s, lat).position;
            const len = Math.hypot(p.x - q.x, p.z - q.z);
            rails.add((p.x + q.x) / 2, y + 0.95, (p.z + q.z) / 2, len, 0.12, 0.16, Math.atan2(-(p.z - q.z), p.x - q.x), 0xf4f4f4);
          }
        }
        prevRail = { s };
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setIndex(idx);
    geom.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshLambertMaterial({ color: ring.color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
    );
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  const railMesh = rails.build(undefined, false);
  if (railMesh) g.add(railMesh);
  return g;
}

// ---------------------------------------------------------------- 厩舎エリア

/** 馬房の棟（切妻屋根・馬房の扉・屋根の換気塔）。ローカル +x が棟の長い向き */
function stable(len: number): THREE.Group {
  const g = new THREE.Group();
  const D = 9;
  const H = 3.6;
  const wall = lambert(0xe8e0cc);
  const door = lambert(0x2f5f3a);
  const roof = lambert(0x3d6f8f);
  const add = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, tilt = 0) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y, z);
    b.rotation.x = tilt;
    b.castShadow = true;
    b.receiveShadow = true;
    g.add(b);
  };
  add(len, H, D, wall, 0, H / 2, 0);
  for (let x = -len / 2 + 1.8; x < len / 2 - 1; x += 3.2) for (const z of [-D / 2 - 0.06, D / 2 + 0.06]) add(1.6, 2.4, 0.12, door, x, 1.2, z);
  const pitch = 0.42;
  const slab = D / 2 / Math.cos(pitch) + 0.7;
  const rise = (Math.tan(pitch) * D) / 4;
  for (const side of [-1, 1]) add(len + 1, 0.3, slab, roof, 0, H + rise, (side * D) / 4, side * pitch);
  for (let x = -len / 2 + 6; x < len / 2 - 4; x += 10) add(1.6, 1.2, 1.6, lambert(0xdfe3e6), x, H + rise * 2 + 0.6, 0);
  return g;
}

/** 屋根付きの円形のウォーカー（馬の運動用） */
function walker(): THREE.Group {
  const g = new THREE.Group();
  const R = 8;
  const post = lambert(0xdddddd);
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.2, 0.3), post);
    p.position.set(Math.cos(a) * R, 1.6, Math.sin(a) * R);
    p.castShadow = true;
    g.add(p);
  }
  const roof = new THREE.Mesh(new THREE.ConeGeometry(R + 1.2, 2.6, 16), lambert(0x3d6f8f));
  roof.position.y = 4.4;
  roof.castShadow = true;
  g.add(roof);
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.1, 24), lambert(0xb48c5a));
  floor.position.y = 0.06;
  floor.receiveShadow = true;
  g.add(floor);
  return g;
}

/** 厩舎エリア：調教コースの内側の帯に、馬房の棟を 2 列、間にウォーカーと乾草庫 */
function buildStables(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; faders: FadeUnit[] } {
  const group = new THREE.Group();
  group.name = 'tokyo-stables';
  const faders: FadeUnit[] = [];
  const rand = seededRandom(606);
  // 内馬場の中で、調教コースより内側の所（中心線から STABLE_FROM 以上）
  const ext = track.extent();
  const inside = (x: number, z: number) => {
    if (!track.insideLoop(x, z)) return false;
    return track.project(x, z).lateral > STABLE_FROM;
  };
  const place = (obj: THREE.Group, x: number, z: number, rot: number, w: number, d: number) => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    for (const [u, v] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      if (!inside(x + u * w * c + v * d * s, z - u * w * s + v * d * c)) return false;
    }
    if (!occ.free(x, z, rot, w, d, 2)) return false;
    occ.take(x, z, rot, w, d, 2);
    obj.position.set(x, topAt(x, z), z);
    obj.rotation.y = rot;
    group.add(obj);
    faders.push(new FadeUnit(meshesOf(obj), [obbOfObject(obj)]));
    return true;
  };
  // ホームストレッチと同じ向きに並べる
  const hf = track.frameAt(track.def.stands.centerS, 0);
  const rot = Math.atan2(-hf.dir.z, hf.dir.x);
  const cx = (ext.minX + ext.maxX) / 2;
  const cz = (ext.minZ + ext.maxZ) / 2;
  const ax = hf.dir.x;
  const az = hf.dir.z;
  const bx = -az;
  const bz = ax;
  for (let u = -220; u <= 220; u += 38) {
    for (const v of [-11, 11]) {
      const len = 26 + Math.floor(rand() * 3) * 3;
      place(stable(len), cx + ax * u + bx * v, cz + az * u + bz * v, rot, len + 1, 10);
    }
    // 棟の列の間（中央の通路）に、ときどきウォーカー
    if (Math.round(u / 38) % 3 === 0) place(walker(), cx + ax * (u + 19), cz + az * (u + 19), 0, 19, 19);
  }
  // 乾草庫（赤い屋根の大きな倉庫）
  const barn = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(20, 7, 12), lambert(0xd9cfb8));
  body.position.y = 3.5;
  body.castShadow = true;
  barn.add(body);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(21, 1, 13), lambert(0xa4442b));
  roof.position.y = 7.5;
  barn.add(roof);
  for (let u = 240; u >= 120; u -= 20) if (place(barn, cx + ax * u, cz + az * u, rot, 21, 13)) break;
  return { group, faders };
}

// ---------------------------------------------------------------- 大ケヤキ

/** 3 コーナーの大ケヤキ：太い幹と大きく広がる枝、こんもりした樹冠（いくつもの緑の塊） */
function buildKeyaki(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; fader: FadeUnit } {
  const mpb = track.def.metersPerBlock;
  const half = track.def.trackWidth / 2;
  const s = KEYAKI.s / mpb;
  const lateral = half + KEYAKI.gap;
  const f = track.frameAt(s, lateral);
  const y = topAt(f.position.x, f.position.z);
  const g = new THREE.Group();
  g.name = 'tokyo-keyaki';
  g.position.set(f.position.x, y, f.position.z);
  const rand = seededRandom(1933);
  const bark = lambert(0x5a4330);
  const add = (w: number, h: number, d: number, m: THREE.Material, x: number, yy: number, z: number, rx = 0, rz = 0) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, yy, z);
    b.rotation.set(rx, 0, rz);
    b.castShadow = true;
    b.receiveShadow = true;
    g.add(b);
  };
  // 幹（根元が太い）と、斜めに広がる太い枝
  add(4.2, 3, 4.2, bark, 0, 1.5, 0);
  add(3.2, 10, 3.2, bark, 0, 8, 0);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + rand() * 0.4;
    const r = 4 + rand() * 2;
    add(1.4, 9, 1.4, bark, Math.cos(a) * r * 0.5, 15, Math.sin(a) * r * 0.5, Math.sin(a) * 0.55, -Math.cos(a) * 0.55);
  }
  // 樹冠：大きな緑の塊をいくつも（上ほど小さく）。ケヤキらしい横に広がる形
  const greens = [lambert(0x3f7f3a), lambert(0x4a8a3f), lambert(0x356f33), lambert(0x5a9a48)];
  for (let k = 0; k < 34; k++) {
    const a = rand() * Math.PI * 2;
    const r = rand() * 13;
    const yy = 19 + rand() * 10 - r * 0.25;
    const sz = 7 + rand() * 6;
    add(sz, sz * 0.75, sz, greens[k % greens.length], Math.cos(a) * r, yy, Math.sin(a) * r);
  }
  occ.take(f.position.x, f.position.z, 0, 38, 38, 2);
  const obb: Obb = { x: f.position.x, z: f.position.z, rot: 0, hw: 19, hd: 19, y0: y, y1: y + 36 };
  return { group: g, fader: new FadeUnit(meshesOf(g), [obb]) };
}

// ---------------------------------------------------------------- 外周の並木と街並み

function buildTreeBelt(track: CourseTrack, topAt: TopAt, occ: Occupancy, avoid: (x: number, z: number) => boolean): THREE.Group {
  const half = track.def.trackWidth / 2;
  const rand = seededRandom(707);
  const b = new Boxes();
  const greens = [0x3a7d34, 0x2f6b30, 0x4c8f3a, 0x356f2f];
  TREE_ROWS.forEach((row, r) => {
    for (let s = r * 2.6; s < track.length; s += 5.2) {
      const lat = -(half + row + (rand() - 0.5) * 0.8);
      const p = track.frameAt(s + (rand() - 0.5), lat).position;
      if (avoid(p.x, p.z) || !occ.free(p.x, p.z, 0, 3, 3, 0)) continue;
      const pr = track.project(p.x, p.z);
      if (-pr.lateral - track.halfWidthAt(pr.s) < 4) continue;
      occ.take(p.x, p.z, 0, 3, 3, 0);
      const k = 0.9 + rand() * 0.45;
      const y = topAt(p.x, p.z);
      b.add(p.x, y + 2 * k, p.z, k, 4 * k, k, 0, 0x6b4a2b);
      b.add(p.x, y + 5.5 * k, p.z, 4 * k, 4 * k, 4 * k, rand(), greens[Math.floor(rand() * greens.length)]);
    }
  });
  const g = new THREE.Group();
  g.name = 'tokyo-trees';
  const m = b.build();
  if (m) g.add(m);
  return g;
}

const CITY_WALLS = [0xe8e4da, 0xd8d2c4, 0xc9c4ba, 0xf2efe8, 0xb8b4ac, 0xd6cbb6, 0xa9a59b, 0xe0d6c2];
const HOUSE_ROOFS = [0x3c4652, 0x4d5864, 0x5a4a42, 0x2f5a6f, 0x6a4a3a];
const GLASS = [0x2f3d4f, 0x3b4a5a, 0x28313c];

/** 街並みの置き方（省略時は東京の府中の街並み） */
export interface CityOptions {
  /** 帯（芝の端からの距離、ブロック） */
  from?: number;
  to?: number;
  /** 地面を描く範囲の端（建物はこれより手前） */
  keep?: number;
  /** -1 = コースの外側（省略時）、1 = 内側 */
  side?: 1 | -1;
  /** 建物を置く区間（s、ブロック）。省略時は 1 周 */
  sOk?: (s: number) => boolean;
  /** 透かせるように、この大きさの区画ごとに別のメッシュにする（省略時は 1 つのメッシュ） */
  chunk?: number;
  /** 乱数の種 */
  seed?: number;
  name?: string;
  /**
   * 京都の街並み（高さ制限）：中高層のビルを置かず、低層の和風住宅・町家・瓦屋根の建物だけにする（岩倉）。
   * 省略時は東京（府中）の街並み
   */
  kyoto?: boolean;
}

/** 京都の低層の建物の色 */
const KYOTO = {
  plaster: [0xece6d6, 0xe3dccb, 0xd9cfb8, 0xf1ece0],
  wood: [0x4a3424, 0x5a3e2a, 0x3d2b1f, 0x6b4a32],
  tile: [0x4e5257, 0x5a5e63, 0x464a4f],
};

/**
 * 京都の低層の建物（高さ約 4〜8 ブロック）。house = 瓦屋根の和風住宅（漆喰の壁・木の腰板・板塀）、
 * apartment = 町家（通りに面した格子の 2 階建て・1 階の庇）、office = 大きな瓦屋根の屋敷（二重の屋根）
 */
function kyotoBuilding(
  at: (ox: number, oy: number, oz: number, bw: number, bh: number, bd: number, color: number, tiltX?: number) => void,
  kind: 'house' | 'apartment' | 'office',
  w: number,
  d: number,
  rand: () => number,
  pick: <T>(a: readonly T[]) => T,
) {
  const plaster = pick(KYOTO.plaster);
  const wood = pick(KYOTO.wood);
  const tile = pick(KYOTO.tile);
  const roof = (y: number, rw: number, rd: number, pitch = 0.42) => {
    const slab = rd / 2 / Math.cos(pitch) + 0.5;
    const rise = (Math.tan(pitch) * rd) / 4;
    for (const side of [-1, 1]) at(0, y + rise - 0.25, (side * rd) / 4, rw + 0.9, 0.3, slab, tile, side * pitch);
    at(0, y + rise * 2 - 0.35, 0, rw + 0.6, 0.35, 0.5, 0x3a3d41); // 棟
  };
  if (kind === 'apartment') {
    // 町家：2 階建て。1 階は木の格子と庇、2 階は低い虫籠窓の漆喰
    const h1 = 2.8;
    const h2 = 2.2;
    at(0, 0, 0, w, h1, d, wood);
    for (let x = -w / 2 + 0.4; x < w / 2; x += 0.5) at(x, 0.3, d / 2 + 0.06, 0.12, h1 - 0.6, 0.1, 0x2e2018); // 格子
    at(0, h1, 0, w, h2, d * 0.92, plaster);
    for (const x of [-w / 4, w / 4]) at(x, h1 + 0.7, d * 0.46 + 0.05, w * 0.28, 0.6, 0.1, 0x3a2a1e); // 虫籠窓
    at(0, h1 - 0.1, d / 2 + 0.6, w + 0.2, 0.25, 1.4, tile, 0.25); // 1 階の庇
    roof(h1 + h2, w, d * 0.92);
  } else if (kind === 'office') {
    // 屋敷：大きな平屋に二重の瓦屋根
    const h = 3.6;
    at(0, 0, 0, w, 0.7, d, 0x8a8478); // 基壇
    at(0, 0.7, 0, w, h - 0.7, d, plaster);
    at(0, 0.7, 0, w + 0.1, 1.2, d + 0.1, wood); // 腰板
    roof(h, w, d, 0.4);
    at(0, h + 1.3, 0, w * 0.5, 1.1, d * 0.5, plaster);
    roof(h + 2.4, w * 0.5, d * 0.5, 0.45);
  } else {
    // 和風住宅：1〜2 階、漆喰の壁と木の腰板・柱、瓦の切妻屋根、通り側に低い板塀
    const two = rand() < 0.55;
    const h = two ? 5.4 : 3.2;
    at(0, 0, 0, w, h, d, plaster);
    at(0, 0, 0, w + 0.1, 1.1, d + 0.1, wood);
    for (const x of [-w / 2 + 0.2, w / 2 - 0.2]) at(x, 0, d / 2 + 0.05, 0.3, h, 0.15, wood); // 柱
    at(0, h * 0.5, d / 2 + 0.06, w * 0.5, 0.9, 0.1, 0x4e5a64); // 窓
    if (two) at(0, 2.7, d / 2 + 0.4, w + 0.3, 0.2, 0.9, tile, 0.2); // 1 階の庇
    roof(h, w, d);
    if (rand() < 0.6) at(0, 0, d / 2 + 1.4, w * 0.9, 1.5, 0.2, wood); // 板塀
  }
}

/**
 * 日本の街並み：手前は戸建て住宅（瓦・スレートの切妻屋根）、奥ほど集合住宅・中層ビル。
 * 東京（府中）のほか、岩倉の住宅街にも使う（opts）
 */
export function buildCity(
  track: CourseTrack,
  topAt: TopAt,
  occ: Occupancy,
  avoid: (x: number, z: number) => boolean,
  opts: CityOptions = {},
): { group: THREE.Group; faders: FadeUnit[] } {
  const CITY_FROM = opts.from ?? CITY_FROM_DEFAULT;
  const CITY_TO = opts.to ?? CITY_TO_DEFAULT;
  const KEEP_OUTSIDE = opts.keep ?? KEEP_OUTSIDE_DEFAULT;
  const sideSign = opts.side ?? -1;
  const half = track.def.trackWidth / 2;
  const rand = seededRandom(opts.seed ?? 1183);
  const single = new Boxes();
  const chunks = new Map<string, { boxes: Boxes; obbs: Obb[] }>();
  let parts = single;
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
  const building = (cx: number, cz: number, rot: number, base: number, kind: 'house' | 'apartment' | 'office', w: number, d: number) => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    if (opts.chunk) {
      const key = `${Math.floor(cx / opts.chunk)},${Math.floor(cz / opts.chunk)}`;
      let ch = chunks.get(key);
      if (!ch) chunks.set(key, (ch = { boxes: new Boxes(), obbs: [] }));
      parts = ch.boxes;
      ch.obbs.push({ x: cx, z: cz, rot, hw: w / 2 + 0.6, hd: d / 2 + 1, y0: base - 1, y1: base + (opts.kyoto ? 10 : kind === 'house' ? 9 : kind === 'apartment' ? 22 : 38) });
    }
    const at = (ox: number, oy: number, oz: number, bw: number, bh: number, bd: number, color: number, tiltX = 0) =>
      parts.add(cx + ox * c + oz * s, base + oy + bh / 2, cz - ox * s + oz * c, bw, bh, bd, rot, color, tiltX);
    if (opts.kyoto) {
      kyotoBuilding(at, kind, w, d, rand, pick);
      return;
    }
    const wall = pick(CITY_WALLS);
    if (kind === 'house') {
      const h = 3.5 + rand() * 2.5;
      at(0, 0, 0, w, h, d, wall);
      at(0, h * 0.45, 0, w + 0.15, 0.9, d + 0.15, pick(GLASS));
      const tile = pick(HOUSE_ROOFS);
      const pitch = 0.45;
      const slab = d / 2 / Math.cos(pitch) + 0.5;
      const rise = (Math.tan(pitch) * d) / 4;
      for (const side of [-1, 1]) at(0, h + rise - 0.25, (side * d) / 4, w + 0.8, 0.3, slab, tile, side * pitch);
    } else {
      const floors = kind === 'apartment' ? 3 + Math.floor(rand() * 4) : 6 + Math.floor(rand() * 6);
      const h = floors * 3;
      at(0, 0, 0, w, h, d, wall);
      const glass = pick(GLASS);
      for (let f = 0; f < floors; f++) at(0, f * 3 + 1.2, 0, w + 0.2, 1, d + 0.2, glass);
      if (kind === 'apartment') for (let f = 1; f < floors; f++) at(0, f * 3 - 0.15, d / 2 + 0.35, w * 0.92, 0.25, 0.7, 0xf4f4f4);
      else for (let x = -w / 2 + 2; x < w / 2 - 1; x += 3) at(x, 0, 0, 0.45, h, d + 0.3, wall);
      at(0, h, 0, w + 0.4, 0.6, d + 0.4, 0x8a8f96);
      if (rand() < 0.5) at(w * 0.2, h + 0.6, 0, 2.4, 1.6, 2.4, 0xb9b5ab);
    }
  };
  const tryPlace = (s: number, lat: number, kind: 'house' | 'apartment' | 'office', w: number, d: number) => {
    if (opts.sOk && !opts.sOk(track.wrap(s))) return;
    const f = track.frameAt(s, lat);
    // ローカル +z がコースの方（内側に置く時は半回転）
    const rot = Math.atan2(-f.dir.z, f.dir.x) + (track.side === 1 ? 0 : Math.PI) + (sideSign === 1 ? Math.PI : 0);
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    let base = Infinity;
    for (const [u, v] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      const x = f.position.x + u * w * c + v * d * sn;
      const z = f.position.z - u * w * sn + v * d * c;
      const p = track.project(x, z);
      const away = p.lateral * sideSign; // コースから離れる向きの横位置
      if (away < half + CITY_FROM - 1 || away > half + KEEP_OUTSIDE - 1 || avoid(x, z)) return;
      base = Math.min(base, topAt(x, z));
    }
    if (!occ.free(f.position.x, f.position.z, rot, w, d, 0.8)) return;
    occ.take(f.position.x, f.position.z, rot, w, d, 0.8);
    building(f.position.x, f.position.z, rot, base - 0.3, kind, w, d);
  };
  const rows: { from: number; to: number; kinds: [number, number] }[] = [
    { from: CITY_FROM, to: CITY_FROM + 11, kinds: [0.8, 0.18] },
    { from: CITY_FROM + 12, to: CITY_FROM + 26, kinds: [0.45, 0.45] },
    { from: CITY_FROM + 27, to: CITY_TO, kinds: [0.15, 0.5] },
  ];
  for (const row of rows) {
    let s = rand() * 6;
    while (s < track.length) {
      const r = rand();
      const kind = r < row.kinds[0] ? 'house' : r < row.kinds[0] + row.kinds[1] ? 'apartment' : 'office';
      const w = kind === 'house' ? 6 + rand() * 3 : kind === 'apartment' ? 12 + rand() * 6 : 12 + rand() * 6;
      const maxD = row.to - row.from;
      const d = Math.min(maxD, kind === 'house' ? 6 + rand() * 2 : 9 + rand() * 4);
      const lat = sideSign * (half + row.from + d / 2 + rand() * Math.max(0, maxD - d));
      tryPlace(s, lat, kind, w, d);
      s += (w + 1.5 + rand() * 2) / Math.max(0.3, 1 - track.curvatureAt(s) * lat);
    }
  }
  for (let tries = 0; tries < 4000; tries++) {
    const s = rand() * track.length;
    const kind = rand() < 0.65 ? 'house' : 'apartment';
    const w = kind === 'house' ? 5 + rand() * 3 : 9 + rand() * 5;
    const d = kind === 'house' ? 5 + rand() * 2 : 8 + rand() * 3;
    tryPlace(s, sideSign * (half + CITY_FROM + d / 2 + rand() * (CITY_TO - CITY_FROM - d)), kind, w, d);
  }
  const g = new THREE.Group();
  g.name = opts.name ?? 'tokyo-city';
  const faders: FadeUnit[] = [];
  const m = single.build();
  if (m) g.add(m);
  for (const ch of chunks.values()) {
    const mesh = ch.boxes.build(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    if (!mesh) continue;
    g.add(mesh);
    faders.push(new FadeUnit([mesh], ch.obbs, boundOf(ch.obbs)));
  }
  return { group: g, faders };
}

// ---------------------------------------------------------------- まとめ

export function buildTokyoVenue(track: CourseTrack, topAt: TopAt): Venue {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  const mpb = track.def.metersPerBlock;
  const group = new THREE.Group();
  group.name = 'tokyo-venue';
  const occ = new Occupancy();

  const screen = new TurfVisionScreen(track, topAt, {
    s: st.centerS,
    lateral: SCREEN.lateral,
    width: SCREEN.width,
    height: SCREEN.height,
    bottom: SCREEN.bottom,
    sign: 'TOKYO RACECOURSE  TURF VISION',
    heading: '東京競馬場',
    welcome: ['TOKYO RACECOURSE', '東京競馬場へようこそ'],
  });
  group.add(screen.group);
  const sf = track.frameAt(st.centerS, SCREEN.lateral + 2);
  occ.take(sf.position.x, sf.position.z, Math.atan2(-sf.dir.z, sf.dir.x), SCREEN.width + 10, 14);

  group.add(buildTrainingTracks(track, topAt));
  const stables = buildStables(track, topAt, occ);
  group.add(stables.group);
  const keyaki = buildKeyaki(track, topAt, occ);
  group.add(keyaki.group);

  // メインスタンドとその裏・ゴール前（リプレイのカメラ）は避ける
  const avoid = (x: number, z: number) => {
    const p = track.project(x, z);
    if (p.lateral < 0 && Math.abs(track.diff(p.s, st.centerS)) < st.length / 2 + 12 && -p.lateral < st.offset + 36) return true;
    return Math.abs(track.diff(p.s, track.def.finishS)) < 30 && p.lateral < 0 && -p.lateral < half + 30;
  };
  group.add(buildTreeBelt(track, topAt, occ, avoid));
  group.add(buildCity(track, topAt, occ, avoid).group);

  // 透かし：大ケヤキ・スクリーン・厩舎の建物（カメラと馬群の間に入った物だけ）
  const screenFader = new FadeUnit(meshesOf(screen.group), [obbOfObject(screen.group)]);
  const faders = [keyaki.fader, screenFader, ...stables.faders];
  const keyakiS = KEYAKI.s / mpb;
  const nearKeyaki = (h: RaceHorse | null) => h !== null && Math.abs(track.diff(h.s, keyakiS)) < 70 / mpb;
  let saved = 1;
  const hideInVideo: THREE.Object3D[] = [];
  return {
    group,
    screenCenter: screen.center.clone(),
    hideInVideo,
    update(dt, renderer, scene, viewer, race, live) {
      const lines = sightLines(viewer.position, race, track, topAt, live);
      for (const u of faders) {
        let fade = lines.length > 0 && u.blocks(lines);
        // 大ケヤキはとても大きいので、馬への視線にかかっていなくても、カメラのすぐそば（樹冠のまわり）にある間は透かす
        if (u === keyaki.fader && lines.length > 0) {
          const k = keyaki.fader.boxes[0];
          fade ||= Math.hypot(viewer.position.x - k.x, viewer.position.z - k.z) < 48 && viewer.position.y < k.y1 + 30;
        }
        u.step(fade ? 0.15 : 1, dt);
      }
      // 中継映像：先頭が 3 コーナーの近くの間は大ケヤキを透かして映す（中継カメラは内側から追うので木の向こうになる）
      screen.update(dt, renderer, scene, viewer, race, live, hideInVideo, {
        before: (leader) => {
          saved = keyaki.fader.opacity;
          if (nearKeyaki(leader)) keyaki.fader.set(0.15);
        },
        after: () => keyaki.fader.set(saved),
      });
    },
  };
}
