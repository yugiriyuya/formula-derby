import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import { TurfVisionScreen } from './turfVision';
import type { Venue, VenueLayout } from './venue';

/**
 * 京都競馬場の作り込み（京都 芝外回りのときだけ置く）。
 *  - 内馬場の池と弁天島（社・鳥居・太鼓橋・松・灯籠）
 *  - 内馬場の大型スクリーン（ターフビジョン。厩舎のずっと裏）：先頭の馬を追う中継映像（別カメラの描画）と順位・ラップ表示
 *  - ゴール板の先、スタンド横のウィナーズサークル
 *  - スタンド背面（コンコース棟・エントランス・広場・パドック）と、外ラチのすぐ外の植栽。その外の地面は描かない
 *
 * どれもコース（芝の走路 ＋ 余裕）・ピットレーン・厩舎・スタンドにかからない位置に置き、当たり判定は持たない（見た目だけ）。
 * 座標の約束：コースのフレーム（frameAt）でローカル +x = 進行方向、+z = コースの内側（京都は右回りで right = 内側）。
 */

type TopAt = (x: number, z: number) => number;

export const KYOTO_COURSE_ID = 'kyoto-outer';

/** スタンド背面（スタンドの裏の壁から、コンコース棟・広場・パドックの奥まで）の奥行き（ブロック） */
const STAND_DEPTH = 28 + 1.5; // buildStands：14 段 × 2 ＋ 壁
const BACKYARD_DEPTH = 14 + 26 + 4;
/** 外ラチの外に残す地面の幅（中心線から。植栽の帯 2 列ぶん）。これより外は描かない（空白） */
const OUTER_KEEP = 12.5;
/** 外ラチの外の植栽の 2 列（中心線から芝の端 + n ブロック） */
const TREE_ROWS = [5.5, 9.5];
/** ターフビジョンの正面（スタンド側の面）の位置：中心線から内側へ。中継俯瞰のカメラ（内側約 48 ブロック・高さ約 32）より奥 */
const SCREEN_LATERAL = 70;

const lambert = (color: number) => new THREE.MeshLambertMaterial({ color });
const box = (w: number, h: number, d: number, mat: THREE.Material | THREE.Material[], cast = true) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = cast;
  m.receiveShadow = true;
  return m;
};
/** 足元を y = 0 にそろえて置く */
const put = (parent: THREE.Object3D, mesh: THREE.Mesh, x: number, y: number, z: number) => {
  const h = (mesh.geometry as THREE.BoxGeometry).parameters?.height ?? 0;
  mesh.position.set(x, y + h / 2, z);
  parent.add(mesh);
  return mesh;
};

/** コースの s 地点・lateral に、コースの向きにそろえたグループを作る（ローカル +z = 内側） */
function frameGroup(track: CourseTrack, s: number, lateral: number, y: number): THREE.Group {
  const f = track.frameAt(s, lateral);
  const g = new THREE.Group();
  g.position.set(f.position.x, y, f.position.z);
  g.rotation.y = Math.atan2(-f.dir.z, f.dir.x);
  return g;
}

/** コースのフレームでのローカル座標 → ワールド座標 */
function localToWorld(track: CourseTrack, s: number, lateral: number, lx: number, lz: number) {
  const f = track.frameAt(s, lateral);
  return { x: f.position.x + f.dir.x * lx + f.right.x * lz, z: f.position.z + f.dir.z * lx + f.right.z * lz };
}

/**
 * 敷地の形（ワールドを作る前に使う）。
 *  - 施設の区画：ホームストレッチの外側（スタンド・スタンド背面・ウィナーズサークル）の長方形
 *  - それ以外のコースの外側は外ラチの外の植栽の帯（OUTER_KEEP）まで。その外の地面は描かない
 */
export interface KyotoLayout extends VenueLayout {
  /** 地面を描くマスか（courseWorld の keep） */
  keep(s: number, lateral: number, x: number, z: number): boolean;
  /** 施設の区画の中か */
  inVenue(x: number, z: number, pad?: number): boolean;
  /** ワールドの大きさを決める点（施設の区画の四隅） */
  footprint: { x: number; z: number }[];
  /** 施設の区画（スタンド中央のフレームでのローカル座標） */
  rect: { lx0: number; lx1: number; lz0: number; lz1: number };
}

export function kyotoLayout(track: CourseTrack): KyotoLayout {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  const f = track.frameAt(st.centerS, 0);
  // スタンドの端からゴール板まで（ウィナーズサークルはスタンドの端とゴール板の間）
  const toFinish = track.diff(track.def.finishS, st.centerS);
  const rect = {
    lx0: -st.length / 2 - 14,
    lx1: Math.max(st.length / 2 + 14, toFinish + 6),
    lz0: -(st.offset + STAND_DEPTH + BACKYARD_DEPTH + 10),
    lz1: -half,
  };
  const inVenue = (x: number, z: number, pad = 0) => {
    const dx = x - f.position.x;
    const dz = z - f.position.z;
    const lx = dx * f.dir.x + dz * f.dir.z;
    const lz = dx * f.right.x + dz * f.right.z;
    return lx > rect.lx0 - pad && lx < rect.lx1 + pad && lz > rect.lz0 - pad && lz < rect.lz1 + pad;
  };
  const footprint = [
    [rect.lx0, rect.lz0],
    [rect.lx1, rect.lz0],
    [rect.lx0, 0],
    [rect.lx1, 0],
  ].map(([lx, lz]) => localToWorld(track, st.centerS, 0, lx, lz));
  return {
    margin: Math.ceil(half + 16),
    keep: (_s, lateral, x, z) => lateral > -(half + OUTER_KEEP) || inVenue(x, z),
    inVenue,
    footprint,
    rect,
  };
}

// ---------------------------------------------------------------- 池・弁天島

/** 水面の揺らぎ用の法線マップ（タイル状に繰り返せる正弦波の重ね合わせ） */
export function rippleNormalMap(): THREE.CanvasTexture {
  const N = 128;
  const c = document.createElement('canvas');
  c.width = N;
  c.height = N;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(N, N);
  const TAU = Math.PI * 2;
  const waves = [
    [1, 2, 0.3, 0.6],
    [3, -1, 1.7, 0.35],
    [-2, 3, 2.9, 0.3],
    [5, 4, 0.8, 0.15],
    [-6, 2, 4.1, 0.12],
  ];
  const height = (u: number, v: number) => waves.reduce((a, [fx, fy, ph, amp]) => a + amp * Math.sin(TAU * (fx * u + fy * v) + ph), 0);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const e = 1 / N;
      const dx = (height(u + e, v) - height(u - e, v)) * 3;
      const dy = (height(u, v + e) - height(u, v - e)) * 3;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * N + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** 1 マスの箱を InstancedMesh にまとめて描く（池の縁石・島の地面など、ブロックの世界に合わせた見た目） */
class CellBoxes {
  private readonly list: { x: number; y: number; z: number; w: number; h: number; d: number; color: number }[] = [];
  add(x: number, y: number, z: number, w: number, h: number, d: number, color: number) {
    this.list.push({ x, y, z, w, h, d, color });
  }
  build(shadows = true): THREE.InstancedMesh | null {
    if (this.list.length === 0) return null;
    const geom = new THREE.BoxGeometry(1, 1, 1);
    geom.translate(0, 0.5, 0);
    const mesh = new THREE.InstancedMesh(geom, new THREE.MeshLambertMaterial({ color: 0xffffff }), this.list.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const c = new THREE.Color();
    this.list.forEach((b, i) => {
      mesh.setMatrixAt(i, m.compose(new THREE.Vector3(b.x, b.y, b.z), q, new THREE.Vector3(b.w, b.h, b.d)));
      mesh.setColorAt(i, c.setHex(b.color));
    });
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    return mesh;
  }
}

/** ブロック風の松（幹と、平たく重ねた枝葉） */
function pine(parent: THREE.Object3D, x: number, y: number, z: number, k = 1, lean = 0) {
  const trunk = lambert(0x6b4a2b);
  const leaf = lambert(0x2f5f35);
  put(parent, box(0.6 * k, 3.2 * k, 0.6 * k, trunk), x, y, z);
  const tiers = [
    [3.8, 2.2, 0],
    [3.0, 3.1, 0.6],
    [2.0, 3.9, 1.1],
  ];
  for (const [w, h, off] of tiers) put(parent, box(w * k, 0.7 * k, w * k * 0.8, leaf), x + lean * off * k, y + h * k, z);
}

/** 石灯籠 */
function lantern(parent: THREE.Object3D, x: number, y: number, z: number) {
  const stone = lambert(0xa9a59b);
  put(parent, box(0.9, 0.3, 0.9, stone), x, y, z);
  put(parent, box(0.35, 1.0, 0.35, stone), x, y + 0.3, z);
  put(parent, box(0.75, 0.6, 0.75, lambert(0xd9d0b0)), x, y + 1.3, z);
  put(parent, box(1.1, 0.25, 1.1, stone), x, y + 1.9, z);
  put(parent, box(0.3, 0.3, 0.3, stone), x, y + 2.15, z);
}

/** 鳥居（ローカル +z の方を向く。幅 w） */
function torii(w: number, h: number): THREE.Group {
  const g = new THREE.Group();
  const red = lambert(0xd8452b);
  const black = lambert(0x222222);
  for (const sx of [-w / 2, w / 2]) put(g, box(0.45, h, 0.45, red), sx, 0, 0);
  put(g, box(w + 0.2, 0.3, 0.35, red), 0, h * 0.72, 0); // 貫
  put(g, box(w + 1.0, 0.35, 0.5, red), 0, h - 0.05, 0); // 島木
  put(g, box(w + 1.8, 0.3, 0.6, black), 0, h + 0.3, 0); // 笠木
  put(g, box(0.25, h * 0.25, 0.25, red), 0, h * 0.72, 0); // 額束
  return g;
}

/** 弁天様の社（祠）。ローカル +z が正面 */
function shrine(): THREE.Group {
  const g = new THREE.Group();
  const stone = lambert(0xb7b2a6);
  const red = lambert(0xd8452b);
  const wall = lambert(0xf2ead8);
  const roof = lambert(0x4f7a68); // 銅板の緑青
  put(g, box(5, 0.5, 4.6, stone), 0, 0, 0); // 基壇
  put(g, box(5.6, 0.25, 0.9, stone), 0, 0, 2.6); // 正面の石段
  put(g, box(3.4, 2.2, 3.0, wall), 0, 0.5, 0); // 本殿の壁
  for (const sx of [-1.7, 1.7]) for (const sz of [-1.5, 1.5]) put(g, box(0.35, 2.3, 0.35, red), sx, 0.5, sz); // 柱
  put(g, box(1.4, 1.5, 0.12, red), 0, 0.6, 1.52); // 扉
  put(g, box(3.9, 0.3, 3.5, red), 0, 2.7, 0); // 軒の下の梁
  // 切妻の屋根（左右 2 枚を傾けて合わせる）
  for (const side of [-1, 1]) {
    const r = box(2.6, 0.3, 4.4, roof);
    r.position.set(side * 1.15, 3.55, 0);
    r.rotation.z = -side * 0.55;
    g.add(r);
  }
  put(g, box(0.5, 0.35, 4.6, roof), 0, 4.05, 0); // 棟
  // 千木（屋根の両端の交差した木）
  for (const sz of [-2.2, 2.2]) {
    for (const side of [-1, 1]) {
      const c = box(0.18, 1.2, 0.18, lambert(0x3a2a1a), false);
      c.position.set(side * 0.25, 4.55, sz);
      c.rotation.z = side * 0.5;
      g.add(c);
    }
  }
  return g;
}

interface PondResult {
  group: THREE.Group;
  water: THREE.MeshPhongMaterial;
}

/** 弁天島の飾り（社・鳥居・灯籠・松）の大きさ。池が広いので島ごと大きめに */
const ISLAND_SCALE = 2;

/**
 * 内馬場の池：コース（芝の端から約 23m）・淀の坂の法面・ピットレーンと厩舎・ターフビジョンを除いた内馬場の大半を水面にする。
 * 岸の線はコースに沿って少し波打たせる。真ん中あたりに弁天島
 */
function buildPond(track: CourseTrack, topAt: TopAt): PondResult | null {
  const half = track.def.trackWidth / 2;
  const pit = track.def.pitLane;
  const st = track.def.stands;
  const L = track.length;
  const TAU = Math.PI * 2;
  // s ごとの岸の位置（中心線からの距離）
  const N = Math.ceil(L);
  const raw = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const s = (i / N) * L;
    let inset = half + 18 + 2.5 * Math.sin((TAU * 5 * s) / L + 0.7) + 1.5 * Math.sin((TAU * 9 * s) / L);
    // ピットレーン・厩舎の裏（厩舎の奥行き 8 ＋ 余裕）
    if (track.pitLateralAt(s) !== null) inset = Math.max(inset, pit.lateral + pit.width / 2 + 8 + 10);
    // ターフビジョンの裏（支柱・控えの梁 ＋ 余裕）
    if (Math.abs(track.diff(s, st.centerS)) < SCREEN_W / 2 + 16) inset = Math.max(inset, SCREEN_LATERAL + 12);
    raw[i] = inset;
  }
  // 段差をなめらかに（近くの最大 → 平均）
  const R = 14;
  const maxed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let m = 0;
    for (let k = -R; k <= R; k++) m = Math.max(m, raw[(i + k + N) % N]);
    maxed[i] = m;
  }
  const inset = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let a = 0;
    for (let k = -R; k <= R; k++) a += maxed[(i + k + N) % N];
    inset[i] = a / (2 * R + 1);
  }
  const insetAt = (s: number) => inset[Math.floor((track.wrap(s) / L) * N) % N];

  // 水面のマス（内馬場の範囲だけ調べる）
  const ext = track.extent();
  const gx0 = Math.floor(ext.minX);
  const gz0 = Math.floor(ext.minZ);
  const GW = Math.ceil(ext.maxX) - gx0;
  const GD = Math.ceil(ext.maxZ) - gz0;
  const grid = new Uint8Array(GW * GD);
  let sx = 0;
  let sz = 0;
  let n = 0;
  for (let iz = 0; iz < GD; iz++) {
    for (let ix = 0; ix < GW; ix++) {
      const x = gx0 + ix + 0.5;
      const z = gz0 + iz + 0.5;
      const p = track.project(x, z);
      if (p.lateral <= insetAt(p.s) || !track.insideLoop(x, z) || topAt(x, z) !== 0) continue;
      grid[iz * GW + ix] = 1;
      sx += x;
      sz += z;
      n++;
    }
  }
  if (n < 100) return null;
  const isWater = (x: number, z: number) => {
    const ix = Math.floor(x) - gx0;
    const iz = Math.floor(z) - gz0;
    return ix >= 0 && iz >= 0 && ix < GW && iz < GD && grid[iz * GW + ix] === 1;
  };

  // 弁天島：水面の重心から少しスタンド寄り。島の外周 ＋ 余裕が全部水面に入るまで中心へ寄せる・縮める
  const toStand = track.frameAt(st.centerS, 0).right.clone().multiplyScalar(-1);
  let ri = 22;
  let ix = sx / n + toStand.x * 12;
  let iz = sz / n + toStand.z * 12;
  const islandFits = (cx: number, cz: number, r: number) => {
    for (let k = 0; k < 32; k++) {
      const t = (k / 32) * TAU;
      if (!isWater(cx + Math.cos(t) * (r + 6), cz + Math.sin(t) * (r + 6))) return false;
    }
    return true;
  };
  for (let i = 0; i < 12 && !islandFits(ix, iz, ri); i++) {
    if (i < 6) {
      ix -= toStand.x * 3;
      iz -= toStand.z * 3;
    } else ri *= 0.9;
  }
  const islandR = (x: number, z: number) => {
    const t = Math.atan2(z - iz, x - ix);
    return Math.hypot(x - ix, z - iz) / (ri * (1 + 0.1 * Math.sin(4 * t + 1)));
  };

  const group = new THREE.Group();
  group.name = 'kyoto-pond';
  const WATER_Y = 0.12;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const quad = (x0: number, x1: number, z0: number, z1: number) => {
    const base = pos.length / 3;
    pos.push(x0, WATER_Y, z0, x0, WATER_Y, z1, x1, WATER_Y, z1, x1, WATER_Y, z0);
    uv.push(x0 / 24, z0 / 24, x0 / 24, z1 / 24, x1 / 24, z1 / 24, x1 / 24, z0 / 24);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const curb = new CellBoxes();
  const island = new CellBoxes();
  const stones = [0x9c978c, 0xb1ab9e, 0x8a867c, 0xc2b9a3];
  const shore: { x: number; z: number }[] = [];
  for (let gz = 0; gz < GD; gz++) {
    const z = gz0 + gz;
    let run: number | null = null; // 水面のマスが続いている始まり（x は負にもなるので null で「なし」）
    for (let gx = 0; gx <= GW; gx++) {
      const x = gx0 + gx;
      const px = x + 0.5;
      const pz = z + 0.5;
      const water = gx < GW && grid[gz * GW + gx] === 1;
      const ir = islandR(px, pz);
      const open = water && ir > 1;
      if (open && run === null) run = x;
      if (!open && run !== null) {
        quad(run, x, z, z + 1);
        run = null;
      }
      if (gx >= GW) continue;
      if (water && ir <= 1) {
        // 島：外周は砂浜、内側は一段高い芝
        const inner = ir < 0.8;
        island.add(px, 0, pz, 1, inner ? 0.9 : 0.45, 1, inner ? ((x + z) % 2 === 0 ? 0x5f9f35 : 0x579631) : 0xd8c9a0);
      } else if (!water) {
        // 池の縁：水面に接するマスに石の縁石（京都の庭園風に色を少しずつ変える）
        let edge = false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          if (isWater(px + dx, pz + dz)) edge = true;
        }
        if (edge) {
          curb.add(px, 0, pz, 1, 0.28, 1, stones[Math.abs(x * 7 + z * 13) % stones.length]);
          shore.push({ x: px, z: pz });
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const water = new THREE.MeshPhongMaterial({
    color: 0x3f8f98,
    emissive: 0x0c2a33,
    specular: 0x6f8f9c,
    shininess: 45,
    normalMap: rippleNormalMap(),
    normalScale: new THREE.Vector2(0.35, 0.35),
    transparent: true,
    opacity: 0.92,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const waterMesh = new THREE.Mesh(g, water);
  waterMesh.receiveShadow = true;
  group.add(waterMesh);
  for (const m of [curb.build(false), island.build()]) if (m) group.add(m);

  // --- 太鼓橋：島からいちばん近い岸へ（スタンドの方を少し優先）。鳥居と社もその向きに ---
  let best = { len: Infinity, angle: Math.atan2(toStand.z, toStand.x) };
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * TAU;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    let d = ri * 0.95;
    while (d < 200 && isWater(ix + dx * d, iz + dz * d)) d += 0.5;
    const len = d - ri * 0.95;
    const score = len * (1.15 - 0.3 * (dx * toStand.x + dz * toStand.z));
    if (d < 200 && score < best.len) best = { len: score, angle: a };
  }
  const dirX = Math.cos(best.angle);
  const dirZ = Math.sin(best.angle);
  // 向き：ローカル -z が橋の方向（rotation.y = θ で -z → (-sinθ, -cosθ)）
  const faceRot = Math.atan2(-dirX, -dirZ);

  // --- 弁天島の上：社・鳥居・松・灯籠（島の中心に置いたグループを ISLAND_SCALE 倍） ---
  const top = 0.9;
  const deco = new THREE.Group();
  deco.position.set(ix, top, iz);
  deco.rotation.y = faceRot;
  deco.scale.setScalar(ISLAND_SCALE);
  const r = (ri * 0.8) / ISLAND_SCALE; // 飾りを置ける半径（グループの中の単位）
  const sh = shrine();
  sh.position.set(0, 0, r * 0.15);
  sh.rotation.y = Math.PI; // 社の正面（ローカル +z）を橋の方（-z）へ
  deco.add(sh);
  const tr = torii(3.2, 3.6);
  tr.position.set(0, 0, -r * 0.62);
  deco.add(tr);
  lantern(deco, -2.2, 0, -r * 0.38);
  lantern(deco, 2.2, 0, -r * 0.38);
  pine(deco, -r * 0.6, 0, r * 0.25, 1.1, 1);
  pine(deco, r * 0.62, 0, r * 0.1, 0.9, -1);
  pine(deco, r * 0.2, 0, r * 0.7, 0.8, 1);
  pine(deco, -r * 0.3, 0, r * 0.72, 0.75, -1);
  for (const [dx, dz] of [[-0.55, -0.25], [0.55, -0.3], [-0.65, 0.5], [0.5, 0.5]]) {
    put(deco, box(1.4, 0.9, 1.2, lambert(0x3f7f3a)), dx * r, 0, dz * r);
  }
  group.add(deco);

  // --- 太鼓橋（朱塗りの反り橋）：島の縁から岸まで ---
  let start = ri * 0.9;
  let end = start;
  while (end < 200 && isWater(ix + dirX * end, iz + dirZ * end)) end += 0.5;
  end += 0.8;
  const len = end - start;
  if (len > 2 && len < 120) {
    const bridge = new THREE.Group();
    bridge.position.set(ix + dirX * start, 0, iz + dirZ * start);
    bridge.rotation.y = faceRot;
    const red = lambert(0xd8452b);
    const deck = lambert(0x8a5a3a);
    const rise = Math.min(2.6, 0.9 + len * 0.08);
    const steps = Math.ceil(len / 0.8);
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) / steps;
      const z = -t * len;
      const y = 0.35 + Math.sin(Math.PI * t) * rise;
      const slope = Math.cos(Math.PI * t) * rise * (Math.PI / len);
      const plank = box(2.8, 0.25, len / steps + 0.08, deck);
      plank.position.set(0, y, z);
      plank.rotation.x = Math.atan(slope);
      bridge.add(plank);
      if (i % 2 === 0) for (const sx of [-1.4, 1.4]) put(bridge, box(0.18, 0.9, 0.18, red), sx, y, z);
      for (const sx of [-1.4, 1.4]) {
        const rail = box(0.14, 0.14, len / steps + 0.1, red, false);
        rail.position.set(sx, y + 0.9, z);
        rail.rotation.x = Math.atan(slope);
        bridge.add(rail);
      }
    }
    // 橋脚
    for (let t = 0.2; t < 0.95; t += 0.25) put(bridge, box(0.5, 0.35 + Math.sin(Math.PI * t) * rise, 0.5, red), 0, 0, -t * len);
    group.add(bridge);
    start = end;
  }

  // 岸の松と灯籠（コース・ピット・スクリーンから離れた所だけ、間隔をあけて）
  let last = { x: Infinity, z: Infinity };
  shore.forEach((p, i) => {
    if (i % 7 !== 0 || Math.hypot(p.x - last.x, p.z - last.z) < 26) return;
    const pr = track.project(p.x, p.z);
    if (pr.lateral < half + 10 || (track.pitLateralAt(pr.s) !== null && pr.lateral < pit.lateral + 24)) return;
    if (Math.abs(track.diff(pr.s, st.centerS)) < SCREEN_W / 2 + 10 && pr.lateral < SCREEN_LATERAL + 12) return;
    // 岸の外側（陸）へ少し寄せる
    const out = 1.6 / Math.max(1, Math.hypot(p.x - ix, p.z - iz));
    const x = p.x + (p.x - ix) * out;
    const z = p.z + (p.z - iz) * out;
    if (isWater(x, z)) return;
    last = p;
    if (Math.floor(i / 7) % 3 === 1) lantern(group, x, topAt(x, z), z);
    else pine(group, x, topAt(x, z), z, 1 + (i % 3) * 0.12, i % 2 ? 1 : -1);
  });

  return { group, water };
}

// ---------------------------------------------------------------- ターフビジョン

/** 横長の大型スクリーン（約 4:1）。左に中継映像（16:9）、右に順位・ラップ表示（turfVision.ts） */
const SCREEN_W = 68;
const SCREEN_H = 17;
const SCREEN_BOTTOM = 8;

// ---------------------------------------------------------------- ウィナーズサークル

function textPlane(lines: [string, string, number][], w: number, h: number, bg: string): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = Math.round((512 * h) / w);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = '#d8b94a';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, c.width - 16, c.height - 16);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach(([text, color, y]) => {
    ctx.fillStyle = color;
    ctx.font = `bold ${Math.round(c.height * (y > 0.5 ? 0.18 : 0.3))}px system-ui, sans-serif`;
    ctx.fillText(text, c.width / 2, c.height * y);
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: tex }));
}

function buildWinnersCircle(track: CourseTrack, topAt: TopAt): { group: THREE.Group; x: number; z: number; r: number } {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  // スタンドの端（ゴール側）とゴール板の間。外ラチと観客の通路（エプロン）より外
  const standEnd = st.centerS + st.length / 2;
  const s = track.wrap(standEnd + Math.max(10, track.diff(track.def.finishS, standEnd) * 0.45));
  const R = 8;
  const lateral = -(half + 14 + R * 0.6);
  const f = track.frameAt(s, lateral);
  const g = frameGroup(track, s, lateral, topAt(f.position.x, f.position.z));
  g.name = 'winners-circle';
  const paving = new THREE.Mesh(new THREE.CylinderGeometry(R + 1.6, R + 1.6, 0.14, 40), lambert(0xe6dfcf));
  paving.position.y = 0.07;
  paving.receiveShadow = true;
  g.add(paving);
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.6, R - 0.6, 0.18, 40), lambert(0xffffff));
  ring.position.y = 0.09;
  g.add(ring);
  const lawn = new THREE.Mesh(new THREE.CylinderGeometry(R - 1.1, R - 1.1, 0.22, 40), lambert(0x4f9a3a));
  lawn.position.y = 0.11;
  lawn.receiveShadow = true;
  g.add(lawn);
  // 芝の中に馬蹄形の白線と、表彰台
  const shoe = new THREE.Mesh(new THREE.TorusGeometry(R * 0.45, 0.16, 6, 32, Math.PI * 1.4), lambert(0xffffff));
  shoe.rotation.x = -Math.PI / 2;
  shoe.rotation.z = Math.PI * 0.8;
  shoe.position.y = 0.24;
  g.add(shoe);
  const podium = lambert(0xf4f1ea);
  put(g, box(3, 0.9, 2, podium), 0, 0.2, -R * 0.35);
  put(g, box(2.6, 0.55, 1.8, podium), -3, 0.2, -R * 0.35);
  put(g, box(2.6, 0.35, 1.8, podium), 3, 0.2, -R * 0.35);
  // 花壇（外周をぐるりと。コース側は出入り口として空ける）
  const flowers = [0xe8384f, 0xffd23a, 0xffffff, 0xf07fb0, 0xff8c2a];
  const beds = new CellBoxes();
  for (let k = 0; k < 44; k++) {
    const t = (k / 44) * Math.PI * 2;
    if (Math.sin(t) > 0.82) continue; // コース側（+z）
    const x = Math.cos(t) * (R + 0.9);
    const z = Math.sin(t) * (R + 0.9);
    beds.add(x, 0.14, z, 1.1, 0.35, 1.1, 0x3d7a33);
    beds.add(x, 0.49, z, 0.9, 0.22, 0.9, flowers[k % flowers.length]);
  }
  const bedMesh = beds.build(false);
  if (bedMesh) g.add(bedMesh);
  // 背景のボード（コース・スタンドの方を向く）
  put(g, box(12, 0.5, 1, lambert(0x2b2b2b)), 0, 0, -R - 2.4);
  for (const x of [-5.6, 5.6]) put(g, box(0.5, 4.6, 0.5, lambert(0xd8b94a)), x, 0, -R - 2.4);
  const board = textPlane(
    [
      ["WINNER'S CIRCLE", '#ffd23a', 0.38],
      ['京都競馬場  ウィナーズサークル', '#ffffff', 0.74],
    ],
    10.6,
    3.4,
    '#0d3b2a',
  );
  board.position.set(0, 2.6, -R - 1.85);
  g.add(board);
  // スタンドのエプロン（ゴール側の端）へつながる舗装の通路
  const pathLen = Math.max(0, track.diff(s, standEnd) - R + 1);
  const path = new THREE.Mesh(new THREE.BoxGeometry(pathLen, 0.12, 3), lambert(0xd5cdb9));
  path.position.set(-pathLen / 2 - R + 1, 0.06, R * 0.6 - 1);
  path.receiveShadow = true;
  g.add(path);
  return { group: g, x: f.position.x, z: f.position.z, r: R + 3 };
}

// ---------------------------------------------------------------- スタンド背面

function windowBands(parent: THREE.Object3D, w: number, h: number, z: number, x = 0) {
  const glass = lambert(0x35546f);
  for (let y = 2; y < h - 1.5; y += 4) put(parent, box(w - 2, 1.6, 0.3, glass, false), x, y, z);
}

function buildBackyard(track: CourseTrack, topAt: TopAt): { group: THREE.Group; rect: { x0: number; x1: number; z0: number; z1: number } } {
  const st = track.def.stands;
  const f = track.frameAt(st.centerS, 0);
  const g = frameGroup(track, st.centerS, 0, topAt(f.position.x, f.position.z));
  g.name = 'kyoto-backyard';
  const L = st.length;
  // スタンドの裏の壁（buildStands：最前列から 14 段 × 2 ＋ 壁 1.5）
  const back = st.offset + STAND_DEPTH;
  const concrete = lambert(0xd9d4c8);
  const dark = lambert(0x8f8a80);
  // コンコース棟（スタンドの裏にくっつく 3 階建て）
  const cDepth = 14;
  const cH = 15;
  put(g, box(L, cH, cDepth, concrete), 0, 0, -(back + cDepth / 2));
  windowBands(g, L, cH, -(back + cDepth) - 0.1);
  put(g, box(L + 1, 0.8, cDepth + 1, dark), 0, cH, -(back + cDepth / 2)); // 屋上のパラペット
  // 屋上の設備
  for (let x = -L / 2 + 12; x < L / 2 - 8; x += 26) put(g, box(5, 2, 4, lambert(0xb9b5ab)), x, cH + 0.8, -(back + cDepth / 2));
  // 1 階のピロティ（列柱）と庇
  const colZ = -(back + cDepth + 4);
  for (let x = -L / 2 + 4; x <= L / 2 - 4; x += 8) if (Math.abs(x) > 17) put(g, box(0.9, 6, 0.9, concrete), x, 0, colZ);
  put(g, box(L - 4, 0.6, 5, lambert(0xece8de)), 0, 6, -(back + cDepth + 2.3));
  // 中央のエントランス棟（ガラスのアトリウム）
  const eW = 30;
  const eD = 10;
  const eZ = -(back + cDepth + 4 + eD / 2);
  put(g, box(eW, 20, eD, lambert(0x4d6f8c)), 0, 0, eZ);
  for (let x = -eW / 2; x <= eW / 2; x += 3) put(g, box(0.25, 20, 0.3, lambert(0xe8e8e8), false), x, 0, eZ - eD / 2 - 0.1);
  put(g, box(eW + 4, 1.2, eD + 4, lambert(0xf0ede6)), 0, 20, eZ);
  const name = textPlane([['KYOTO RACECOURSE', '#ffffff', 0.38], ['京都競馬場', '#ffd23a', 0.76]], 20, 3.4, '#1d3a2c');
  name.rotation.y = Math.PI; // 敷地の外（ローカル -z）から読めるように
  name.position.set(0, 16, eZ - eD / 2 - 0.3);
  g.add(name);
  // 広場（舗装）と旗竿
  const plazaD = 26;
  const plazaZ = -(back + cDepth + plazaD / 2);
  const plaza = new THREE.Mesh(new THREE.BoxGeometry(L + 8, 0.1, plazaD), lambert(0xc9c2b2));
  plaza.position.set(0, 0.05, plazaZ);
  plaza.receiveShadow = true;
  g.add(plaza);
  const flagColors = [0xd8452b, 0xffd23a, 0x2e5aa8, 0x1f8f4f, 0xffffff];
  flagColors.forEach((c, i) => {
    const x = eW / 2 + 6 + i * 4;
    for (const side of [-1, 1]) {
      put(g, box(0.25, 12, 0.25, lambert(0xdddddd), false), side * x, 0, plazaZ - plazaD / 2 + 3);
      put(g, box(2.2, 1.3, 0.1, lambert(c), false), side * x + side * 1.2, 10.4, plazaZ - plazaD / 2 + 3);
    }
  });
  // パドック（スタンドの裏、ゴールの反対側寄り）：楕円の周回路と白い柵、中央の芝
  const pX = -L / 2 + 30;
  const pZ = plazaZ - 2;
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.16, 36), lambert(0xa7835a));
  ring.scale.set(18, 1, 9);
  ring.position.set(pX, 0.12, pZ);
  ring.receiveShadow = true;
  g.add(ring);
  const lawnP = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.2, 36), lambert(0x5f9f35));
  lawnP.scale.set(13.5, 1, 5);
  lawnP.position.set(pX, 0.14, pZ);
  g.add(lawnP);
  const rail = new CellBoxes();
  for (let k = 0; k < 64; k++) {
    const t = (k / 64) * Math.PI * 2;
    rail.add(pX + Math.cos(t) * 18.6, 0, pZ + Math.sin(t) * 9.6, 0.25, 1.1, 0.25, 0xffffff);
    rail.add(pX + Math.cos(t) * 18.6, 1.0, pZ + Math.sin(t) * 9.6, 1.9, 0.15, 0.2, 0xffffff);
  }
  // CellBoxes はワールド座標向けなので、ローカルのグループに入れる（回転・位置はグループが持つ）
  const railMesh = rail.build(false);
  if (railMesh) g.add(railMesh);
  pine(g, pX, 0.2, pZ, 1.2, 0);
  // パドックの観覧席（段々）
  for (let k = 0; k < 3; k++) put(g, box(34, 0.6 + k * 0.6, 2, concrete), pX, 0, pZ - 11.5 - k * 2);

  // 範囲（ワールド座標の箱）
  const corners = [
    [-L / 2 - 4, -st.offset + 4],
    [L / 2 + 4, -st.offset + 4],
    [-L / 2 - 4, -(back + cDepth + plazaD + 4)],
    [L / 2 + 4, -(back + cDepth + plazaD + 4)],
  ].map(([lx, lz]) => localToWorld(track, st.centerS, 0, lx, lz));
  return {
    group: g,
    rect: {
      x0: Math.min(...corners.map((c) => c.x)),
      x1: Math.max(...corners.map((c) => c.x)),
      z0: Math.min(...corners.map((c) => c.z)),
      z1: Math.max(...corners.map((c) => c.z)),
    },
  };
}

// ---------------------------------------------------------------- 外ラチの外の植栽

/**
 * 木は外ラチのすぐ外に 2 列（敷地の縁＝地面を描く範囲の内側）。施設の区画は外周（後ろと両脇）に植える
 */
function buildTreeBelt(track: CourseTrack, topAt: TopAt, layout: KyotoLayout): THREE.Group {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const spots: { x: number; z: number; k: number; c: number }[] = [];
  const colors = [0x4c8f3a, 0x2f6b30, 0x3a7d34, 0x356f2f];
  const add = (x: number, z: number, k: number) => spots.push({ x, z, k, c: colors[Math.floor(rand() * colors.length)] });
  // コースの外側 2 列（ずらして植える）。施設の区画（スタンド側）は除く
  TREE_ROWS.forEach((row, r) => {
    for (let s = r * 2.4; s < track.length; s += 4.8) {
      const lateral = -(half + row + (rand() - 0.5) * 0.8);
      const p = track.frameAt(s + (rand() - 0.5) * 1.2, lateral).position;
      if (layout.inVenue(p.x, p.z, 3)) continue;
      add(p.x, p.z, 0.85 + rand() * 0.45);
    }
  });
  // 施設の区画の外周（後ろの辺と両脇の辺）：区画の縁から 3 ブロック内側
  const { lx0, lx1, lz0, lz1 } = layout.rect;
  const edge = (lx: number, lz: number) => {
    const p = localToWorld(track, st.centerS, 0, lx, lz);
    add(p.x, p.z, 0.9 + rand() * 0.4);
  };
  for (let lx = lx0 + 3; lx <= lx1 - 3; lx += 5) edge(lx + (rand() - 0.5), lz0 + 3);
  for (let lz = lz0 + 8; lz <= lz1 - 6; lz += 5) {
    edge(lx0 + 3, lz + (rand() - 0.5));
    edge(lx1 - 3, lz + (rand() - 0.5));
  }

  const trunks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 4, 1), lambert(0x6b4a2b), spots.length);
  const leaves = new THREE.InstancedMesh(new THREE.BoxGeometry(4, 4, 4), lambert(0xffffff), spots.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const c = new THREE.Color();
  spots.forEach(({ x, z, k, c: col }, i) => {
    const y = topAt(x, z);
    trunks.setMatrixAt(i, m.compose(new THREE.Vector3(x, y + 2 * k, z), q, new THREE.Vector3(k, k, k)));
    leaves.setMatrixAt(i, m.compose(new THREE.Vector3(x, y + 5.5 * k, z), q, new THREE.Vector3(k, k, k)));
    leaves.setColorAt(i, c.setHex(col));
  });
  const g = new THREE.Group();
  g.name = 'kyoto-trees';
  for (const mesh of [trunks, leaves]) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  return g;
}

// ---------------------------------------------------------------- まとめ

export type KyotoVenue = Venue;

export function buildKyotoVenue(track: CourseTrack, topAt: TopAt, layout: KyotoLayout): Venue {
  const group = new THREE.Group();
  group.name = 'kyoto-venue';
  const pond = buildPond(track, topAt);
  if (pond) group.add(pond.group);
  // ターフビジョン：スタンド中央の正面、厩舎のずっと裏（中継俯瞰のカメラより奥）
  const screen = new TurfVisionScreen(track, topAt, {
    s: track.def.stands.centerS,
    lateral: SCREEN_LATERAL,
    width: SCREEN_W,
    height: SCREEN_H,
    bottom: SCREEN_BOTTOM,
    sign: 'KYOTO RACECOURSE  TURF VISION',
    heading: '京都競馬場',
    welcome: ['KYOTO RACECOURSE', '京都競馬場へようこそ'],
  });
  group.add(screen.group);
  group.add(buildWinnersCircle(track, topAt).group);
  group.add(buildBackyard(track, topAt).group);
  group.add(buildTreeBelt(track, topAt, layout));
  const hideInVideo: THREE.Object3D[] = [];

  return {
    group,
    screenCenter: screen.center.clone(),
    hideInVideo,
    update(dt, renderer, scene, viewer, race, live) {
      // 水面の揺らぎ
      if (pond?.water.normalMap) {
        pond.water.normalMap.offset.x += dt * 0.012;
        pond.water.normalMap.offset.y += dt * 0.007;
      }
      screen.update(dt, renderer, scene, viewer, race, live, hideInVideo);
    },
  };
}
