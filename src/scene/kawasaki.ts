import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import { TurfVisionScreen } from './turfVision';
import type { Venue, VenueLayout } from './venue';
import { Boxes, Occupancy } from './venueKit';
import { seededRandom } from './spectators';

/**
 * 川崎の作り込み（川崎 ダートのときだけ置く）。ナイター開催の都市型の地方競馬場。
 *  - 地面は芝生ではなく舗装（内馬場はコンクリート、コースの外側はアスファルト。courseWorld の paved）
 *  - 大型スクリーン：向正面の外側に置いて、内馬場越しにメインスタンドの方を向ける。
 *    内馬場は狭く（ホームストレッチと向正面の間が約 110m）、中継俯瞰のカメラ（内側約 60m）より奥に置ける所がないので、
 *    コースの外側に置く（中継カメラから見ると、スクリーンはいつも馬の向こう側＝背景になる）。照明塔と重ならない位置を選ぶ
 *  - コースの外側を囲む高層ビル群（京浜の臨海都市のスカイライン）。夜なので窓に明かり、屋上に航空障害灯。その外は描かない
 */

type TopAt = (x: number, z: number) => number;

export const KAWASAKI_COURSE_ID = 'kawasaki';

/** ビル群の帯（芝の端＝ダートの端からの距離、ブロック）。この外の地面は描かない */
const CITY_FROM = 34;
const CITY_TO = 100;
const KEEP_OUTSIDE = CITY_TO + 4;
/** スクリーン：向正面の外側（外ラチ・照明塔の列より外）。画面は内側＝スタンドの方 */
const SCREEN = { gap: 24, width: 64, height: 17, bottom: 9 };
/** 鳥瞰カメラ（コース全体を真上から）のおよその高さ（実際より低めに見積もって余裕を持たせる）。外周の高いビルがコースにかぶらないよう、ビルの高さをこれで抑える */
const TOPDOWN_HEIGHT = 300;

export function kawasakiLayout(track: CourseTrack): VenueLayout {
  const half = track.def.trackWidth / 2;
  return {
    margin: Math.ceil(half + KEEP_OUTSIDE + 2),
    footprint: [],
    keep: (_s, lateral) => lateral > -(half + KEEP_OUTSIDE),
    paved: true,
  };
}

/** 照明塔の s（scenery の lights と同じ並べ方：every m ごとに外・内・外…） */
function lightPoles(track: CourseTrack): { s: number; outside: boolean }[] {
  const item = track.def.scenery?.find((i) => i.kind === 'lights');
  if (!item || item.kind !== 'lights') return [];
  const mpb = track.def.metersPerBlock;
  const out: { s: number; outside: boolean }[] = [];
  let i = 0;
  for (let d = 0; d <= track.length * mpb - item.every / 2; d += item.every) out.push({ s: d / mpb, outside: i++ % 2 === 0 });
  return out;
}

/**
 * スクリーンの s：メインスタンドの中央の真向かい（向正面）にいちばん近く、照明塔と重ならない所。
 * 外側の照明塔は画面の幅より外、内側の照明塔（内馬場越しに見ると画面の手前に立つ）も画面の幅より外
 */
function screenS(track: CourseTrack): number {
  const st = track.def.stands;
  const f = track.frameAt(st.centerS, 0);
  // スタンドの中央から内馬場を横切った先のコース（向正面）
  let s0 = st.centerS;
  for (let lat = 30; lat < 400; lat += 2) {
    const p = f.position.clone().addScaledVector(f.right, lat);
    const pr = track.project(p.x, p.z);
    if (pr.lateral < 0 || Math.abs(track.diff(pr.s, st.centerS)) > 20) {
      s0 = pr.s;
      break;
    }
  }
  const poles = lightPoles(track);
  const clear = (s: number, insideToo: boolean) =>
    poles.every((p) => (!p.outside && !insideToo) || Math.abs(track.diff(s, p.s)) >= SCREEN.width / 2 + 4);
  for (const insideToo of [true, false]) {
    let best: number | null = null;
    for (let d = 0; d <= 70; d++) {
      for (const s of [s0 + d, s0 - d]) {
        if (best === null && clear(s, insideToo)) best = track.wrap(s);
      }
      if (best !== null) return best;
    }
  }
  return s0;
}

// ---------------------------------------------------------------- 高層ビル群

const WALLS = [0x8d939a, 0xa7adb3, 0x6f757c, 0xbfc4c8, 0x5e6670, 0x7c8792, 0x9aa6b2, 0x4f5966, 0xb4b0a8, 0x6a7a8c];
const LIT = [0xffe2a0, 0xfff1c8, 0xcfe6ff, 0xffd27a];
const DARK_GLASS = [0x1c2530, 0x22303e, 0x2a2f36];

function buildSkyline(track: CourseTrack, topAt: TopAt, occ: Occupancy, avoid: (x: number, z: number) => boolean): THREE.Group {
  const half = track.def.trackWidth / 2;
  const rand = seededRandom(1957);
  const solid = new Boxes();
  const glow = new Boxes();
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
  const ext = track.extent();
  const cx = (ext.minX + ext.maxX) / 2;
  const cz = (ext.minZ + ext.maxZ) / 2;

  /** ビル 1 棟。ローカル +z がコース側。kind：slab = オフィス、stepped = 低層部の上に細い塔、resi = 細長いマンション */
  const tower = (x: number, z: number, rot: number, base: number, w: number, d: number, h: number, kind: 'slab' | 'stepped' | 'resi') => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const at = (list: Boxes, ox: number, oy: number, oz: number, bw: number, bh: number, bd: number, color: number) =>
      list.add(x + ox * c + oz * s, base + oy + bh / 2, z - ox * s + oz * c, bw, bh, bd, rot, color);
    const wall = pick(WALLS);
    /** 窓：階ごとに明かりの帯（ついている階・消えている階）と、縦の柱で格子に */
    const windows = (y0: number, y1: number, bw: number, bd: number, floorH: number, litRate: number) => {
      for (let y = y0 + 0.9; y < y1 - 1; y += floorH) {
        if (rand() < litRate) at(glow, 0, y, 0, bw + 0.15, floorH * 0.45, bd + 0.15, pick(LIT));
        else at(solid, 0, y, 0, bw + 0.15, floorH * 0.45, bd + 0.15, pick(DARK_GLASS));
      }
      for (let u = -bw / 2 + 1.5; u < bw / 2 - 0.5; u += 2.5) at(solid, u, y0, 0, 0.45, y1 - y0, bd + 0.3, wall);
      for (let v = -bd / 2 + 1.5; v < bd / 2 - 0.5; v += 2.5) at(solid, 0, y0, v, bw + 0.3, y1 - y0, 0.45, wall);
    };
    if (kind === 'stepped') {
      const podium = Math.min(12, h * 0.25);
      at(solid, 0, 0, 0, w, podium, d, wall);
      windows(0, podium, w, d, 3.5, 0.7);
      const tw = w * 0.62;
      const td = d * 0.62;
      at(solid, 0, podium, 0, tw, h - podium, td, wall);
      windows(podium, h, tw, td, 3, 0.55);
      at(solid, 0, h, 0, tw * 0.6, 4, td * 0.6, wall); // 頂部
      at(solid, 0, h + 4, 0, 0.4, 10, 0.4, 0xdddddd); // アンテナ
      at(glow, 0, h + 14, 0, 0.9, 0.9, 0.9, 0xff3020); // 航空障害灯
    } else {
      at(solid, 0, 0, 0, w, h, d, wall);
      windows(0, h, w, d, kind === 'resi' ? 2.8 : 3.2, kind === 'resi' ? 0.65 : 0.5);
      if (kind === 'resi') {
        // マンションのバルコニー（コース側）
        for (let y = 2.8; y < h - 1; y += 2.8) at(solid, 0, y - 0.2, d / 2 + 0.4, w * 0.92, 0.25, 0.8, 0xd8d8d8);
      }
      at(solid, 0, h, 0, w + 0.4, 0.8, d + 0.4, 0x4a4f55); // 屋上の縁
      if (h > 50) {
        at(solid, -w * 0.2, h + 0.8, 0, w * 0.35, 3, d * 0.35, 0x8d939a); // 塔屋
        for (const [u, v] of [[-0.5, -0.5], [0.5, 0.5]]) at(glow, u * w, h + 0.8, v * d, 0.7, 0.7, 0.7, 0xff3020);
      }
    }
  };

  /** s・lateral（中心）にビルを置けるか調べて置く。四隅と中心がどれもコースから十分離れていて、避ける所でなく、ほかと重ならない */
  const tryPlace = (s: number, lat: number, w: number, d: number, h: number, kind: 'slab' | 'stepped' | 'resi') => {
    const f = track.frameAt(s, lat);
    const rot = Math.atan2(-f.dir.z, f.dir.x) + (track.side === 1 ? 0 : Math.PI);
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    let base = Infinity;
    let edge = Infinity;
    for (const [u, v] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      const x = f.position.x + u * w * c + v * d * sn;
      const z = f.position.z - u * w * sn + v * d * c;
      const p = track.project(x, z);
      if (p.lateral > -(half + CITY_FROM - 2) || p.lateral < -(half + KEEP_OUTSIDE - 1) || avoid(x, z)) return;
      base = Math.min(base, topAt(x, z));
      edge = Math.min(edge, -p.lateral - half);
    }
    // 鳥瞰カメラから見て、ビルの屋上がコースにかぶらない高さに抑える（コースの中心から遠い所ほど低く）
    const r = Math.hypot(f.position.x - cx, f.position.z - cz);
    const maxH = ((edge - 8) * TOPDOWN_HEIGHT) / Math.max(1, r);
    const hh = Math.min(h, maxH);
    if (hh < 14) return;
    if (!occ.free(f.position.x, f.position.z, rot, w, d, 1.2)) return;
    occ.take(f.position.x, f.position.z, rot, w, d, 1.2);
    tower(f.position.x, f.position.z, rot, base - 0.2, w, d, hh, kind);
  };

  // 奥へ行くほど高く。手前の列は中層、奥は超高層
  const rows: { from: number; to: number; h: [number, number] }[] = [
    { from: CITY_FROM, to: CITY_FROM + 16, h: [18, 40] },
    { from: CITY_FROM + 18, to: CITY_FROM + 38, h: [35, 75] },
    { from: CITY_FROM + 40, to: CITY_TO, h: [55, 120] },
  ];
  for (const row of rows) {
    let s = rand() * 8;
    while (s < track.length) {
      const r = rand();
      const kind = r < 0.45 ? 'slab' : r < 0.75 ? 'resi' : 'stepped';
      const w = kind === 'resi' ? 10 + rand() * 6 : 14 + rand() * 10;
      const maxD = row.to - row.from;
      const d = Math.min(maxD, kind === 'resi' ? 9 + rand() * 4 : 12 + rand() * 8);
      const h = row.h[0] + rand() * (row.h[1] - row.h[0]);
      const lat = -(half + row.from + d / 2 + rand() * Math.max(0, maxD - d));
      tryPlace(s, lat, w, d, h, kind);
      s += (w + 3 + rand() * 3) / Math.max(0.3, 1 - track.curvatureAt(s) * lat);
    }
  }
  // すき間埋め
  for (let tries = 0; tries < 3000; tries++) {
    const s = rand() * track.length;
    const w = 10 + rand() * 8;
    const d = 9 + rand() * 6;
    const lat = -(half + CITY_FROM + d / 2 + rand() * (CITY_TO - CITY_FROM - d));
    const far = (-lat - half - CITY_FROM) / (CITY_TO - CITY_FROM);
    tryPlace(s, lat, w, d, 20 + far * 70 + rand() * 25, rand() < 0.5 ? 'resi' : 'slab');
  }

  const g = new THREE.Group();
  g.name = 'kawasaki-skyline';
  const s = solid.build();
  if (s) g.add(s);
  const gl = glow.build(new THREE.MeshBasicMaterial({ color: 0xffffff }), false);
  if (gl) g.add(gl);
  return g;
}

// ---------------------------------------------------------------- まとめ

export function buildKawasakiVenue(track: CourseTrack, topAt: TopAt): Venue {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  const group = new THREE.Group();
  group.name = 'kawasaki-venue';
  const occ = new Occupancy();

  const s = screenS(track);
  const lateral = -(half + SCREEN.gap);
  const screen = new TurfVisionScreen(track, topAt, {
    s,
    lateral,
    width: SCREEN.width,
    height: SCREEN.height,
    bottom: SCREEN.bottom,
    sign: 'KAWASAKI RACECOURSE  TURF VISION',
    heading: '川崎競馬場',
    welcome: ['KAWASAKI', '川崎競馬場へようこそ'],
    faceInward: true,
  });
  group.add(screen.group);
  // スクリーンの周り（支柱・控え ＋ 余裕）は空けておく
  const f = track.frameAt(s, lateral - 4);
  occ.take(f.position.x, f.position.z, Math.atan2(-f.dir.z, f.dir.x), SCREEN.width + 12, 20);

  // メインスタンド（とその裏）、ゴール前（リプレイのカメラ）は避ける
  const avoid = (x: number, z: number) => {
    const p = track.project(x, z);
    if (p.lateral < 0 && Math.abs(track.diff(p.s, st.centerS)) < st.length / 2 + 14 && -p.lateral < st.offset + 36) return true;
    return Math.abs(track.diff(p.s, track.def.finishS)) < 30 && p.lateral < 0 && -p.lateral < half + 30;
  };
  group.add(buildSkyline(track, topAt, occ, avoid));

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
