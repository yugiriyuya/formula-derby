import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import { buildSpectators, seatRow, seededRandom, type Seat } from './spectators';
import { facingGroup, TurfVisionScreen } from './turfVision';
import type { Venue, VenueLayout } from './venue';

/**
 * インテルラゴスの作り込み（インテルラゴス 芝のときだけ置く）。
 *  - 内馬場の大型スクリーン（ターフビジョン）：メインスタンドの正面。ピット・厩舎の高台越しに見えるよう高く上げる
 *  - コースの内外の空き地に置くスタンド（観客入り。空いている所を自動で探す）
 *  - コースの外側を囲む、オレンジ・テラコッタ系の家とビルの街並み（サンパウロ市内の雰囲気）。その外は描かない
 *
 * どれもコース（芝の走路 ＋ 余裕）・ピットレーンと厩舎・メインスタンド・スクリーンにかからない位置に置き、
 * 当たり判定は持たない（見た目だけ）。座標：lateral は内側が +（左回りなので進行方向の左が内側）。
 */

type TopAt = (x: number, z: number) => number;

export const INTERLAGOS_COURSE_ID = 'interlagos';

/** 街並みの帯（芝の端からの距離、ブロック）。この外の地面は描かない */
const CITY_FROM = 24;
const CITY_TO = 72;
const KEEP_OUTSIDE = CITY_TO + 4;
/** スクリーン：スタンド中央の正面の内馬場（中継俯瞰のカメラ＝内側約 48 ブロックより奥）。ピットの高台越しに見えるよう下端を高く */
const SCREEN = { lateral: 70, width: 72, height: 18, bottom: 14 };
/** スタンド（観戦席）：芝の端から離す距離と段数 */
const STAND_GAP = 10;
const STAND_TIERS = 7;
const TIER_DEPTH = 2;
const TIER_RISE = 1.1;

const lambert = (color: number) => new THREE.MeshLambertMaterial({ color });
const box = (w: number, h: number, d: number, mat: THREE.Material | THREE.Material[], cast = true) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
};
const put = (parent: THREE.Object3D, mesh: THREE.Mesh, x: number, y: number, z: number) => {
  const h = (mesh.geometry as THREE.BoxGeometry).parameters?.height ?? 0;
  mesh.position.set(x, y + h / 2, z);
  parent.add(mesh);
  return mesh;
};

export function interlagosLayout(track: CourseTrack): VenueLayout {
  const half = track.def.trackWidth / 2;
  return {
    margin: Math.ceil(half + KEEP_OUTSIDE + 2),
    footprint: [],
    // コースの内側は全部、外側は街並みの帯まで
    keep: (_s, lateral) => lateral > -(half + KEEP_OUTSIDE),
  };
}

/** 置いた物が占めるマス（スタンド・建物どうしが重ならないように） */
class Occupancy {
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
class Boxes {
  private readonly list: { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3; color: number }[] = [];
  add(x: number, y: number, z: number, w: number, h: number, d: number, rotY: number, color: number, tiltX = 0, tiltZ = 0) {
    this.list.push({
      p: new THREE.Vector3(x, y, z),
      q: new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, rotY, tiltZ, 'YXZ')),
      s: new THREE.Vector3(w, h, d),
      color,
    });
  }
  build(): THREE.InstancedMesh | null {
    if (this.list.length === 0) return null;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), this.list.length);
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    this.list.forEach((b, i) => {
      mesh.setMatrixAt(i, m.compose(b.p, b.q, b.s));
      mesh.setColorAt(i, c.setHex(b.color));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}

// ---------------------------------------------------------------- スタンド（コースの内外の空き地）

interface StandSpot {
  s: number;
  /** +1 = 内側、-1 = 外側 */
  side: 1 | -1;
  length: number;
}

/**
 * スタンドを置ける所を探す：長方形（長さ × 奥行き）のどの点も、いちばん近いコースから芝の端 + 8 ブロック以上離れ、
 * 同じ側にあり、ピット・メインスタンド・スクリーンの近くでなく、地面の高さがほぼそろっている所
 */
function findStandSpots(track: CourseTrack, topAt: TopAt, occ: Occupancy, avoid: (x: number, z: number) => boolean): StandSpot[] {
  const half = track.def.trackWidth / 2;
  const pit = track.def.pitLane;
  const depth = STAND_TIERS * TIER_DEPTH + 2;
  const spots: StandSpot[] = [];
  const limit = { 1: 6, [-1]: 5 } as Record<number, number>;
  for (const length of [64, 44]) {
    for (const side of [1, -1] as const) {
      for (let s = 0; s < track.length; s += 6) {
        if (spots.filter((p) => p.side === side).length >= limit[side]) break;
        const f = track.frameAt(s, 0);
        // 長方形の点（ローカル：u = 進行方向、v = コースから離れる向きの距離）
        let ok = true;
        let lo = Infinity;
        let hi = -Infinity;
        for (let u = -length / 2; u <= length / 2 && ok; u += 4) {
          for (let v = 0; v <= depth && ok; v += 3) {
            const lat = side * (half + STAND_GAP + v);
            const x = f.position.x + f.dir.x * u + f.right.x * lat;
            const z = f.position.z + f.dir.z * u + f.right.z * lat;
            const p = track.project(x, z);
            if (Math.sign(p.lateral) !== side || Math.abs(p.lateral) < half + 8) ok = false;
            else if (track.pitLateralAt(p.s) !== null && p.lateral > 0 && p.lateral < pit.lateral + pit.width / 2 + 20) ok = false;
            else if (avoid(x, z)) ok = false;
            else {
              const y = topAt(x, z);
              lo = Math.min(lo, y);
              hi = Math.max(hi, y);
              if (hi - lo > 1.5) ok = false;
            }
          }
        }
        if (!ok) continue;
        const c = track.frameAt(s, side * (half + STAND_GAP + depth / 2)).position;
        const rot = Math.atan2(-f.dir.z, f.dir.x);
        if (!occ.free(c.x, c.z, rot, length + 8, depth + 6)) continue;
        occ.take(c.x, c.z, rot, length + 8, depth + 6);
        spots.push({ s, side, length });
      }
    }
  }
  return spots;
}

/** 段々の観戦席（観客入り）。コースの方を向く。座席は緑・黄・青（ブラジルの色） */
function buildStand(track: CourseTrack, topAt: TopAt, spot: StandSpot, seed: number): THREE.Group {
  const half = track.def.trackWidth / 2;
  const lateral = spot.side * (half + STAND_GAP);
  // 段の足元：長方形の中でいちばん高い地面（埋もれないように）
  let base = -Infinity;
  for (let u = -spot.length / 2; u <= spot.length / 2; u += 4) {
    for (let v = 0; v <= STAND_TIERS * TIER_DEPTH + 2; v += 3) {
      const p = track.frameAt(spot.s, 0);
      const lat = spot.side * (half + STAND_GAP + v);
      base = Math.max(base, topAt(p.position.x + p.dir.x * u + p.right.x * lat, p.position.z + p.dir.z * u + p.right.z * lat));
    }
  }
  const g = facingGroup(track, spot.s, lateral, base);
  g.name = 'interlagos-stand';
  // facingGroup：ローカル -z = 外側。内側のスタンドはコースが -z 側、外側のスタンドはコースが +z 側
  const toward = spot.side === 1 ? -1 : 1;
  const away = -toward;
  const L = spot.length;
  const concrete = lambert(0xc9c5bd);
  const seatColors = [lambert(0x1f9a4a), lambert(0xf2c230), lambert(0x2457b8)];
  for (let k = 0; k < STAND_TIERS; k++) {
    const h = 0.8 + k * TIER_RISE;
    const tier = box(L, h, TIER_DEPTH, k === 0 ? concrete : seatColors[Math.floor(k / 2) % seatColors.length]);
    tier.position.set(0, h / 2, away * (TIER_DEPTH / 2 + k * TIER_DEPTH));
    g.add(tier);
  }
  const depth = STAND_TIERS * TIER_DEPTH;
  const backH = 0.8 + STAND_TIERS * TIER_RISE + 1.6;
  put(g, box(L, backH, 1, concrete), 0, 0, away * (depth + 0.5));
  // 片持ちの屋根（後ろの柱から前へ）。低めにして中継カメラの視界にかからないように
  const roofY = backH + 1.4;
  for (let x = -L / 2 + 2; x <= L / 2 - 2; x += 12) put(g, box(0.6, roofY, 0.6, lambert(0x8b9199)), x, 0, away * (depth + 0.2));
  const roof = box(L + 2, 0.5, depth * 0.75, lambert(0xeeeeee));
  roof.position.set(0, roofY + 0.25, away * (depth - (depth * 0.75) / 2 + 0.6));
  roof.rotation.x = toward * 0.06;
  g.add(roof);
  const edge = box(L + 2, 0.7, 0.4, lambert(0x1f9a4a));
  edge.position.set(0, roofY + 0.2, away * (depth - depth * 0.75 + 0.6));
  g.add(edge);
  // 両端の階段・壁
  for (const sx of [-L / 2 - 0.5, L / 2 + 0.5]) put(g, box(1, backH, depth + 1, concrete), sx, 0, away * (depth / 2 + 0.5));
  // 観客
  const seats: Seat[] = [];
  const rand = seededRandom(seed);
  const along = new THREE.Vector3(1, 0, 0);
  const facing = new THREE.Vector3(0, 0, toward);
  for (let k = 0; k < STAND_TIERS; k++) {
    const center = new THREE.Vector3(0, 0.8 + k * TIER_RISE, away * (k * TIER_DEPTH + 0.7));
    seatRow(seats, center, along, facing, L - 2, rand, k === 0 ? 0.35 : 0.75);
  }
  g.add(buildSpectators(seats, seed + 5));
  return g;
}

// ---------------------------------------------------------------- 街並み（オレンジ・テラコッタ系の家とビル）

const WALLS = [0xd9733f, 0xc8612f, 0xe08a4e, 0xb85a35, 0xe9a46a, 0xd98c5f, 0xc77d4a, 0xe7b07a, 0xcf6a3a, 0xf0c08a, 0xa94f2e, 0xf2d3a8];
const ROOF_TILES = [0xa4442b, 0xb5532e, 0x8f3a24, 0xc0623a];
const GLASS = [0x3b4a5a, 0x4a3a30, 0x2f3d4f];
const CREAM = 0xf0dcc0;
const shade = (c: number, k: number) => new THREE.Color(c).multiplyScalar(k).getHex();

/**
 * コースの外側の帯（芝の端から CITY_FROM〜CITY_TO）を、家・低層の集合住宅・中層のビルで埋める。
 * コースに沿って列に並べ（通りのように）、奥へ行くほど背の高い建物が多い
 */
function buildCity(track: CourseTrack, topAt: TopAt, occ: Occupancy, avoid: (x: number, z: number) => boolean): THREE.Group {
  const half = track.def.trackWidth / 2;
  const rand = seededRandom(2024);
  const parts = new Boxes();
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)];

  /** 建物 1 棟：中心 (cx, cz)、向き rot（ローカル +z がコース側） */
  const placeBuilding = (cx: number, cz: number, rot: number, base: number, kind: 'house' | 'apartment' | 'tower', w: number, d: number) => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    // ローカル (ox, oy, oz) → ワールド（rotation.y = rot の回転）
    const at = (ox: number, oy: number, oz: number, bw: number, bh: number, bd: number, color: number, tiltX = 0, tiltZ = 0) =>
      parts.add(cx + ox * c + oz * s, base + oy + bh / 2, cz - ox * s + oz * c, bw, bh, bd, rot, color, tiltX, tiltZ);
    const wall = pick(WALLS);
    if (kind === 'house') {
      const h = 3.5 + rand() * 2.5;
      at(0, 0, 0, w, h, d, wall);
      // 窓の帯とドア
      at(0, h * 0.45, 0, w + 0.15, 0.9, d + 0.15, pick(GLASS));
      at(w * 0.2, 0, d / 2 + 0.05, 1.1, 2, 0.2, 0x5a3420); // コース側にドア
      // 切妻の瓦屋根（2 枚を傾けて合わせる）か、平屋根にテラス
      if (rand() < 0.75) {
        const tile = pick(ROOF_TILES);
        const pitch = 0.42;
        const slab = d / 2 / Math.cos(pitch) + 0.5;
        const rise = (Math.tan(pitch) * d) / 4;
        // ローカル x 軸まわりに傾けると +z 側の端が下がる（side = +1 の板は +pitch）
        for (const side of [-1, 1]) at(0, h + rise - 0.25, (side * d) / 4, w + 0.8, 0.35, slab, tile, side * pitch, 0);
        at(0, h + rise * 2 - 0.35, 0, w + 0.8, 0.3, 0.5, tile);
      } else {
        at(0, h, 0, w + 0.3, 0.4, d + 0.3, CREAM);
        at(w * 0.25, h + 0.4, d * 0.1, 1.4, 1.2, 1.4, 0x3d8fd8); // 屋上の給水タンク
      }
    } else if (kind === 'apartment') {
      const floors = 3 + Math.floor(rand() * 4);
      const h = floors * 3;
      at(0, 0, 0, w, h, d, wall);
      const glass = pick(GLASS);
      for (let f = 0; f < floors; f++) at(0, f * 3 + 1.3, 0, w + 0.2, 0.8, d + 0.2, glass);
      // バルコニーの白い帯（正面＝コース側だけ）
      for (let f = 1; f < floors; f++) at(0, f * 3 - 0.15, d / 2 + 0.35, w * 0.9, 0.3, 0.7, CREAM);
      at(0, h, 0, w + 0.4, 0.6, d + 0.4, shade(wall, 0.82)); // パラペット
      if (rand() < 0.7) at(-w * 0.25, h + 0.6, 0, 2, 1.6, 2, 0x3d8fd8); // 給水タンク
      if (rand() < 0.5) at(w * 0.25, h + 0.6, d * 0.15, 1.4, 1, 1.4, 0xb9b5ab); // 室外機
    } else {
      const floors = 7 + Math.floor(rand() * 7);
      const h = floors * 3;
      at(0, 0, 0, w, h, d, wall);
      const glass = pick(GLASS);
      for (let f = 0; f < floors; f++) at(0, f * 3 + 1.2, 0, w + 0.2, 0.9, d + 0.2, glass);
      // 縦の柱（窓の格子）
      for (let x = -w / 2 + 2; x < w / 2 - 1; x += 3) at(x, 0, 0, 0.5, h, d + 0.35, wall);
      for (let z = -d / 2 + 2; z < d / 2 - 1; z += 3) at(0, 0, z, w + 0.35, h, 0.5, wall);
      at(0, h, 0, w + 0.4, 0.8, d + 0.4, shade(wall, 0.8)); // 屋上の縁
      at(0, h + 0.8, 0, w * 0.5, 1.6, d * 0.5, CREAM); // 塔屋
      if (rand() < 0.5) at(0, h + 1.2, 0, 0.3, 5, 0.3, 0xdddddd); // アンテナ
      else at(w * 0.2, h + 1.2, 0, 3, 2, 3, 0x3d8fd8);
    }
  };

  /** s・lateral（中心）に建物を置けるか調べて置く。四隅と中心がどれもコースの外側で十分離れていて、避ける所でなく、ほかと重ならない */
  const tryPlace = (s: number, lat: number, kind: 'house' | 'apartment' | 'tower', w: number, d: number) => {
    const f = track.frameAt(s, lat);
    const rot = Math.atan2(-f.dir.z, f.dir.x) + (track.side === 1 ? 0 : Math.PI);
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    let base = Infinity;
    for (const [u, v] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      const x = f.position.x + u * w * c + v * d * sn;
      const z = f.position.z - u * w * sn + v * d * c;
      const p = track.project(x, z);
      if (p.lateral > -(half + CITY_FROM - 2) || p.lateral < -(half + KEEP_OUTSIDE - 1) || avoid(x, z)) return;
      base = Math.min(base, topAt(x, z));
    }
    if (!occ.free(f.position.x, f.position.z, rot, w, d, 0.6)) return;
    occ.take(f.position.x, f.position.z, rot, w, d, 0.6);
    placeBuilding(f.position.x, f.position.z, rot, base - 0.3, kind, w, d);
  };

  // コースに沿って、帯を奥行き方向の列に分けて並べる
  const rows: { from: number; to: number; kinds: [number, number, number] }[] = [
    { from: CITY_FROM, to: CITY_FROM + 10, kinds: [0.7, 0.28, 0.02] },
    { from: CITY_FROM + 11, to: CITY_FROM + 22, kinds: [0.45, 0.45, 0.1] },
    { from: CITY_FROM + 23, to: CITY_FROM + 35, kinds: [0.2, 0.5, 0.3] },
    { from: CITY_FROM + 36, to: CITY_TO, kinds: [0.1, 0.45, 0.45] },
  ];
  for (const row of rows) {
    let s = rand() * 6;
    while (s < track.length) {
      const r = rand();
      const kind = r < row.kinds[0] ? 'house' : r < row.kinds[0] + row.kinds[1] ? 'apartment' : 'tower';
      const w = kind === 'house' ? 6 + rand() * 3 : kind === 'apartment' ? 10 + rand() * 6 : 12 + rand() * 6;
      const maxD = row.to - row.from;
      const d = Math.min(maxD, kind === 'house' ? 6 + rand() * 2 : kind === 'apartment' ? 9 + rand() * 3 : 12 + rand() * 4);
      const lat = -(half + row.from + d / 2 + rand() * Math.max(0, maxD - d));
      tryPlace(s, lat, kind, w, d);
      // 次の建物まで：この列での実際の間隔が w + すき間になるよう、カーブの外側（s あたりの道のりが長い）では s を小さく進める
      s += (w + 1.2 + rand() * 1.5) / Math.max(0.3, 1 - track.curvatureAt(s) * lat);
    }
  }
  // すき間埋め：帯の中のランダムな所に、入る大きさの家・集合住宅を置いていく
  for (let tries = 0; tries < 6000; tries++) {
    const s = rand() * track.length;
    const kind = rand() < 0.6 ? 'house' : 'apartment';
    const w = kind === 'house' ? 5 + rand() * 3 : 8 + rand() * 5;
    const d = kind === 'house' ? 5 + rand() * 2 : 8 + rand() * 3;
    const lat = -(half + CITY_FROM + d / 2 + rand() * (CITY_TO - CITY_FROM - d));
    tryPlace(s, lat, kind, w, d);
  }
  const g = new THREE.Group();
  g.name = 'interlagos-city';
  const mesh = parts.build();
  if (mesh) g.add(mesh);
  return g;
}

// ---------------------------------------------------------------- まとめ

export function buildInterlagosVenue(track: CourseTrack, topAt: TopAt): Venue {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  const group = new THREE.Group();
  group.name = 'interlagos-venue';
  const occ = new Occupancy();

  const screen = new TurfVisionScreen(track, topAt, {
    s: st.centerS,
    lateral: SCREEN.lateral,
    width: SCREEN.width,
    height: SCREEN.height,
    bottom: SCREEN.bottom,
    sign: 'AUTÓDROMO INTERLAGOS  TURF VISION',
    heading: 'インテルラゴス',
    welcome: ['INTERLAGOS', 'サンパウロへようこそ'],
  });
  group.add(screen.group);
  // スクリーンの周り（支柱・控え ＋ 余裕）は空けておく
  const sc = track.frameAt(st.centerS, SCREEN.lateral + 3).position;
  const scRot = Math.atan2(-track.frameAt(st.centerS).dir.z, track.frameAt(st.centerS).dir.x);
  occ.take(sc.x, sc.z, scRot, SCREEN.width + 16, 22);

  // メインスタンド（とその裏）と、スタンド視点・ビジョン視点のカメラの前は避ける
  const mainStand = (x: number, z: number) => {
    const p = track.project(x, z);
    return p.lateral < 0 && Math.abs(track.diff(p.s, st.centerS)) < st.length / 2 + 14 && -p.lateral < st.offset + 36;
  };
  // ゴール板・ゴール前リプレイのカメラ（外ラチのすぐ外）の前後
  const finishZone = (x: number, z: number) => {
    const p = track.project(x, z);
    return Math.abs(track.diff(p.s, track.def.finishS)) < 30 && p.lateral < 0 && -p.lateral < half + 30;
  };
  const avoid = (x: number, z: number) => mainStand(x, z) || finishZone(x, z);

  findStandSpots(track, topAt, occ, avoid).forEach((spot, i) => group.add(buildStand(track, topAt, spot, 300 + i * 17)));
  group.add(buildCity(track, topAt, occ, avoid));

  const hideInVideo: THREE.Object3D[] = [];
  return {
    group,
    screenCenter: screen.center.clone(),
    hideInVideo,
    update(dt, renderer, scene, viewer, race, live) {
      screen.update(dt, renderer, scene, viewer, race, live, hideInVideo);
    },
  };
}
