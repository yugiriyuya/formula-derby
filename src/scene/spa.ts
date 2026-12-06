import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import { TurfVisionScreen } from './turfVision';
import type { Venue, VenueLayout } from './venue';
import { boundOf, Boxes, FadeUnit, meshesOf, obbOfObject, Occupancy, sightLines, type Obb } from './venueKit';
import { buildStand, findStandSpots } from './interlagos';
import { seededRandom } from './spectators';

/**
 * スパ・フランコルシャンの作り込み（スパのときだけ置く）。アルデンヌの森の中のロングコース。
 *  - コースの内外を埋める針葉樹の森と、段々に盛り上がった丘（コース・ラチ・ピット・オー・ルージュ〜ラディオンの法面には近づけない）
 *  - メインスタンドに加えて、コースの奥（ケメル・ストレート沿い・後半のコーナー）にも点在するスタンド（黒・黄・赤＝ベルギーの色）
 *  - 大型スクリーン：内馬場が狭い（メインスタンドの正面はケメル・ストレートまで約 70m）ので、
 *    ケメル・ストレートの外側に置いて、内馬場越しにメインスタンドの方を向ける（中継俯瞰のカメラから見ると、いつも馬の向こう側）
 *  - 中継俯瞰などのカメラと馬群の間に入ったスタンド・木・丘は半透明に透かす（モナコと同じ仕組み）
 *  - 森の帯より外の地面は描かない
 */

type TopAt = (x: number, z: number) => number;

export const SPA_COURSE_ID = 'spa';

/** コースの外側に残す森の帯（芝の端から、ブロック）。この外の地面は描かない */
const KEEP_OUTSIDE = 62;
/** スクリーン：コースの外側に置いて内側（スタンド）を向ける。内馬場の森越しに見えるよう下端を高く */
const SCREEN = { gap: 24, width: 72, height: 17, bottom: 15 };
/** 森の透かしの単位（この大きさの区画ごとに 1 つのメッシュ） */
const CHUNK = 56;
/** スタンドの座席の色（ベルギーの黒・黄・赤） */
const BELGIAN = [0x2a2a2a, 0xf2c230, 0xd8262b];

export function spaLayout(track: CourseTrack): VenueLayout {
  const half = track.def.trackWidth / 2;
  return {
    margin: Math.ceil(half + KEEP_OUTSIDE + 2),
    footprint: [],
    keep: (_s, lateral) => lateral > -(half + KEEP_OUTSIDE),
  };
}

/**
 * スクリーンの s：メインスタンドの中央から内馬場を横切った先のコース（ケメル・ストレート）で、
 * 画面の幅ぶんの土地がコースの外側にきれいに取れる所（ほかの区間に近すぎない）
 */
function screenSpot(track: CourseTrack): number {
  const st = track.def.stands;
  const half = track.def.trackWidth / 2;
  const f = track.frameAt(st.centerS, 0);
  let s0 = st.centerS;
  for (let lat = 30; lat < 400; lat += 2) {
    const p = f.position.clone().addScaledVector(f.right, lat);
    const pr = track.project(p.x, p.z);
    if (pr.lateral < 0 || Math.abs(track.diff(pr.s, st.centerS)) > 20) {
      s0 = pr.s;
      break;
    }
  }
  const fits = (s: number) => {
    const fr = track.frameAt(s, 0);
    for (let u = -SCREEN.width / 2 - 4; u <= SCREEN.width / 2 + 4; u += 4) {
      for (const v of [SCREEN.gap - 4, SCREEN.gap + 6]) {
        const lat = -(half + v);
        const x = fr.position.x + fr.dir.x * u + fr.right.x * lat;
        const z = fr.position.z + fr.dir.z * u + fr.right.z * lat;
        const p = track.project(x, z);
        if (p.lateral > -(half + 12) || Math.abs(track.diff(p.s, s)) > SCREEN.width) return false;
      }
    }
    return true;
  };
  for (let d = 0; d <= 120; d += 2) for (const s of [s0 + d, s0 - d]) if (fits(s)) return track.wrap(s);
  return s0;
}

// ---------------------------------------------------------------- 丘

export interface Hill {
  /** 段（下から）：中心・向き・半分の幅と奥行き・上面の高さ */
  tiers: { x: number; z: number; rot: number; hw: number; hd: number; top: number }[];
}

/** 段々の丘（ブロックの世界に合わせて、少しずつ小さくなる箱を重ねる）。上の段ほど濃い緑 */
export function buildHills(
  topAt: TopAt,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  occ: Occupancy,
  ok: (x: number, z: number, minEdge: number) => boolean,
  rand: () => number,
): { hills: Hill[]; group: THREE.Group; faders: FadeUnit[] } {
  const hills: Hill[] = [];
  const group = new THREE.Group();
  group.name = 'spa-hills';
  const faders: FadeUnit[] = [];
  const greens = [0x5f9f35, 0x579631, 0x4c8a2c, 0x437d28, 0x3a7024];
  for (let tries = 0; tries < 900 && hills.length < 26; tries++) {
    const x = bounds.minX + rand() * (bounds.maxX - bounds.minX);
    const z = bounds.minZ + rand() * (bounds.maxZ - bounds.minZ);
    const hw = 10 + rand() * 14;
    const hd = 8 + rand() * 10;
    const rot = rand() * Math.PI;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    let good = true;
    let base = Infinity;
    for (const [u, v] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1], [0, -1], [1, 0], [-1, 0]]) {
      const px = x + u * hw * c + v * hd * s;
      const pz = z - u * hw * s + v * hd * c;
      if (px < bounds.minX + 2 || px > bounds.maxX - 2 || pz < bounds.minZ + 2 || pz > bounds.maxZ - 2 || !ok(px, pz, 16)) {
        good = false;
        break;
      }
      base = Math.min(base, topAt(px, pz));
    }
    if (!good || !occ.free(x, z, rot, hw * 2, hd * 2, 2)) continue;
    occ.take(x, z, rot, hw * 2, hd * 2, 2);
    const tiers = 3 + Math.floor(rand() * 3);
    const step = 2.5 + rand() * 1.5;
    const hill: Hill = { tiers: [] };
    const boxes = new Boxes();
    let y = base - 0.5;
    for (let t = 0; t < tiers; t++) {
      const k = 1 - t * (0.75 / tiers);
      // 段ごとに少しずらして、自然な起伏に
      const ox = (rand() - 0.5) * hw * 0.15;
      const oz = (rand() - 0.5) * hd * 0.15;
      const tx = x + ox;
      const tz = z + oz;
      boxes.add(tx, y + step / 2, tz, hw * 2 * k, step, hd * 2 * k, rot, greens[Math.min(greens.length - 1, t)]);
      y += step;
      hill.tiers.push({ x: tx, z: tz, rot, hw: hw * k, hd: hd * k, top: y });
    }
    hills.push(hill);
    const mesh = boxes.build(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    if (mesh) {
      group.add(mesh);
      faders.push(new FadeUnit([mesh], [{ x, z, rot, hw, hd, y0: base - 1, y1: y + 0.5 }]));
    }
  }
  return { hills, group, faders };
}

/** 丘の上の高さ（丘がなければ -Infinity） */
export function hillTopAt(hills: readonly Hill[], x: number, z: number): number {
  let top = -Infinity;
  for (const h of hills) {
    for (const t of h.tiers) {
      const dx = x - t.x;
      const dz = z - t.z;
      const c = Math.cos(t.rot);
      const s = Math.sin(t.rot);
      if (Math.abs(dx * c - dz * s) <= t.hw && Math.abs(dx * s + dz * c) <= t.hd) top = Math.max(top, t.top);
    }
  }
  return top;
}

// ---------------------------------------------------------------- 森

/** 森の色（省略時はスパの常緑の森）。岩倉の秋の森は紅葉・黄葉を混ぜる */
export interface ForestPalette {
  conifer?: number[];
  broad?: number[];
  /** 広葉樹の割合 */
  broadChance?: number;
}

/**
 * 針葉樹（ときどき広葉樹）の森。コースから離れるほど背が高い。区画（CHUNK）ごとに 1 つのメッシュにまとめ、
 * カメラと馬の間に入った区画だけ透かす
 */
export function buildForest(
  track: CourseTrack,
  topAt: TopAt,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  occ: Occupancy,
  ok: (x: number, z: number, minEdge: number) => boolean,
  hills: readonly Hill[],
  rand: () => number,
  palette: ForestPalette = {},
): { group: THREE.Group; faders: FadeUnit[] } {
  const chunks = new Map<string, { boxes: Boxes; obbs: Obb[] }>();
  const conifer = palette.conifer ?? [0x1f4f2a, 0x24572e, 0x2d6236, 0x1a4524];
  const broad = palette.broad ?? [0x3f7f3a];
  const broadChance = palette.broadChance ?? 0.15;
  const area = (bounds.maxX - bounds.minX) * (bounds.maxZ - bounds.minZ);
  const attempts = Math.round(area / 7);
  for (let i = 0; i < attempts; i++) {
    const x = bounds.minX + 2 + rand() * (bounds.maxX - bounds.minX - 4);
    const z = bounds.minZ + 2 + rand() * (bounds.maxZ - bounds.minZ - 4);
    if (!ok(x, z, 6)) continue;
    if (!occ.free(x, z, 0, 2.6, 2.6, 0)) continue;
    occ.take(x, z, 0, 2.6, 2.6, 0);
    const p = track.project(x, z);
    const edge = Math.abs(p.lateral) - track.halfWidthAt(p.s);
    // コースの近くは低い木、離れるほど高い木
    const k = 0.7 + Math.min(1, edge / 30) * 0.6 + rand() * 0.35;
    const y = Math.max(topAt(x, z), hillTopAt(hills, x, z));
    const key = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
    let chunk = chunks.get(key);
    if (!chunk) chunks.set(key, (chunk = { boxes: new Boxes(), obbs: [] }));
    const b = chunk.boxes;
    b.add(x, y + 1.2 * k, z, 0.6 * k, 2.4 * k, 0.6 * k, 0, 0x5a3f28);
    if (rand() < broadChance) {
      // 広葉樹
      b.add(x, y + 4.2 * k, z, 3.6 * k, 3.4 * k, 3.6 * k, rand(), broad.length > 1 ? broad[Math.floor(rand() * broad.length)] : broad[0]);
      chunk.obbs.push({ x, z, rot: 0, hw: 2.6 * k, hd: 2.6 * k, y0: y, y1: y + 6.2 * k });
    } else {
      const c = conifer[Math.floor(rand() * conifer.length)];
      const rot = rand() * Math.PI;
      let ty = y + 2 * k;
      for (const [w, h] of [[3.6, 2.2], [2.8, 2], [2, 1.8], [1.1, 1.5]]) {
        b.add(x, ty + (h * k) / 2, z, w * k, h * k, w * k, rot, c);
        ty += h * k * 0.8;
      }
      chunk.obbs.push({ x, z, rot: 0, hw: 2 * k, hd: 2 * k, y0: y, y1: ty + 0.5 });
    }
  }
  const group = new THREE.Group();
  group.name = 'spa-forest';
  const faders: FadeUnit[] = [];
  for (const c of chunks.values()) {
    const mesh = c.boxes.build(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    if (!mesh) continue;
    group.add(mesh);
    faders.push(new FadeUnit([mesh], c.obbs, boundOf(c.obbs)));
  }
  return { group, faders };
}

// ---------------------------------------------------------------- まとめ

export function buildSpaVenue(track: CourseTrack, topAt: TopAt, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): Venue {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  const pit = track.def.pitLane;
  const group = new THREE.Group();
  group.name = 'spa-venue';
  const occ = new Occupancy();
  const rand = seededRandom(1921);

  // 大型スクリーン（ケメル・ストレートの外側から、内馬場越しにメインスタンドへ）
  const s = screenSpot(track);
  const lateral = -(half + SCREEN.gap);
  const screen = new TurfVisionScreen(track, topAt, {
    s,
    lateral,
    width: SCREEN.width,
    height: SCREEN.height,
    bottom: SCREEN.bottom,
    sign: 'SPA-FRANCORCHAMPS  TURF VISION',
    heading: 'スパ・フランコルシャン',
    welcome: ['SPA-FRANCORCHAMPS', 'アルデンヌの森へようこそ'],
    faceInward: true,
  });
  group.add(screen.group);
  const sf = track.frameAt(s, lateral - 4);
  occ.take(sf.position.x, sf.position.z, Math.atan2(-sf.dir.z, sf.dir.x), SCREEN.width + 12, 22);

  /** 森・丘・スタンドを置いてよい所：描く地面で、コース（芝の端から minEdge）・ピット・メインスタンド・ゴール前から離れている */
  const ok = (x: number, z: number, minEdge: number) => {
    const p = track.project(x, z);
    if (p.lateral < -(half + KEEP_OUTSIDE - 1)) return false;
    if (Math.abs(p.lateral) - track.halfWidthAt(p.s) < minEdge) return false;
    const pl = track.pitLateralAt(p.s);
    if (pl !== null && p.lateral > 0 && p.lateral < pl + pit.width / 2 + 14) return false;
    if (p.lateral < 0 && Math.abs(track.diff(p.s, st.centerS)) < st.length / 2 + 12 && -p.lateral < st.offset + 36) return false;
    if (Math.abs(track.diff(p.s, track.def.finishS)) < 30 && p.lateral < 0 && -p.lateral < half + 30) return false;
    return true;
  };

  // スタンド（コースの内外の奥の方まで点在）。先に置いて、森・丘はその周りに
  // 起伏が大きいので斜面にも置き（土台で埋める）、コース全体に散らばるよう同じ側は 150m 以上離す
  const stands = findStandSpots(track, topAt, occ, (x, z) => !ok(x, z, 8), { inside: 5, outside: 7 }, { maxSlope: 4, minGap: 120, lengths: [56, 40, 30] });
  const faders: FadeUnit[] = [];
  stands.forEach((spot, i) => {
    const g = buildStand(track, topAt, spot, 500 + i * 13, BELGIAN);
    group.add(g);
    faders.push(new FadeUnit(meshesOf(g), [obbOfObject(g)]));
  });
  const hills = buildHills(topAt, bounds, occ, ok, rand);
  group.add(hills.group);
  const forest = buildForest(track, topAt, bounds, occ, ok, hills.hills, rand);
  group.add(forest.group);
  faders.push(...hills.faders, ...forest.faders);

  const hideInVideo: THREE.Object3D[] = [];
  return {
    group,
    screenCenter: screen.center.clone(),
    hideInVideo,
    update(dt, renderer, scene, viewer, race, live) {
      // カメラと馬群の間に入ったスタンド・丘・森の区画を透かす
      const lines = sightLines(viewer.position, race, track, topAt, live);
      for (const u of faders) u.step(lines.length && u.blocks(lines) ? 0.15 : 1, dt);
      screen.update(dt, renderer, scene, viewer, race, live, hideInVideo);
    },
  };
}
