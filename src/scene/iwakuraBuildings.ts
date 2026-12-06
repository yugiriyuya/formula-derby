import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CourseTrack } from '../course/CourseTrack';
import { facingGroup, TurfVisionScreen } from './turfVision';
import { boundOf, Boxes, FadeUnit, meshesOf, obbOfObject, Occupancy, type Obb } from './venueKit';
import { seededRandom } from './spectators';
import { TUNNEL_H } from './monaco';

/**
 * 岩倉の建物・地形のディテール：
 *  - 国立京都国際会館風の建物（逆台形と台形を重ねた合掌造り風の打ち放しコンクリート、斜めの柱）。大型スクリーンを正面の壁に貼り付ける
 *  - ザ・プリンス京都宝ヶ池風のピット棟（円形・中庭付きの低層ホテル）と、厩舎（ピット）の裏の白い庇
 *  - 同志社中高のキャンパス（南グラウンド・テニスコート・赤レンガとグレーの瓦屋根の校舎・体育館・並木道）
 *  - 狐坂トンネルを覆う山（トンネルの上と両脇を盛り上げた地形と森）
 */

type TopAt = (x: number, z: number) => number;

/** 地図の縮尺（originals.ts と同じ）と、地図の中心（ワールドの原点） */
/** 秋の色：紅葉（赤・橙）・黄葉（イチョウ）・常緑、秋の山肌 */
export const AUTUMN = {
  maple: [0xc0392b, 0xb83224, 0xd1452c, 0xd9772b, 0xe08a2e],
  ginkgo: [0xe6b822, 0xf0c93a, 0xd8a91c, 0xf2d04a],
  evergreen: [0x2d5a30, 0x24502a, 0x3a6633, 0x1f4a28],
  slope: [0x7a7a3a, 0x6f7b38, 0x8a6e3a, 0x5f6e34, 0x556a30],
};
/** 紅葉・黄葉の葉の色をひとつ（赤・橙が多め、ときどき黄） */
export const autumnLeaf = (rand: () => number) =>
  rand() < 0.65 ? AUTUMN.maple[Math.floor(rand() * AUTUMN.maple.length)] : AUTUMN.ginkgo[Math.floor(rand() * AUTUMN.ginkgo.length)];

export const MAP = { scale: 0.72, cx: 490, cy: 384.5, mpb: 1.25 };
/** 地図の px → ワールド（ブロック） */
export const px = (x: number, y: number) => ({ x: ((x - MAP.cx) * MAP.scale) / MAP.mpb, z: ((y - MAP.cy) * MAP.scale) / MAP.mpb });
export const pxLen = (l: number) => (l * MAP.scale) / MAP.mpb;
/** ワールド（ブロック）→ 地図の px */
export const toPx = (x: number, z: number) => ({ x: (x * MAP.mpb) / MAP.scale + MAP.cx, y: (z * MAP.mpb) / MAP.scale + MAP.cy });

const lambert = (color: number) => new THREE.MeshLambertMaterial({ color });

/** グループに箱を置く小さな道具（足元 y・中心 x, z、x 軸まわりの傾き） */
/**
 * 建物を組み立てた箱（1 つずつのメッシュ）を、素材ごとに 1 つのメッシュにまとめる（描画の回数を減らす）。
 * 見た目と透かし（素材の不透明度）はそのまま
 */
function mergeStatic(g: THREE.Object3D) {
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const olds: THREE.Mesh[] = [];
  g.updateMatrixWorld(true);
  const parentWorld = g.matrixWorld.clone();
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material)) return;
    const mat = m.material as THREE.Material;
    if ((mat as THREE.MeshLambertMaterial).map || mat.transparent) return;
    // g から見た変換をジオメトリに焼き込む
    const local = parentWorld.clone().invert().multiply(m.matrixWorld);
    let geo = m.geometry.clone().applyMatrix4(local);
    if (geo.index) geo = geo.toNonIndexed();
    geo.deleteAttribute('uv');
    let list = groups.get(mat);
    if (!list) groups.set(mat, (list = []));
    list.push(geo);
    olds.push(m);
  });
  if (olds.length < 4) return;
  for (const m of olds) {
    m.parent?.remove(m);
    m.geometry.dispose();
  }
  for (const [mat, list] of groups) {
    const merged = mergeGeometries(list, false);
    for (const geo of list) geo.dispose();
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  }
}

function adder(g: THREE.Object3D) {
  return (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, rx = 0, rz = 0, cast = true) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y + h / 2, z);
    b.rotation.set(rx, 0, rz);
    b.castShadow = cast;
    b.receiveShadow = true;
    g.add(b);
    return b;
  };
}

// ---------------------------------------------------------------- 国立京都国際会館

export interface Kaikan {
  group: THREE.Group;
  screen: TurfVisionScreen;
  fader: FadeUnit;
}

/**
 * 国際会館：ホームストレートの内側、ピットの裏（正面がスタンドの方）。
 * 下は外へ傾いて広がる逆台形、上は内へ傾く台形を重ねた合掌造り風の打ち放しコンクリート。正面の斜めの柱の間に大型スクリーンを貼る
 */
export function buildKaikan(
  track: CourseTrack,
  topAt: TopAt,
  occ: Occupancy,
  at: { s: number; front: number },
  screenSpec: { width: number; height: number; bottom: number; lift: number },
): Kaikan {
  const W = 90;
  const D = 34;
  const H1 = 22; // 下の逆台形
  const H2 = 11; // 上の台形
  const t = 0.36; // 壁の傾き（rad）
  const lateral = at.front + D / 2;
  const f = track.frameAt(at.s, lateral);
  const base = topAt(f.position.x, f.position.z);
  const g = facingGroup(track, at.s, lateral, base);
  g.name = 'iwakura-kaikan';
  const add = adder(g);
  const concrete = lambert(0xbab4a6);
  const concreteDark = lambert(0x9f998c);
  const glass = lambert(0x3a4a58);
  const roof = lambert(0x8a8478);
  // ローカル -z = 正面（スタンド側）。足元の基壇
  add(W + 6, 3, D + 4, concreteDark, 0, 0, 0);
  const y0 = 3;
  const zf = -D / 2 + 5; // 下の壁の足元（正面）
  const zb = D / 2 - 5;
  const lean = Math.sin(t) * H1;
  const hy = Math.cos(t) * H1;
  // 逆台形：正面の壁は上ほど前へ、裏の壁は上ほど後ろへ
  add(W, H1, 1.4, concrete, 0, y0 + hy / 2 - H1 / 2, zf - lean / 2, -t);
  add(W, H1, 1.4, concrete, 0, y0 + hy / 2 - H1 / 2, zb + lean / 2, t);
  // 両端の妻壁と、中の床
  for (const sx of [-W / 2, W / 2]) add(1.4, hy, zb - zf + lean * 2, concreteDark, sx, y0, (zf + zb) / 2);
  add(W, 1, zb - zf + lean * 2, concreteDark, 0, y0 + hy, (zf + zb) / 2);
  // 正面の斜めの柱（合掌の柱）と、窓の帯（どちらも壁と同じ傾き）
  for (let x = -W / 2 + 3; x <= W / 2 - 3; x += 5) add(1.1, H1 + 1, 1.2, concreteDark, x, y0 + hy / 2 - (H1 + 1) / 2, zf - lean / 2 - 0.9, -t);
  for (let k = 1; k < 5; k++) {
    const r = k / 5;
    add(W - 1, 1.2, 0.4, glass, 0, y0 + hy * r - 0.6, zf - lean * r - 0.75, -t);
    add(W - 1, 1.2, 0.4, glass, 0, y0 + hy * r - 0.6, zb + lean * r + 0.75, t);
  }
  // 上の台形（内へ傾く）を 3 つ並べ、真ん中を高く（合掌造りの屋根が連なる姿）
  const topY = y0 + hy + 1;
  const zf2 = zf - lean;
  const zb2 = zb + lean;
  for (const [cx, w, h] of [[-W / 3, W / 3 - 2, H2], [0, W / 3 - 2, H2 + 5], [W / 3, W / 3 - 2, H2]]) {
    // 上の段は内へ強く傾けて、合掌造りのような尖った台形に
    const t2 = 0.62;
    const lean2 = Math.sin(t2) * h;
    const hy2 = Math.cos(t2) * h;
    add(w, h, 1.2, roof, cx, topY + hy2 / 2 - h / 2, zf2 + 2 + lean2 / 2, t2);
    add(w, h, 1.2, roof, cx, topY + hy2 / 2 - h / 2, zb2 - 2 - lean2 / 2, -t2);
    add(w, 1, zb2 - zf2 - 4 - lean2 * 2, concreteDark, cx, topY + hy2, (zf2 + zb2) / 2);
    for (const sx of [-w / 2, w / 2]) add(0.8, hy2, zb2 - zf2 - 4, concreteDark, cx + sx, topY, (zf2 + zb2) / 2);
  }
  // スクリーンを貼る正面の壁（斜めの壁の前に、まっすぐ立つコンクリートの壁）
  const sw = screenSpec.width + 6;
  const wallZ = zf - lean - 1.2;
  const sb = screenSpec.bottom + screenSpec.lift;
  add(sw, sb + screenSpec.height + 5 - y0, 2, concrete, 0, y0, wallZ);
  // スクリーンの裏（ローカル +z 側）を壁の正面（wallZ - 1）にくっつける。ローカル z はそのまま横位置の差（+z = 内側）
  const screen = new TurfVisionScreen(track, topAt, {
    s: at.s,
    lateral: lateral + wallZ - 1 - 1.3,
    width: screenSpec.width,
    height: screenSpec.height,
    bottom: sb,
    sign: 'IWAKURA  TURF VISION',
    heading: '岩倉',
    welcome: ['IWAKURA', '宝が池へようこそ'],
    wallMounted: true,
  });
  occ.take(f.position.x, f.position.z, Math.atan2(-f.dir.z, f.dir.x), W + 10, D + lean * 2 + 10, 1);
  const fader = new FadeUnit(meshesOf(g, screen.group), [obbOfObject(g)]);
  return { group: g, screen, fader };
}

// ---------------------------------------------------------------- ザ・プリンス京都宝ヶ池風のピット棟

/** 円形・中庭付きの低層ホテル（ピットの入口側の裏）と、厩舎（ピット）の裏に沿った白い庇 */
export function buildPrince(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; fader: FadeUnit } {
  const pit = track.def.pitLane;
  const g = new THREE.Group();
  g.name = 'iwakura-prince';
  // 円形の棟：ピットレーンの入口のあたり、厩舎の裏
  const R = 12;
  const s = track.wrap(pit.garageStart - 26);
  const lateral = pit.lateral + pit.width / 2 + 0.5 + 8 + R + 3;
  const f = track.frameAt(s, lateral);
  const base = topAt(f.position.x, f.position.z);
  const ring = new THREE.Group();
  ring.position.set(f.position.x, base, f.position.z);
  const add = adder(ring);
  const wall = lambert(0xf2eee4);
  const glass = lambert(0x3a4a58);
  const trim = lambert(0xd8d2c2);
  const N = 28;
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2;
    const seg = new THREE.Group();
    seg.position.set(Math.cos(a) * R, 0, Math.sin(a) * R);
    seg.rotation.y = -a;
    const sa = adder(seg);
    const chord = 2 * R * Math.sin(Math.PI / N) + 0.3;
    sa(5, 10, chord, wall, 0, 0, 0);
    for (let y = 1.3; y < 9; y += 2.8) sa(5.2, 1.2, chord + 0.05, glass, 0, y, 0);
    for (let y = 3.6; y < 9; y += 2.8) sa(1, 0.2, chord, trim, 2.9, y, 0); // バルコニーの手すり（外側）
    sa(6, 0.6, chord + 0.1, trim, 0, 10, 0);
    ring.add(seg);
  }
  // 中庭の芝と木、正面の車寄せ
  add(R * 2 - 6, 0.15, R * 2 - 6, lambert(0x5f9f35), 0, 0, 0, 0, 0, false);
  add(1, 3, 1, lambert(0x6b4a2b), 0, 0, 0);
  add(5, 4, 5, lambert(0x3f7f3a), 0, 3, 0);
  g.add(ring);
  occ.take(f.position.x, f.position.z, 0, R * 2 + 8, R * 2 + 8, 1);
  // 厩舎（ピット）の裏の白い庇（ホテルのような洗練されたピット棟の屋根）
  const canopy = new Boxes();
  const L0 = pit.lateral + pit.width / 2 + 0.5 + 8 + 0.5;
  for (let ss = pit.garageStart - 4; ss <= pit.garageEnd + 4; ss += 2) {
    const c = track.frameAt(ss, L0 + 3.5);
    const rot = Math.atan2(-c.dir.z, c.dir.x);
    const y = topAt(c.position.x, c.position.z);
    canopy.add(c.position.x, y + 6.4, c.position.z, 2.1, 0.4, 7, rot, 0xf4f2ec);
    if (Math.round(ss) % 8 === 0) {
      const p = track.frameAt(ss, L0 + 6.5).position;
      canopy.add(p.x, y + 3.2, p.z, 0.4, 6.4, 0.4, rot, 0xd8d2c2);
    }
  }
  const cm = canopy.build(undefined, true);
  if (cm) g.add(cm);
  return { group: g, fader: new FadeUnit(meshesOf(ring), [obbOfObject(ring)]) };
}

// ---------------------------------------------------------------- 同志社中高のキャンパス

/**
 * キャンパスの範囲（地図の px）。住宅・森はここに置かない。
 * コースは国際会館前から北へ岩倉通（y=60）を越え、南門（y≈42。右横に地下鉄の出口）から構内へ。
 * 左にテニスコート・右に陸上トラックを見て北へ、校舎の前（D: 600,-40）で右折。右に陸上トラック・左に教室棟を見て東へ、
 * 左折（E: 730,-40）して校内の大通り（左に教室棟・右に体育館）を北へ、北門を抜けて小さな通りへ右折（F: 730,-206）
 */
export const CAMPUS_PX = { x0: 500, x1: 936, y0: -172, y1: 48 };
/** 北門の先の小さな通りの、さらに奥（北）の敷地：同じ赤レンガの校舎が並ぶ（外観だけ） */
export const CAMPUS_NORTH_PX = { x0: 640, x1: 935, y0: -290, y1: -214 };
/** 岩倉通（東西の大通り。地図の px の y と幅、東西の端） */
export const IWAKURA_DORI = { y: 60, width: 20, x0: 430, x1: 925 };
export const onIwakuraDori = (x: number, z: number) => {
  const p = toPx(x, z);
  return Math.abs(p.y - IWAKURA_DORI.y) < IWAKURA_DORI.width / 2 + 3 && p.x > IWAKURA_DORI.x0 - 2 && p.x < IWAKURA_DORI.x1 + 2;
};
/** 学校のまわり（家を置かず、更地・緑地にする範囲。地図の px）：岩倉通の両側・キャンパスの東西・北の敷地のまわり */
export const SCHOOL_SURROUND_PX = { x0: 420, x1: 1000, y0: -320, y1: 200 };
export const nearSchool = (x: number, z: number) => {
  const p = toPx(x, z);
  const S = SCHOOL_SURROUND_PX;
  return p.x > S.x0 && p.x < S.x1 && p.y > S.y0 && p.y < S.y1;
};
export const inCampus = (x: number, z: number) => {
  const p = toPx(x, z);
  return [CAMPUS_PX, CAMPUS_NORTH_PX].some((C) => p.x > C.x0 && p.x < C.x1 && p.y > C.y0 && p.y < C.y1);
};

/** 地図の px の長方形（中心と大きさ）を、ワールドの箱で置くための値 */
function rectPx(x0: number, y0: number, x1: number, y1: number) {
  const c = px((x0 + x1) / 2, (y0 + y1) / 2);
  return { x: c.x, z: c.z, w: pxLen(x1 - x0), d: pxLen(y1 - y0) };
}

/** 文字を描いた板（地面に寝かせる） */
function groundText(text: string, w: number, d: number, color: string): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = Math.round((1024 * d) / w);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.font = `bold ${Math.round(c.height * 0.8)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2 + 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshLambertMaterial({ map: tex, transparent: true }));
  m.rotation.x = -Math.PI / 2;
  return m;
}

/**
 * 寄棟屋根（4 面）のジオメトリ。底面は L × Dp（中心が原点・y = 0）、棟は x 方向で高さ rise。
 * L < Dp の時は z 方向に棟を通す
 */
function hipRoofGeometry(L: number, Dp: number, rise: number): THREE.BufferGeometry {
  const alongX = L >= Dp;
  const a = alongX ? L : Dp; // 長手
  const b = alongX ? Dp : L; // 短手
  const r = Math.max(0, a / 2 - b / 2); // 棟の半分の長さ
  // 長手 = u、短手 = v の座標で頂点を作り、最後に x/z へ割り当てる
  const P = (u: number, y: number, v: number) => (alongX ? [u, y, v] : [v, y, u]);
  const c = [P(-a / 2, 0, -b / 2), P(a / 2, 0, -b / 2), P(a / 2, 0, b / 2), P(-a / 2, 0, b / 2)];
  const r0 = P(-r, rise, 0);
  const r1 = P(r, rise, 0);
  const tris: number[][] = [
    [c[0], r0, r1], [c[0], r1, c[1]], // 長手の面（-v 側）
    [c[2], r1, r0], [c[2], r0, c[3]], // 長手の面（+v 側）
    [c[1], r1, c[2]], // 妻側（+u）
    [c[3], r0, c[0]], // 妻側（-u）
    [c[0], c[1], c[2]], [c[0], c[2], c[3]], // 底
  ].map((t) => t.flat());
  const pos = new Float32Array(tris.flat());
  // u/v を入れ替えた時は面の向きが逆になるので、頂点の順を戻す
  if (!alongX) for (let i = 0; i < pos.length; i += 9) for (let k = 0; k < 3; k++) [pos[i + 3 + k], pos[i + 6 + k]] = [pos[i + 6 + k], pos[i + 3 + k]];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** 寄棟屋根を g に足す（軒の出 over を含む底面 L × Dp、勾配 pitch） */
function addHipRoof(g: THREE.Object3D, L: number, Dp: number, y: number, x: number, z: number, pitch: number, mat: THREE.Material) {
  const rise = (Math.tan(pitch) * Math.min(L, Dp)) / 2;
  const m = new THREE.Mesh(hipRoofGeometry(L, Dp, rise), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  g.add(m);
  return rise;
}

/**
 * 赤レンガ・白い 1 階・グレーの和瓦の寄棟屋根の校舎。court = true でロの字（中庭付き）：
 * wing は外周の棟の奥行き（太いほど中庭が小さい）。ローカル座標（中心が原点、x が東西）で組み立てたグループを返す
 */
function brickHall(W: number, D: number, floors: number, court: boolean, rand: () => number, wing = 6): THREE.Group {
  const g = new THREE.Group();
  const add = adder(g);
  const brick = lambert([0xa8492f, 0x9e432b, 0xb0553a][Math.floor(rand() * 3)]);
  const white = lambert(0xebe6da);
  const glass = lambert(0x5d7f96);
  const tile = lambert(0x6b7078);
  const H = floors * 3.4 + 1.4;
  const t = wing;
  const wings: [number, number, number, number][] = court
    ? [
        [0, -D / 2 + t / 2, W, t],
        [0, D / 2 - t / 2, W, t],
        [-W / 2 + t / 2, 0, t, D - 2 * t],
        [W / 2 - t / 2, 0, t, D - 2 * t],
      ]
    : [[0, 0, W, D]];
  for (const [cx, cz, w, d] of wings) {
    add(w, 1.6, d, white, cx, 0, cz); // 白い 1 階（基壇）
    add(w, H - 1.6, d, brick, cx, 1.6, cz);
    // 縦長の窓（各階）：窓の帯を、レンガの柱で縦長に区切る
    for (let y = 2.2; y < H - 1.5; y += 3.4) {
      add(w + 0.12, 2, d + 0.12, glass, cx, y, cz);
      for (let x = -w / 2 + 1.5; x < w / 2 - 0.8; x += 2.6) add(0.9, 2, d + 0.3, brick, cx + x, y, cz);
      for (let z = -d / 2 + 1.5; z < d / 2 - 0.8; z += 2.6) add(w + 0.3, 2, 0.9, brick, cx, y, cz + z);
    }
    add(w + 0.5, 0.4, d + 0.5, white, cx, H - 0.2, cz); // 軒の白い帯
  }
  // 和瓦の寄棟屋根。ロの字は外周の 4 棟それぞれ（角で重なってひと続きに見える）
  for (const [cx, cz, w, d] of court ? [wings[0], wings[1], [wings[2][0], 0, t, D], [wings[3][0], 0, t, D]] : wings) {
    addHipRoof(g, w + 1, d + 1, H + 0.15, cx, cz, 0.5, tile);
  }
  if (court) {
    add(W - 2 * t - 1, 0.12, D - 2 * t - 1, lambert(0x6fa84a), 0, 0, 0, 0, 0, false); // 中庭の芝
    // 正面（南）の中央の玄関：白い車寄せと、屋根の上に少し高い塔屋
    add(9, 3.2, 3, white, 0, 0, D / 2 + 1.5);
    add(10, 0.5, 4, tile, 0, 3.2, D / 2 + 1.5);
    const rise = (Math.tan(0.5) * (t + 1)) / 2;
    add(7, rise + 2.4, 5, brick, 0, H, D / 2 - t / 2);
    addHipRoof(g, 8, 6, H + rise + 2.4, 0, D / 2 - t / 2, 0.5, tile);
  }
  return g;
}

/** 体育館：レンガの腰壁と濃い灰色の壁、大きな黒っぽい寄棟屋根 */
function gym(W: number, D: number): THREE.Group {
  const g = new THREE.Group();
  const add = adder(g);
  add(W, 4, D, lambert(0xa8492f), 0, 0, 0);
  add(W, 5, D, lambert(0x3d4146), 0, 4, 0);
  for (let x = -W / 2 + 3; x < W / 2 - 2; x += 4) add(2.4, 1.6, D + 0.2, lambert(0x6f8798), x, 5.5, 0);
  add(W + 0.4, 0.4, D + 0.4, lambert(0x2a2d31), 0, 9, 0); // 軒
  addHipRoof(g, W + 1.6, D + 1.6, 9.4, 0, 0, 0.42, lambert(0x34383d));
  return g;
}

/** 白い校舎（打ち放し・陸屋根） */
function whiteHall(W: number, D: number, floors: number): THREE.Group {
  const g = new THREE.Group();
  const add = adder(g);
  const H = floors * 3.3;
  add(W, H, D, lambert(0xeeeae0), 0, 0, 0);
  for (let y = 1.2; y < H - 1; y += 3.3) add(W + 0.12, 1.3, D + 0.12, lambert(0x4a5a68), 0, y, 0);
  add(W + 0.4, 0.5, D + 0.4, lambert(0xd8d2c2), 0, H, 0);
  return g;
}

/** 門：レンガの門柱 2 本と、その上に渡した瓦屋根付きの梁（馬の上を十分に越える高さ）。ローカル x がコースを横切る向き */
function gate(span: number): THREE.Group {
  const g = new THREE.Group();
  const add = adder(g);
  const brick = lambert(0xa8492f);
  const stone = lambert(0xebe6da);
  const tile = lambert(0x5d6268);
  for (const sx of [-1, 1]) {
    add(2.2, 7.5, 2.2, brick, (sx * span) / 2, 0, 0);
    add(2.6, 0.5, 2.6, stone, (sx * span) / 2, 7.5, 0);
    add(1.6, 1, 1.6, tile, (sx * span) / 2, 8, 0);
    // 門の両脇へ続く低い塀
    add(6, 2.2, 0.8, brick, (sx * (span + 7)) / 2, 0, 0);
  }
  add(span + 2.6, 1.2, 1.6, stone, 0, 8.2, 0); // 梁
  add(span + 3.4, 0.5, 2.4, tile, 0, 9.4, 0); // 小さな瓦屋根
  return g;
}

export function buildCampus(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; faders: FadeUnit[] } {
  const group = new THREE.Group();
  group.name = 'iwakura-campus';
  const faders: FadeUnit[] = [];
  const rand = seededRandom(1875);
  const flat = new Boxes();
  /** 建物を地図の px の長方形の中心に置く（キャンパスは地図の東西南北にそろっている） */
  const place = (obj: THREE.Group, x0: number, y0: number, x1: number, y1: number, rotY = 0) => {
    const r = rectPx(x0, y0, x1, y1);
    obj.position.set(r.x, topAt(r.x, r.z) - 0.1, r.z);
    obj.rotation.y = rotY;
    mergeStatic(obj);
    group.add(obj);
    occ.take(r.x, r.z, 0, r.w + 2, r.d + 2, 0.5);
    faders.push(new FadeUnit(meshesOf(obj), [obbOfObject(obj)]));
  };

  // --- ② 右：南グラウンド（赤茶色の全天候型トラック・緑の人工芝・白いラグビーゴール・DOSHISHA の文字）。
  // 西はアプローチの道路から、東は東側の通り（岩倉からの道）にぴったり付くまでの横長のグラウンド ---
  {
    const r = rectPx(614, -26, 930, 29);
    const y = topAt(r.x, r.z);
    flat.add(r.x, y + 0.05, r.z, r.w + 2, 0.1, r.d + 2, 0, 0x5f9f35);
    const rr = r.d / 2 - 1.2; // トラックの外周の半径
    const straight = r.w - 2 * rr - 2;
    const lane = 3.2;
    for (const sz of [-1, 1]) flat.add(r.x, y + 0.12, r.z + sz * (rr - lane / 2), straight, 0.08, lane, 0, 0xb5482f);
    for (const sx of [-1, 1]) {
      for (let k = 0; k <= 24; k++) {
        const a = -Math.PI / 2 + (k / 24) * Math.PI;
        const cx = r.x + (sx * straight) / 2 + sx * Math.cos(a) * (rr - lane / 2);
        const cz = r.z + Math.sin(a) * (rr - lane / 2);
        flat.add(cx, y + 0.12, cz, lane, 0.08, (Math.PI * rr) / 24 + 0.6, -sx * a + Math.PI / 2, 0xb5482f);
      }
    }
    // トラックの白いレーン線（直線部）
    for (const sz of [-1, 1]) for (const k of [0.33, 0.66]) flat.add(r.x, y + 0.17, r.z + sz * (rr - lane * k), straight, 0.03, 0.12, 0, 0xffffff);
    for (let k = 0; k < 8; k++) {
      const fw = straight / 8;
      flat.add(r.x - straight / 2 + fw * (k + 0.5), y + 0.14, r.z, fw, 0.06, 2 * (rr - lane) - 1, 0, k % 2 ? 0x3f9a3a : 0x4aa844);
    }
    flat.add(r.x, y + 0.2, r.z, 0.25, 0.04, 2 * (rr - lane) - 1.5, 0, 0xffffff);
    for (const sx of [-1, 1]) {
      const gx = r.x + sx * (straight / 2 - 0.4);
      flat.add(gx, y + 0.2, r.z, 0.25, 0.04, 2 * (rr - lane) - 1.5, 0, 0xffffff);
      for (const dz of [-1.6, 1.6]) flat.add(gx, y + 4, r.z + dz, 0.2, 8, 0.2, 0, 0xffffff);
      flat.add(gx, y + 2, r.z, 0.2, 0.2, 3.2, 0, 0xffffff);
    }
    const text = groundText('DOSHISHA', Math.min(40, straight * 0.6), 3, '#ffffff');
    text.position.set(r.x, y + 0.25, r.z + rr - lane - 3);
    group.add(text);
    // 観覧の段（グラウンドの南側。西寄りの守衛所・地下鉄の出口の前は空ける）
    const sr = rectPx(700, 0, 900, 0);
    for (let k = 0; k < 3; k++) flat.add(sr.x, y + 0.3 + k * 0.4, r.z + r.d / 2 + 1.6 + k * 1.1, sr.w, 0.6 + k * 0.8, 1.1, 0, 0xd8d2c4);
    occ.take(r.x, r.z, 0, r.w + 2, r.d + 4, 0.5);
  }

  // --- ② 左：テニスコート（4 面、緑の金網フェンス）。正門から入って左（西） ---
  {
    const r = rectPx(512, -28, 582, 34);
    const y = topAt(r.x, r.z);
    flat.add(r.x, y + 0.05, r.z, r.w, 0.1, r.d, 0, 0x5b8a6e);
    const cw = r.w / 2 - 1;
    const cd = r.d / 2 - 1;
    for (const sx of [-0.5, 0.5]) {
      for (const sz of [-0.5, 0.5]) {
        const cx = r.x + sx * (cw + 1);
        const cz = r.z + sz * (cd + 1);
        flat.add(cx, y + 0.12, cz, cw - 1, 0.04, cd - 1, 0, 0x2f7f9a);
        for (const dz of [-1, 1]) flat.add(cx, y + 0.16, cz + (dz * (cd - 1)) / 2, cw - 1, 0.03, 0.15, 0, 0xffffff);
        for (const dx of [-1, 1]) flat.add(cx + (dx * (cw - 1)) / 2, y + 0.16, cz, 0.15, 0.03, cd - 1, 0, 0xffffff);
        flat.add(cx, y + 0.16, cz, cw - 1, 0.03, 0.12, 0, 0xffffff); // センター
        flat.add(cx, y + 0.5, cz, cw - 1, 1, 0.12, 0, 0x222222); // ネット
      }
    }
    for (let u = -r.w / 2; u <= r.w / 2; u += 2.5) for (const sz of [-1, 1]) flat.add(r.x + u, y + 2, r.z + (sz * r.d) / 2, 0.15, 4, 0.15, 0, 0x2f5f3a);
    for (let v = -r.d / 2; v <= r.d / 2; v += 2.5) for (const sx of [-1, 1]) flat.add(r.x + (sx * r.w) / 2, y + 2, r.z + v, 0.15, 4, 0.15, 0, 0x2f5f3a);
    for (const sz of [-1, 1]) flat.add(r.x, y + 3.95, r.z + (sz * r.d) / 2, r.w, 0.1, 0.1, 0, 0x2f5f3a);
    occ.take(r.x, r.z, 0, r.w + 2, r.d + 2, 0.5);
  }

  // --- 校舎と体育館 ---
  // ③ 南門から北へ進むと突き当たりに見える赤レンガの校舎（想遠館・ロの字の中庭付き）。ここで右折。
  // ④ 右折して東へ進む間は、この校舎が左（北）、陸上トラックが右（南）
  // ⑤ 左折した校内の大通りの左（西）の教室棟も同じ 1 棟（外周の棟を太くして、中央の中庭だけが空いたロの字の大きな校舎）
  place(brickHall(pxLen(146), pxLen(100), 3, true, rand, 17), 560, -162, 706, -62);
  // ⑤ 大通りの右（東）の体育館（大きな濃灰色の寄棟屋根）と、その北の宿志館・東の雄飛館（大通りの延長に合わせて北へ）
  place(gym(pxLen(70), pxLen(64)), 756, -130, 826, -66);
  place(brickHall(pxLen(84), pxLen(20), 3, false, rand), 756, -166, 840, -146);
  place(brickHall(pxLen(30), pxLen(60), 2, false, rand), 836, -132, 866, -72);

  // --- 北門の先の小さな通りの、さらに奥（北）：同じテイストの校舎（外観だけ）---
  {
    const N = CAMPUS_NORTH_PX;
    const r = rectPx(N.x0, N.y0, N.x1, N.y1);
    flat.add(r.x, topAt(r.x, r.z) + 0.03, r.z, r.w, 0.06, r.d, 0, 0x7fae58);
    place(brickHall(pxLen(96), pxLen(50), 3, true, rand, 9), 662, -284, 758, -234);
    place(brickHall(pxLen(78), pxLen(22), 3, false, rand), 784, -250, 862, -228);
    place(gym(pxLen(52), pxLen(30)), 790, -288, 842, -258);
    place(brickHall(pxLen(22), pxLen(52), 2, false, rand), 872, -282, 894, -230);
    place(whiteHall(pxLen(30), pxLen(18), 3), 900, -236, 930, -218);
  }

  // --- 岩倉通（東西の大通り。コースが横切る所は空ける）---
  {
    const D = IWAKURA_DORI;
    for (let x = D.x0; x < D.x1; x += 3) {
      const p = px(x + 1.5, D.y);
      const pr = track.project(p.x, p.z);
      if (Math.abs(pr.lateral) < track.railLateralAt(pr.s) + 1) continue;
      const y = topAt(p.x, p.z);
      flat.add(p.x, y + 0.07, p.z, pxLen(3) + 0.05, 0.14, pxLen(D.width), 0, 0x55585c); // 車道
      for (const sz of [-1, 1]) {
        const q = px(x + 1.5, D.y + (sz * (D.width + 4)) / 2);
        // 歩道は門柱・ラチに重ならないよう、コースから少し離して切る
        const pq = track.project(q.x, q.z);
        if (Math.abs(pq.lateral) < track.railLateralAt(pq.s) + 4) continue;
        flat.add(q.x, topAt(q.x, q.z) + 0.12, q.z, pxLen(3) + 0.05, 0.24, pxLen(4), 0, 0xb9b5ab); // 歩道
        const e = px(x + 1.5, D.y + (sz * (D.width - 2)) / 2);
        flat.add(e.x, y + 0.16, e.z, pxLen(3) + 0.05, 0.03, 0.2, 0, 0xffffff); // 外側線
      }
      if (Math.floor(x / 6) % 2 === 0) flat.add(p.x, y + 0.16, p.z, pxLen(3), 0.03, 0.25, 0, 0xffffff); // 中央の破線
    }
  }

  // --- 地下鉄・国際会館駅の 2 番出口（南門の右横。写真のとおり、門 → レンガの守衛所 → 白い枠とガラスの低い駅舎の順に並ぶ）---
  {
    // 守衛所と駅舎の前の赤レンガ色の舗装と黄色の点字ブロック（門の塀の東から。岩倉通の歩道とは重ねない）
    {
      const r = rectPx(626, 42, 694, 46);
      const y = topAt(r.x, r.z);
      flat.add(r.x, y + 0.1, r.z, r.w, 0.2, r.d, 0, 0xa8604f);
      const t = rectPx(626, 43.8, 694, 44.4);
      flat.add(t.x, y + 0.21, t.z, t.w, 0.03, t.d, 0, 0xe2c23a);
    }
    // 守衛所：赤レンガの小屋に灰色の寄棟屋根、白い窓枠
    {
      const hut = new THREE.Group();
      const ha = adder(hut);
      const r = rectPx(628, 31, 641, 40);
      ha(r.w, 2.6, r.d, lambert(0xa8492f), 0, 0, 0);
      ha(r.w * 0.6, 1.2, r.d + 0.1, lambert(0x4e6b80), 0, 1, 0);
      ha(r.w * 0.66, 0.15, r.d + 0.15, lambert(0xebe6da), 0, 2.2, 0);
      const roof = lambert(0x5d6268);
      for (const side of [-1, 1]) ha(r.w + 1.2, 0.25, r.d / 2 / Math.cos(0.45) + 0.6, roof, 0, 2.6 + 0.45, (side * r.d) / 4, side * 0.45);
      ha(r.w * 0.8, 0.3, 0.4, roof, 0, 2.6 + (Math.tan(0.45) * r.d) / 2 - 0.1, 0);
      hut.position.set(r.x, topAt(r.x, r.z), r.z);
      group.add(hut);
      occ.take(r.x, r.z, 0, r.w + 1, r.d + 1, 0.5);
      faders.push(new FadeUnit(meshesOf(hut), [obbOfObject(hut)]));
    }
    // 駅舎：白い太い枠（屋根のふち・柱）とガラスの壁。屋根のふちの正面に横長の駅名サイン
    const exit = new THREE.Group();
    const ea = adder(exit);
    const r = rectPx(648, 29, 682, 42);
    const W = r.w;
    const D = r.d;
    const H = 3.4;
    const white = lambert(0xf2f0ea);
    const frame = lambert(0xdcd9d2);
    const dark = lambert(0x2e3439);
    // ガラス（いつも半透明。建物を透かす時も、この面はそのまま）
    const glass = new THREE.MeshLambertMaterial({ color: 0x9cc3d6, transparent: true, opacity: 0.45, depthWrite: false });
    const glassMeshes: THREE.Mesh[] = [];
    const pane = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), glass);
      m.position.set(x, y + h / 2, z);
      exit.add(m);
      glassMeshes.push(m);
    };
    ea(W, 0.25, D, lambert(0xbdb9b0), 0, 0, 0); // 床
    ea(W - 1.6, H - 0.4, D - 1.6, dark, 0, 0.25, -0.4); // 奥の暗い中（階段の降り口）
    ea(W - 2.4, 0.9, 0.3, lambert(0x8a8f94), 0, 0.25, D / 2 - 1.6); // 中の改札案内の腰壁
    // 正面（南）と東の面はガラス、西の面と北の面は白い壁
    pane(W - 0.8, H - 0.3, 0.12, 0, 0.25, D / 2 - 0.2);
    pane(0.12, H - 0.3, D - 0.8, W / 2 - 0.2, 0.25, 0);
    ea(0.5, H, D, white, -W / 2 + 0.25, 0, 0);
    ea(W, H, 0.5, white, 0, 0, -D / 2 + 0.25);
    // 白い柱と、ガラスを区切る細い縦の枠（入口は正面の左寄り＝門の方を空ける）
    for (const sx of [-1, 1]) ea(0.7, H, 0.7, white, (sx * (W - 0.7)) / 2, 0, D / 2 - 0.35);
    for (let x = -W / 2 + 2.4; x < W / 2 - 0.5; x += 2.2) ea(0.14, H - 0.3, 0.2, frame, x, 0.25, D / 2 - 0.1);
    for (let z = -D / 2 + 2; z < D / 2 - 0.5; z += 2.2) ea(0.2, H - 0.3, 0.14, frame, W / 2 - 0.1, 0.25, z);
    // 屋根（白く厚いふち）と、正面のふちの横長サイン
    ea(W + 0.6, 1.2, D + 0.6, white, 0, H, 0);
    ea(W + 0.8, 0.15, D + 0.8, frame, 0, H + 1.2, 0);
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 96;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#3c4650';
    ctx.fillRect(0, 0, 1024, 96);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 1024, 4);
    ctx.fillRect(0, 92, 1024, 4);
    ctx.fillStyle = '#2bb24c';
    ctx.beginPath();
    ctx.arc(52, 48, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('K', 52, 50);
    ctx.textAlign = 'left';
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillText('地下鉄 国際会館駅', 100, 38);
    ctx.font = '22px system-ui, sans-serif';
    ctx.fillText('Kokusaikaikan Sta.  Subway Karasuma Line', 104, 76);
    ctx.fillStyle = '#f2c230';
    ctx.fillRect(910, 14, 68, 68);
    ctx.fillStyle = '#222';
    ctx.font = 'bold 56px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('2', 944, 50);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.86, 0.9), new THREE.MeshLambertMaterial({ map: tex }));
    sign.position.set(0, H + 0.6, D / 2 + 0.32);
    exit.add(sign);
    // 正面の植え込み（入口の前は空ける）と、角の信号の柱・速度標識
    const hedge = lambert(0x3f7f3a);
    ea(W * 0.45, 0.8, 1, hedge, W * 0.22, 0, D / 2 + 1.1);
    ea(1, 0.8, D * 0.7, hedge, W / 2 + 1, 0, 0);
    const pole = lambert(0x9a9da0);
    ea(0.35, 8.5, 0.35, pole, -W / 2 - 1.4, 0, D / 2 + 3.2);
    ea(0.3, 0.3, 3, pole, -W / 2 - 1.4, 6.6, D / 2 + 1.8);
    ea(0.5, 1.4, 0.4, lambert(0x2a2a2a), -W / 2 - 1.4, 5.2, D / 2 + 3.5);
    const lim = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.08, 20), lambert(0xd8352f));
    lim.rotation.x = Math.PI / 2;
    lim.position.set(-W / 2 - 1.4, 7.6, D / 2 + 3.45);
    exit.add(lim);
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.1, 20), lambert(0xffffff));
    face.rotation.x = Math.PI / 2;
    face.position.set(-W / 2 - 1.4, 7.6, D / 2 + 3.47);
    exit.add(face);
    exit.position.set(r.x, topAt(r.x, r.z), r.z);
    group.add(exit);
    occ.take(r.x, r.z, 0, r.w + 3, r.d + 4, 0.5);
    faders.push(new FadeUnit(meshesOf(exit).filter((m) => !glassMeshes.includes(m)), [obbOfObject(exit)]));
  }

  // --- ①⑤ 門：南門（アプローチの途中）と北門（大通りの北の端。くぐると同時に右折） ---
  const gateAt = (sM: number) => {
    const mpb = track.def.metersPerBlock;
    const s = sM / mpb;
    const f = track.frameAt(s, 0);
    const g = gate(2 * (track.railLateralAt(s) + 1.6));
    g.position.set(f.position.x, topAt(f.position.x, f.position.z), f.position.z);
    // 門柱の並びはコースを横切る向き（ローカル x = コースの右）
    g.rotation.y = Math.atan2(-f.right.z, f.right.x);
    group.add(g);
    // 判定は門柱・梁の 1 本ずつ（門の下をくぐる視線では透かさない）
    const parts = meshesOf(g);
    faders.push(new FadeUnit(parts, parts.map((m) => obbOfObject(m, 0.2))));
  };
  gateAt(186); // ① 南門（岩倉通を越えた先）
  gateAt(419); // ⑥ 北門（大通りの北の端。抜けると小さな通りへ右折）

  // --- 敷地を囲むフェンス（コースが通る所は開ける）と、構内の並木 ---
  const fence = new Boxes();
  const trackNear = (x: number, z: number) => {
    const p = track.project(x, z);
    return Math.abs(p.lateral) < track.railLateralAt(p.s) + 2;
  };
  const edge = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4);
    for (let k = 0; k <= n; k++) {
      const ux = x0 + ((x1 - x0) * k) / n;
      const uy = y0 + ((y1 - y0) * k) / n;
      // 守衛所と地下鉄の出口の前（南門の右横）はフェンスを置かない（建物と歩道がそのまま境界）
      if (uy > 40 && ux > 604 && ux < 698) continue;
      const p = px(ux, uy);
      if (trackNear(p.x, p.z)) continue;
      const y = topAt(p.x, p.z);
      fence.add(p.x, y + 1.25, p.z, 0.2, 2.5, 0.2, 0, 0x2f5f3a);
      if (k < n) {
        const q = px(x0 + ((x1 - x0) * (k + 0.5)) / n, y0 + ((y1 - y0) * (k + 0.5)) / n);
        if (!trackNear(q.x, q.z)) fence.add(q.x, y + 2.3, q.z, x1 === x0 ? 0.1 : pxLen((x1 - x0) / n), 0.12, y1 === y0 ? 0.1 : pxLen((y1 - y0) / n), 0, 0x2f5f3a);
      }
    }
  };
  const C = CAMPUS_PX;
  edge(C.x0, C.y0, C.x1, C.y0);
  edge(C.x0, C.y1, C.x1, C.y1);
  edge(C.x0, C.y0, C.x0, C.y1);
  edge(C.x1, C.y0, C.x1, C.y1);
  const fm2 = fence.build(undefined, false);
  if (fm2) group.add(fm2);

  const trees = new Boxes();
  const treeBoxes: Obb[] = [];
  const tree = (x: number, y: number, k = 1) => {
    const p = px(x, y);
    if (trackNear(p.x, p.z)) return;
    const ty = topAt(p.x, p.z);
    treeBoxes.push({ x: p.x, z: p.z, rot: 0, hw: 1.8 * k, hd: 1.8 * k, y0: ty, y1: ty + 7.2 * k });
    trees.add(p.x, ty + 1.6 * k, p.z, 0.6 * k, 3.2 * k, 0.6 * k, 0, 0x6b4a2b);
    // 黄色く色づいたイチョウ（下が広く上がすぼまった樹形）
    const leaf = AUTUMN.ginkgo[Math.floor(rand() * AUTUMN.ginkgo.length)];
    const rot = rand();
    trees.add(p.x, ty + 4.2 * k, p.z, 3.4 * k, 2.8 * k, 3.4 * k, rot, leaf);
    trees.add(p.x, ty + 6.2 * k, p.z, 2.2 * k, 1.6 * k, 2.2 * k, rot, leaf);
  };
  // ④ 校内の大通り：両脇の並木（中央の緑）
  for (let y = -66; y >= -164; y -= 6.5) {
    tree(713, y);
    tree(747, y);
  }
  // 岩倉通へのアプローチの並木（西側だけ。東側は駅前広場の植栽）と、陸上トラックの北縁（右折後の右側）の植え込み
  for (let y = 172; y >= 76; y -= 8) {
    tree(578, y, 0.9);
  }
  for (let x = 622; x <= 924; x += 6) {
    const p = px(x, -29.2);
    const ty = topAt(p.x, p.z);
    trees.add(p.x, ty + 0.6, p.z, 2.4, 1.2, 1.6, 0, 0x3f7f3a);
  }
  const tm = trees.build();
  if (tm) {
    group.add(tm);
    // 判定は木 1 本ずつ（並木道の中を通る視線では、ふさいでいる木がある時だけ透かす）
    faders.push(new FadeUnit([tm], treeBoxes, boundOf(treeBoxes)));
  }
  const fm = flat.build(undefined, true);
  if (fm) group.add(fm);
  return { group, faders };
}

// ---------------------------------------------------------------- 狐坂トンネルを覆う山

/**
 * トンネルの上と両脇を盛り上げた山（ブロックの柱を並べた地形）と、その上の森。
 * トンネルの区間ではコースの上（屋根より上）だけを盛り、出入口の外ではコースの上を空けて切り通しにする。
 * 区画ごとに透かせるようにする
 */
export function buildTunnelMountain(
  track: CourseTrack,
  topAt: TopAt,
  rangeM: readonly number[],
): { group: THREE.Group; chunks: FadeUnit[]; contains: (s: number, lateral: number) => boolean } {
  const mpb = track.def.metersPerBlock;
  const s0 = rangeM[0] / mpb;
  const s1 = rangeM[1] / mpb;
  const EXT = 28; // 出入口の外へ広げる長さ（ブロック）
  const LAT = 46; // 両脇へ広げる幅（ブロック）
  const PEAK = 16; // 屋根からの山の高さ
  const mid = (s0 + s1) / 2;
  const halfLen = (s1 - s0) / 2 + EXT;
  const rand = seededRandom(4141);
  const group = new THREE.Group();
  group.name = 'iwakura-mountain';
  const CH = 4;
  const parts = Array.from({ length: CH }, () => new Boxes());
  const greens = AUTUMN.slope;
  const STEP = 2;
  for (let s = mid - halfLen; s <= mid + halfLen; s += STEP) {
    const u = (s - mid) / halfLen;
    const fc = track.frameAt(s, 0);
    const trackY = topAt(fc.position.x, fc.position.z);
    const rail = track.railLateralAt(s);
    const inTunnel = s >= s0 && s <= s1;
    const rot = Math.atan2(-fc.dir.z, fc.dir.x);
    const chunk = parts[Math.min(CH - 1, Math.floor(((u + 1) / 2) * CH))];
    for (let lat = -LAT; lat <= LAT; lat += STEP) {
      const v = lat / LAT;
      const onRoad = Math.abs(lat) < rail + 1.8;
      if (onRoad && !inTunnel) continue; // 出入口の外はコースの上を空ける（切り通し）
      const p = track.frameAt(s, lat).position;
      const ground = topAt(p.x, p.z);
      const shape = Math.pow(Math.max(0, 1 - v * v), 0.8) * Math.pow(Math.max(0, 1 - u * u), 0.5);
      const crest = trackY + TUNNEL_H + 1.5 + PEAK * Math.max(0, 1 - u * u) * Math.max(0, 1 - Math.abs(v) * 0.6);
      const top = ground + (crest - ground) * shape;
      const base = onRoad ? trackY + TUNNEL_H + 0.9 : ground - 0.5;
      if (top - base < 0.6) continue;
      const shade = greens[Math.floor(rand() * greens.length)];
      chunk.add(p.x, (base + top) / 2, p.z, STEP + 0.2, top - base, STEP + 0.2, rot, shade);
      // 山の上の木（ところどころ）
      if (!onRoad && rand() < 0.16) {
        const k = 0.8 + rand() * 0.5;
        chunk.add(p.x, top + 1.2 * k, p.z, 0.6 * k, 2.4 * k, 0.6 * k, 0, 0x5a3f28);
        chunk.add(p.x, top + 3.6 * k, p.z, 3 * k, 2.6 * k, 3 * k, rand(), rand() < 0.4 ? AUTUMN.evergreen[Math.floor(rand() * AUTUMN.evergreen.length)] : autumnLeaf(rand));
      }
    }
  }
  const chunks: FadeUnit[] = [];
  for (const b of parts) {
    const m = b.build(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    if (!m) continue;
    group.add(m);
    chunks.push(new FadeUnit([m], [obbOfObject(m)]));
  }
  return {
    group,
    chunks,
    contains: (s, lateral) => Math.abs(track.diff(s, mid)) < halfLen + 4 && Math.abs(lateral) < LAT + 4,
  };
}

// ---------------------------------------------------------------- 地下鉄・国際会館駅の駅前（岩倉通の南、アプローチの東）

/** 駅前広場の範囲（地図の px）。内馬場の森・丘・家はここに置かない */
export const STATION_PX = { x0: 616, x1: 782, y0: 76, y1: 182 };
export const inStation = (x: number, z: number) => {
  const p = toPx(x, z);
  return p.x > STATION_PX.x0 - 4 && p.x < STATION_PX.x1 + 4 && p.y > STATION_PX.y0 - 2 && p.y < STATION_PX.y1 + 6;
};

/**
 * 国際会館駅の駅前：舗装の広場、バス・タクシーが回るロータリー（中央は植え込みの島）、岩倉通への出入口、
 * バス乗り場の屋根、東側の駅の出入口棟（ガラスの正面・大きな庇・駅名の看板）、街灯と植栽。
 * カメラの視線をふさぐ時は、建物・屋根・車・木をそれぞれ透かす
 */
export function buildStation(track: CourseTrack, topAt: TopAt, occ: Occupancy): { group: THREE.Group; faders: FadeUnit[] } {
  const group = new THREE.Group();
  group.name = 'iwakura-station';
  const faders: FadeUnit[] = [];
  const rand = seededRandom(1997);
  const flat = new Boxes();
  const P = STATION_PX;
  const trackNear = (x: number, z: number, pad = 2) => {
    const p = track.project(x, z);
    return Math.abs(p.lateral) < track.railLateralAt(p.s) + pad;
  };
  /** 地図の px の点に、地面からの高さ h の箱（中心）を置く */
  const at = (x: number, y: number) => {
    const p = px(x, y);
    return { ...p, y: topAt(p.x, p.z) };
  };

  // --- 広場の舗装（明るい石畳）と、縁の歩道 ---
  for (let x = P.x0; x < P.x1; x += 6) {
    for (let y = P.y0; y < P.y1; y += 6) {
      const c = at(x + 3, y + 3);
      if (trackNear(c.x, c.z, 1)) continue;
      const tone = ((x / 6 + y / 6) & 1) === 0 ? 0xcfc8b8 : 0xc6bfae;
      flat.add(c.x, c.y + 0.08, c.z, pxLen(6) + 0.02, 0.16, pxLen(6) + 0.02, 0, tone);
    }
  }

  // --- ロータリー（楕円の車道）と中央の島 ---
  const R = { x: 690, y: 128, rx: 46, ry: 32, lane: 13 };
  const N = 64;
  for (let k = 0; k < N; k++) {
    const a0 = (k / N) * Math.PI * 2;
    const a1 = ((k + 1) / N) * Math.PI * 2;
    const am = (a0 + a1) / 2;
    const p0 = px(R.x + Math.cos(a0) * R.rx, R.y + Math.sin(a0) * R.ry);
    const p1 = px(R.x + Math.cos(a1) * R.rx, R.y + Math.sin(a1) * R.ry);
    const c = at(R.x + Math.cos(am) * R.rx, R.y + Math.sin(am) * R.ry);
    const len = Math.hypot(p1.x - p0.x, p1.z - p0.z) + 0.3;
    const rot = -Math.atan2(p1.z - p0.z, p1.x - p0.x);
    flat.add(c.x, c.y + 0.19, c.z, len, 0.1, pxLen(R.lane), rot, 0x4a4d52);
    // 内側・外側の白線と、内側の縁石
    for (const [off, col, h] of [[R.lane / 2 - 1, 0xffffff, 0.03], [-(R.lane / 2 - 1), 0xffffff, 0.03]] as const) {
      const q = at(R.x + Math.cos(am) * (R.rx + off), R.y + Math.sin(am) * (R.ry + off));
      flat.add(q.x, q.y + 0.25, q.z, len, h, 0.15, rot, col);
    }
    const kb = at(R.x + Math.cos(am) * (R.rx - R.lane / 2 - 0.6), R.y + Math.sin(am) * (R.ry - R.lane / 2 - 0.6));
    flat.add(kb.x, kb.y + 0.3, kb.z, len, 0.3, 0.4, rot, 0xd8d4cc);
  }
  // 島（芝）：楕円の内側を細い帯で埋める
  {
    const irx = R.rx - R.lane / 2 - 1;
    const iry = R.ry - R.lane / 2 - 1;
    for (let dy = -iry; dy < iry; dy += 2) {
      const half = irx * Math.sqrt(Math.max(0, 1 - ((dy + 1) / iry) ** 2));
      const c = at(R.x, R.y + dy + 1);
      flat.add(c.x, c.y + 0.3, c.z, pxLen(2 * half), 0.3, pxLen(2) + 0.02, 0, 0x6fa84a);
    }
  }
  // 岩倉通との出入口（2 本）と横断歩道
  for (const x of [668, 712]) {
    for (let y = P.y0 - 6; y < R.y - R.ry; y += 3) {
      const c = at(x, y + 1.5);
      flat.add(c.x, c.y + 0.19, c.z, pxLen(R.lane), 0.1, pxLen(3) + 0.02, 0, 0x4a4d52);
    }
    for (let k = -2; k <= 2; k++) {
      const c = at(x + k * 2.4, P.y0 + 3);
      flat.add(c.x, c.y + 0.26, c.z, 0.9, 0.03, pxLen(5), 0, 0xffffff);
    }
  }

  // --- 東側：駅の出入口棟（白い柱とガラスの正面、ロータリーへ張り出す大きな庇、屋上の駅名サイン）---
  {
    const st = new THREE.Group();
    const add = adder(st);
    const r = rectPx(748, 94, 778, 162);
    const W = r.w; // 東西
    const D = r.d; // 南北
    const H = 6;
    const white = lambert(0xf2f0ea);
    const dark = lambert(0x2e3439);
    const glass = new THREE.MeshLambertMaterial({ color: 0x9cc3d6, transparent: true, opacity: 0.45, depthWrite: false });
    const glassMeshes: THREE.Mesh[] = [];
    add(W, 0.3, D, lambert(0xbdb9b0), 0, 0, 0);
    add(W - 2, H - 0.6, D - 2, dark, 1, 0.3, 0); // 奥の暗い中（コンコースへの階段）
    add(1, H, D, white, W / 2 - 0.5, 0, 0); // 東の壁
    for (const sz of [-1, 1]) add(W, H, 1, white, 0, 0, (sz * (D - 1)) / 2);
    // 正面（西＝ロータリー側）のガラスと縦の枠
    const g = new THREE.Mesh(new THREE.BoxGeometry(0.12, H - 0.6, D - 2), glass);
    g.position.set(-W / 2 + 0.6, 0.3 + (H - 0.6) / 2, 0);
    st.add(g);
    glassMeshes.push(g);
    for (let z = -D / 2 + 1; z <= D / 2 - 1; z += 3) add(0.4, H, 0.4, white, -W / 2 + 0.6, 0, z);
    // 屋根と、西へ張り出す庇（細い柱で支える）
    add(W + 0.6, 1, D + 0.6, white, 0, H, 0);
    add(7, 0.5, D - 4, white, -W / 2 - 3.5, H - 0.5, 0);
    for (let z = -D / 2 + 3; z <= D / 2 - 3; z += 6) add(0.3, H - 0.5, 0.3, lambert(0x9a9da0), -W / 2 - 6.5, 0, z);
    // 駅名のサイン（庇の上の正面）
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#3c4650';
    ctx.fillRect(0, 0, 1024, 128);
    ctx.fillStyle = '#2bb24c';
    ctx.beginPath();
    ctx.arc(70, 64, 44, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 48px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('K', 70, 66);
    ctx.textAlign = 'left';
    ctx.font = 'bold 60px system-ui, sans-serif';
    ctx.fillText('地下鉄 国際会館駅', 140, 52);
    ctx.font = '28px system-ui, sans-serif';
    ctx.fillText('Kokusaikaikan Station  ・  バスターミナル', 144, 104);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(D * 0.7, (D * 0.7) / 8), new THREE.MeshLambertMaterial({ map: tex }));
    sign.rotation.y = -Math.PI / 2;
    sign.position.set(-W / 2 - 0.35, H + 0.5 + (D * 0.7) / 16, 0);
    st.add(sign);
    st.position.set(r.x, topAt(r.x, r.z), r.z);
    group.add(st);
    occ.take(r.x, r.z, 0, r.w + 10, r.d + 2, 0.5);
    faders.push(new FadeUnit(meshesOf(st).filter((m) => !glassMeshes.includes(m)), [obbOfObject(st)]));
  }

  // --- バス乗り場の屋根（ロータリーの南と西の外側の歩道）---
  for (const [x, y, rot] of [[668, 166, 0], [700, 166, 0], [732, 166, 0], [636, 128, Math.PI / 2]] as const) {
    const sh = new THREE.Group();
    const add = adder(sh);
    const w = pxLen(22);
    add(w, 0.25, 3.2, lambert(0xe8e6e0), 0, 3, 0);
    for (const sx of [-1, 1]) add(0.25, 3, 0.25, lambert(0x8a9098), (sx * (w - 1)) / 2, 0, 0.9);
    add(w * 0.5, 2, 0.1, new THREE.MeshLambertMaterial({ color: 0x9fc7d8 }), 0, 0.6, 1.4);
    add(w * 0.4, 0.45, 0.6, lambert(0x6a5a48), 0, 0.5, 1);
    // 乗り場の標識
    add(0.15, 2.6, 0.15, lambert(0x8a9098), -w / 2 - 1, 0, -1);
    add(0.8, 0.8, 0.1, lambert(0x2f8f4a), -w / 2 - 1, 2.4, -1);
    const c = at(x, y);
    sh.position.set(c.x, c.y + 0.2, c.z);
    sh.rotation.y = rot;
    group.add(sh);
    occ.take(c.x, c.z, rot, w + 2, 5, 0.5);
    faders.push(new FadeUnit(meshesOf(sh), [obbOfObject(sh)]));
  }

  // --- 停まっているバス（市バスの緑）とタクシー ---
  const cars = new THREE.Group();
  {
    const add = adder(cars);
    const bus = (a: number) => {
      const x = R.x + Math.cos(a) * R.rx;
      const y = R.y + Math.sin(a) * R.ry;
      const c = at(x, y);
      const t = at(R.x + Math.cos(a + 0.02) * R.rx, R.y + Math.sin(a + 0.02) * R.ry);
      const g = new THREE.Group();
      const ga = adder(g);
      ga(8.8, 2.4, 2, lambert(0x9cc98a), 0, 0.4, 0);
      ga(8.8, 0.7, 2.02, lambert(0x2f6b3d), 0, 0.4, 0);
      ga(8, 0.8, 2.04, lambert(0x34404a), 0, 1.6, 0);
      ga(8.6, 0.2, 1.9, lambert(0xe8e8e0), 0, 2.8, 0);
      g.position.set(c.x, c.y + 0.25, c.z);
      g.rotation.y = -Math.atan2(t.z - c.z, t.x - c.x);
      cars.add(g);
    };
    bus(Math.PI / 2 - 0.35);
    bus(Math.PI / 2 + 0.3);
    for (const a of [Math.PI - 0.25, Math.PI, Math.PI + 0.25]) {
      const c = at(R.x + Math.cos(a) * R.rx, R.y + Math.sin(a) * R.ry);
      add(1.6, 1.1, 3.6, lambert(rand() < 0.5 ? 0x1d1f22 : 0xe5b72e), c.x, c.y + 0.3, c.z);
      add(1.4, 0.6, 1.8, lambert(0x3a4652), c.x, c.y + 1.4, c.z);
    }
  }
  group.add(cars);
  faders.push(new FadeUnit(meshesOf(cars), meshesOf(cars).map((m) => obbOfObject(m, 0.2))));

  // --- 街灯と植栽（広場の縁・島）---
  const props = new Boxes();
  const propBoxes: Obb[] = [];
  const lamp = (x: number, y: number) => {
    const c = at(x, y);
    if (trackNear(c.x, c.z, 3)) return;
    props.add(c.x, c.y + 3.2, c.z, 0.22, 6.4, 0.22, 0, 0x6a6e73);
    props.add(c.x, c.y + 6.5, c.z, 0.8, 0.3, 0.8, 0, 0xfff3c4);
    propBoxes.push({ x: c.x, z: c.z, rot: 0, hw: 0.6, hd: 0.6, y0: c.y, y1: c.y + 6.8 });
  };
  const tree = (x: number, y: number, k = 1) => {
    const c = at(x, y);
    // 駅舎・バス乗り場の屋根などと重ねない
    if (trackNear(c.x, c.z, 3) || !occ.free(c.x, c.z, 0, 2.6 * k, 2.6 * k, 0)) return;
    props.add(c.x, c.y + 0.4, c.z, 2.2 * k, 0.8, 2.2 * k, 0, 0x8b8478); // 植え込みの枠
    props.add(c.x, c.y + 1.8 * k, c.z, 0.5 * k, 3 * k, 0.5 * k, 0, 0x6b4a2b);
    // 駅前の木：イチョウとモミジ
    props.add(c.x, c.y + 4.4 * k, c.z, 3 * k, 3 * k, 3 * k, rand(), rand() < 0.5 ? AUTUMN.ginkgo[Math.floor(rand() * AUTUMN.ginkgo.length)] : AUTUMN.maple[Math.floor(rand() * 3)]);
    propBoxes.push({ x: c.x, z: c.z, rot: 0, hw: 1.7 * k, hd: 1.7 * k, y0: c.y, y1: c.y + 6 * k });
  };
  for (let x = P.x0 + 10; x < P.x1 - 30; x += 18) {
    lamp(x, P.y1 - 4);
    tree(x + 9, P.y1 - 3, 0.9);
  }
  for (let y = P.y0 + 12; y < P.y1 - 6; y += 18) {
    lamp(P.x0 + 6, y);
    tree(P.x0 + 6, y + 9, 0.9);
  }
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 5) {
    lamp(R.x + Math.cos(a) * (R.rx + R.lane / 2 + 3), R.y + Math.sin(a) * (R.ry + R.lane / 2 + 3));
  }
  // 島の木
  for (const [dx, dy] of [[-18, -4], [-6, 6], [8, -6], [20, 4], [0, -10]]) tree(R.x + dx, R.y + dy, 1.1);
  const pm = props.build();
  if (pm) {
    group.add(pm);
    faders.push(new FadeUnit([pm], propBoxes, boundOf(propBoxes)));
  }
  const fm = flat.build(undefined, true);
  if (fm) group.add(fm);
  const r = rectPx(P.x0, P.y0, P.x1, P.y1);
  occ.take(r.x, r.z, 0, r.w, r.d, 0.5);
  return { group, faders };
}

// ---------------------------------------------------------------- 走らない旧道（三宅八幡〜宝ヶ池駅〜北山通）

/**
 * もとの外周の大通り（地図の px の折れ線）。コースは三宅八幡口でこの道から右へ逸れて山道を上る。
 * 道そのものは景観として谷底に残す（北山通の合流点 Q でコースにつながる）
 */
const OLD_ROAD_PX: [number, number][] = [
  [950, 120],
  [948, 420],
  [945, 830],
  [850, 962],
  [510, 968],
];
/** 旧道の幅（px） */
const OLD_ROAD_W = 26;

/** 角を丸めて細かく区切った旧道の点（Chaikin の角切り） */
const oldRoadPath: [number, number][] = (() => {
  let pts = OLD_ROAD_PX.map((p) => [...p] as [number, number]);
  for (let it = 0; it < 4; it++) {
    const next: [number, number][] = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      next.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25], [ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
  }
  // 4px ごとに区切る
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 4));
    for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  out.push(pts[pts.length - 1]);
  return out;
})();

/** 旧道のそば（道の中心から幅の半分＋ pad px 以内） */
export const nearOldRoad = (x: number, z: number, padPx = 0) => {
  const p = toPx(x, z);
  if (p.x < 480 || p.x > 1000 || p.y < 100 || p.y > 1000) return false;
  const r = OLD_ROAD_W / 2 + padPx;
  for (const [qx, qy] of oldRoadPath) if (Math.abs(qx - p.x) < r && Math.abs(qy - p.y) < r && Math.hypot(qx - p.x, qy - p.y) < r) return true;
  return false;
};

/** 山道の外側（東〜南）の谷：旧道と、山道との間の山。家は置かず、地面を描く */
export const inEastValley = (x: number, z: number) => {
  const p = toPx(x, z);
  return (p.x > 640 && p.x < 995 && p.y > 140 && p.y < 998) || (p.y > 880 && p.y < 998 && p.x > 470 && p.x < 995);
};

/**
 * 旧道：車道（中央の破線・外側線）と歩道、両側の紅葉の街路樹。コースと重なる所（合流点）と、地面のない所には置かない
 */
export function buildOldRoad(
  track: CourseTrack,
  topAt: TopAt,
  hasGround: (x: number, z: number) => boolean,
): { group: THREE.Group; faders: FadeUnit[] } {
  const group = new THREE.Group();
  group.name = 'iwakura-old-road';
  const flat = new Boxes();
  const trees = new Boxes();
  const treeBoxes: Obb[] = [];
  const rand = seededRandom(1925);
  const clearOfTrack = (x: number, z: number, pad: number) => {
    const p = track.project(x, z);
    return Math.abs(p.lateral) > track.railLateralAt(p.s) + pad;
  };
  const W = pxLen(OLD_ROAD_W);
  for (let i = 0; i < oldRoadPath.length - 1; i++) {
    const [ax, ay] = oldRoadPath[i];
    const [bx, by] = oldRoadPath[i + 1];
    const a = px(ax, ay);
    const b = px(bx, by);
    const cx = (a.x + b.x) / 2;
    const cz = (a.z + b.z) / 2;
    if (!hasGround(cx, cz) || !clearOfTrack(cx, cz, W / 2 + 1)) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z) + 0.15;
    const rot = -Math.atan2(b.z - a.z, b.x - a.x);
    const nx = -(b.z - a.z) / len;
    const nz = (b.x - a.x) / len;
    const y = topAt(cx, cz);
    flat.add(cx, y + 0.08, cz, len, 0.16, W, rot, 0x55585c); // 車道
    if (i % 4 < 2) flat.add(cx, y + 0.17, cz, len, 0.03, 0.25, rot, 0xffffff); // 中央の破線
    for (const sd of [-1, 1]) {
      const ex = cx + nx * sd * (W / 2 - 0.8);
      const ez = cz + nz * sd * (W / 2 - 0.8);
      flat.add(ex, y + 0.17, ez, len, 0.03, 0.2, rot, 0xffffff); // 外側線
      const wx = cx + nx * sd * (W / 2 + 1.2);
      const wz = cz + nz * sd * (W / 2 + 1.2);
      if (hasGround(wx, wz)) flat.add(wx, topAt(wx, wz) + 0.14, wz, len, 0.28, 2.4, rot, 0xb9b5ab); // 歩道
      // 街路樹（紅葉・黄葉）
      if (i % 5 === 0) {
        const tx = cx + nx * sd * (W / 2 + 3.6);
        const tz = cz + nz * sd * (W / 2 + 3.6);
        if (!hasGround(tx, tz) || !clearOfTrack(tx, tz, 3)) continue;
        const ty = topAt(tx, tz);
        const k = 0.9 + rand() * 0.3;
        trees.add(tx, ty + 1.4 * k, tz, 0.5 * k, 2.8 * k, 0.5 * k, 0, 0x5a3f28);
        trees.add(tx, ty + 4.2 * k, tz, 3 * k, 3 * k, 3 * k, rand(), autumnLeaf(rand));
        treeBoxes.push({ x: tx, z: tz, rot: 0, hw: 1.7 * k, hd: 1.7 * k, y0: ty, y1: ty + 6 * k });
      }
    }
  }
  const faders: FadeUnit[] = [];
  const fm = flat.build(undefined, true);
  if (fm) group.add(fm);
  const tm = trees.build();
  if (tm) {
    group.add(tm);
    faders.push(new FadeUnit([tm], treeBoxes, boundOf(treeBoxes)));
  }
  return { group, faders };
}
