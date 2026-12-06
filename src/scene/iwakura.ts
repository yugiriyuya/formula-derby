import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import type { RaceHorse } from '../race/RaceHorse';
import type { Venue, VenueLayout } from './venue';
import { Boxes, FadeUnit, Occupancy, sightLines } from './venueKit';
import { seededRandom } from './spectators';
import { buildForest } from './spa';
import { buildCity } from './tokyo';
import { buildTunnel } from './monaco';
import { rippleNormalMap } from './kyoto';
import { AUTUMN, autumnLeaf, buildOldRoad, inEastValley, nearOldRoad, buildCampus, buildKaikan, buildPrince, buildStation, buildTunnelMountain, inCampus, inStation, nearSchool, onIwakuraDori, px, pxLen, toPx } from './iwakuraBuildings';

/**
 * 岩倉（オリジナルコース）の景観。地図（画像 px）の座標をそのままワールドに写して置く（originals.ts の IWAKURA と同じ縮尺）。
 *  - 内馬場：宝が池公園の山（段々の丘と森）と、国際会館の南西の宝ヶ池（池）、松ヶ崎・同志社のグラウンド
 *  - 同志社中高：北東の切り返し（s 100〜300m）の両脇に校舎が並び、キャンパスの中を抜ける
 *  - 狐坂（西側の急な上り）のトンネル
 *  - 外周（と東側・南側の内側の沿道）は日本の住宅街。その外の地面は描かない
 *  - ホームストレート（国際会館前）の内側、ピットの裏に大型スクリーン
 *  - 中継俯瞰などのカメラと馬群の間に入ったトンネル・校舎・住宅・丘・森は透かす
 */

type TopAt = (x: number, z: number) => number;

export const IWAKURA_COURSE_ID = 'iwakura';


/** 住宅街の帯（芝の端からの距離、ブロック）。外側はこの外の地面を描かない */
const CITY = { from: 6, to: 40 };
const KEEP_OUTSIDE = CITY.to + 4;
/** 国際会館とその正面のスクリーン：ホームストレートの内側、ピット・厩舎の裏（中継俯瞰のカメラ＝内側約 48 ブロックより奥） */
const SCREEN = { lateral: 52, width: 72, height: 17, bottom: 8 };
/** 狐坂の山の区間（トンネルの前後 60m）。この範囲の家は撤去して山と森にする */
const MOUNTAIN_CLEAR_M = 60;
/** 区間（m） */
const ZONE = {
  /** 狐坂トンネル（山の頂上を抜ける） */
  tunnel: [2285, 2405],
  /** 内側にも沿道の家を並べる所（北山通） */
  insideHouses: [1570, 1850],
  /** 山道（三宅八幡口〜北山通への合流）：両側を山にして家は置かない */
  mountainRoad: [808, 1569],
  /** 同志社のまわり：外側の地面を広く描く（校舎・北の敷地が地面の端に浮かないように） */
  campus: [120, 640],
};
/** 山道の外側・キャンパスの外側に地面を描く幅（ブロック） */
const KEEP_MOUNTAIN = 84;
const KEEP_CAMPUS = 150;
/** 池：地図の楕円の和（px）。宝ヶ池の、北東と南に入り江のある形 */
const POND = [
  { x: 385, y: 520, rx: 70, ry: 75 },
  { x: 452, y: 468, rx: 42, ry: 24 },
  { x: 410, y: 622, rx: 30, ry: 36 },
  { x: 318, y: 562, rx: 30, ry: 30 },
];
/** グラウンド（地図の px の中心と大きさ） */
const FIELDS = [{ x: 135, y: 878, w: 150, h: 110, name: '松ヶ崎グラウンド' }];
const WATER_Y = 0.12;

/** 外側に地面を描く幅（ブロック）：山道とキャンパスは広く */
function keepOutsideAt(track: CourseTrack, s: number) {
  const m = track.wrap(s) * track.def.metersPerBlock;
  if (m >= ZONE.mountainRoad[0] && m <= ZONE.mountainRoad[1]) return KEEP_MOUNTAIN;
  if (m >= ZONE.campus[0] && m <= ZONE.campus[1]) return KEEP_CAMPUS;
  return KEEP_OUTSIDE;
}

/** 地面を描く所：コースの内側と外側の帯（山道・キャンパスは広く）、山道の外の谷（旧道と山） */
function keepAt(track: CourseTrack, s: number, lateral: number, x: number, z: number) {
  return lateral > -(track.halfWidthAt(s) + keepOutsideAt(track, s)) || inEastValley(x, z);
}

export function iwakuraLayout(track: CourseTrack): VenueLayout {
  const half = track.def.trackWidth / 2;
  return {
    margin: Math.ceil(half + KEEP_MOUNTAIN + 2),
    footprint: [],
    keep: (s, lateral, x, z) => keepAt(track, s, lateral, x, z),
  };
}

const inPondPx = (x: number, y: number, pad = 0) =>
  POND.some((e) => ((x - e.x) / (e.rx + pad)) ** 2 + ((y - e.y) / (e.ry + pad)) ** 2 < 1);
const inPond = (x: number, z: number, padPx = 0) => {
  const p = toPx(x, z);
  return inPondPx(p.x, p.y, padPx);
};
const inField = (x: number, z: number, padPx = 0) => {
  const p = toPx(x, z);
  return FIELDS.some((f) => Math.abs(p.x - f.x) < f.w / 2 + padPx && Math.abs(p.y - f.y) < f.h / 2 + padPx);
};

// ---------------------------------------------------------------- 宝ヶ池

function buildPond(track: CourseTrack, topAt: TopAt): { group: THREE.Group; water: THREE.MeshPhongMaterial } {
  const group = new THREE.Group();
  group.name = 'iwakura-pond';
  // 池の範囲のマス（コースから十分離れた所だけ）
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const e of POND) {
    const a = px(e.x - e.rx, e.y - e.ry);
    const b = px(e.x + e.rx, e.y + e.ry);
    x0 = Math.min(x0, a.x);
    z0 = Math.min(z0, a.z);
    x1 = Math.max(x1, b.x);
    z1 = Math.max(z1, b.z);
  }
  const water = (x: number, z: number) => {
    if (!inPond(x, z)) return false;
    const p = track.project(x, z);
    return p.lateral - track.halfWidthAt(p.s) > 10;
  };
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const curb = new Boxes();
  const stones = [0x9c978c, 0xb1ab9e, 0x8a867c];
  for (let z = Math.floor(z0) - 1; z <= Math.ceil(z1) + 1; z++) {
    let run: number | null = null;
    for (let x = Math.floor(x0) - 1; x <= Math.ceil(x1) + 2; x++) {
      const w = water(x + 0.5, z + 0.5);
      if (w && run === null) run = x;
      if (!w && run !== null) {
        const base = pos.length / 3;
        const y = topAt(run, z) + WATER_Y;
        pos.push(run, y, z, run, y, z + 1, x, y, z + 1, x, y, z);
        uv.push(run / 24, z / 24, run / 24, (z + 1) / 24, x / 24, (z + 1) / 24, x / 24, z / 24);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        run = null;
      }
      if (!w) {
        let edge = false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (water(x + 0.5 + dx, z + 0.5 + dz)) edge = true;
        if (edge) curb.add(x + 0.5, topAt(x + 0.5, z + 0.5) + 0.14, z + 0.5, 1, 0.28, 1, 0, stones[Math.abs(x * 7 + z * 13) % stones.length]);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mat = new THREE.MeshPhongMaterial({
    color: 0x2f6f7a,
    emissive: 0x0a2228,
    specular: 0x6f8f9c,
    shininess: 45,
    normalMap: rippleNormalMap(),
    normalScale: new THREE.Vector2(0.35, 0.35),
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = true;
  group.add(mesh);
  const c = curb.build(undefined, false);
  if (c) group.add(c);
  return { group, water: mat };
}

/** グラウンド（土の面と白線・ゴール） */
function buildFields(topAt: TopAt): THREE.Group {
  const g = new THREE.Group();
  g.name = 'iwakura-fields';
  const b = new Boxes();
  for (const f of FIELDS) {
    const c = px(f.x, f.y);
    const w = pxLen(f.w);
    const d = pxLen(f.h);
    const y = topAt(c.x, c.z);
    b.add(c.x, y + 0.06, c.z, w, 0.12, d, 0, 0xc9a877);
    // 白線（外周とセンターライン）とゴール
    b.add(c.x, y + 0.14, c.z - d / 2 + 1, w - 2, 0.04, 0.3, 0, 0xffffff);
    b.add(c.x, y + 0.14, c.z + d / 2 - 1, w - 2, 0.04, 0.3, 0, 0xffffff);
    b.add(c.x - w / 2 + 1, y + 0.14, c.z, 0.3, 0.04, d - 2, 0, 0xffffff);
    b.add(c.x + w / 2 - 1, y + 0.14, c.z, 0.3, 0.04, d - 2, 0, 0xffffff);
    b.add(c.x, y + 0.14, c.z, 0.3, 0.04, d - 2, 0, 0xffffff);
    for (const sx of [-1, 1]) b.add(c.x + sx * (w / 2 - 1.5), y + 1.2, c.z, 0.3, 2.4, 6, 0, 0xffffff);
  }
  const m = b.build(undefined, false);
  if (m) g.add(m);
  return g;
}

// ---------------------------------------------------------------- まとめ

export function buildIwakuraVenue(track: CourseTrack, topAt: TopAt, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): Venue {
  const half = track.def.trackWidth / 2;
  const st = track.def.stands;
  const pit = track.def.pitLane;
  const mpb = track.def.metersPerBlock;
  const group = new THREE.Group();
  group.name = 'iwakura-venue';
  const occ = new Occupancy();
  const rand = seededRandom(2025);

  // ホームストレート（国際会館前）は高台で、国際会館を置く内馬場は法面の下。その高低差だけスクリーンを持ち上げて、
  // スタンドからピット・厩舎越しに画面全体が見えるようにする
  const trackY = topAt(track.frameAt(st.centerS, 0).position.x, track.frameAt(st.centerS, 0).position.z);
  const sp = track.frameAt(st.centerS, SCREEN.lateral).position;
  const lift = Math.max(0, trackY - topAt(sp.x, sp.z));
  // 国立京都国際会館（正面の壁にスクリーン）と、ザ・プリンス京都宝ヶ池風のピット棟
  const kaikan = buildKaikan(track, topAt, occ, { s: st.centerS, front: SCREEN.lateral }, { width: SCREEN.width, height: SCREEN.height, bottom: SCREEN.bottom, lift });
  group.add(kaikan.group, kaikan.screen.group);
  const screen = kaikan.screen;
  const prince = buildPrince(track, topAt, occ);
  group.add(prince.group);

  const pond = buildPond(track, topAt);
  group.add(pond.group);
  group.add(buildFields(topAt));
  // 狐坂トンネルと、それを覆う山
  const tunnel = buildTunnel(track, topAt, ZONE.tunnel);
  group.add(tunnel.group);
  const mountain = buildTunnelMountain(track, topAt, ZONE.tunnel);
  group.add(mountain.group);
  // 同志社中高のキャンパス（グラウンド・テニスコート・校舎・体育館・並木道）
  const campus = buildCampus(track, topAt, occ);
  group.add(campus.group);
  // 地下鉄・国際会館駅の駅前（岩倉通の南。ロータリー・バス乗り場・駅の出入口棟）
  const station = buildStation(track, topAt, occ);
  group.add(station.group);

  const inRange = (s: number, [a, b]: readonly number[]) => {
    const m = track.wrap(s) * mpb;
    return m >= a && m <= b;
  };
  // 家を置かない所：メインスタンドとその裏・ゴール前（リプレイのカメラ）・狐坂の山（トンネルの前後）・キャンパス・池・グラウンド
  const nearMountain = (s: number, lateral: number) =>
    inRange(s, [ZONE.tunnel[0] - MOUNTAIN_CLEAR_M, ZONE.tunnel[1] + MOUNTAIN_CLEAR_M]) || mountain.contains(s, lateral);
  // 山道のまわり（中心から約 110 ブロック以内）には家を置かない
  const mtnPts: { x: number; z: number }[] = [];
  for (let m = ZONE.mountainRoad[0]; m <= ZONE.mountainRoad[1]; m += 10) {
    const f = track.frameAt(m / mpb, 0).position;
    mtnPts.push({ x: f.x, z: f.z });
  }
  const nearMountainRoad = (x: number, z: number) => mtnPts.some((q) => Math.abs(q.x - x) < 110 && Math.abs(q.z - z) < 110 && Math.hypot(q.x - x, q.z - z) < 110);
  const avoid = (x: number, z: number) => {
    const p = track.project(x, z);
    if (p.lateral < 0 && Math.abs(track.diff(p.s, st.centerS)) < st.length / 2 + 12 && -p.lateral < st.offset + 36) return true;
    if (Math.abs(track.diff(p.s, track.def.finishS)) < 30 && p.lateral < 0 && -p.lateral < half + 30) return true;
    if (nearMountain(p.s, p.lateral) || inRange(p.s, ZONE.mountainRoad) || inEastValley(x, z) || nearMountainRoad(x, z)) return true;
    return inCampus(x, z) || inStation(x, z) || nearSchool(x, z) || onIwakuraDori(x, z) || inPond(x, z, 6) || inField(x, z, 4);
  };
  // 住宅街：外側の帯と、東側〜北山通の内側の沿道
  const outside = buildCity(track, topAt, occ, avoid, { from: CITY.from, to: CITY.to, keep: KEEP_OUTSIDE, chunk: 48, seed: 511, name: 'iwakura-town', kyoto: true });
  const inside = buildCity(track, topAt, occ, avoid, {
    from: CITY.from,
    to: 24,
    keep: 26,
    side: 1,
    sOk: (s) => inRange(s, ZONE.insideHouses),
    chunk: 48,
    seed: 733,
    name: 'iwakura-town-inside',
    kyoto: true,
  });
  group.add(outside.group, inside.group);

  // 国際会館・プリンス棟のまわりには木を寄せない
  const clearAround = (obj: THREE.Object3D, pad: number) => {
    obj.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(obj);
    return (x: number, z: number) => x > b.min.x - pad && x < b.max.x + pad && z > b.min.z - pad && z < b.max.z + pad;
  };
  const nearKaikan = clearAround(kaikan.group, 10);
  const nearPrince = clearAround(prince.group, 6);
  // 内馬場：宝が池公園の山（丘と森）。コース・ピット・スクリーン・池・グラウンド・沿道の家から離す
  const ok = (x: number, z: number, minEdge: number) => {
    if (!track.insideLoop(x, z)) return false;
    const p = track.project(x, z);
    if (p.lateral - track.halfWidthAt(p.s) < minEdge) return false;
    const pl = track.pitLateralAt(p.s);
    if (pl !== null && p.lateral < pl + pit.width / 2 + 14) return false;
    if (mountain.contains(p.s, p.lateral) || inCampus(x, z) || inStation(x, z) || onIwakuraDori(x, z)) return false;
    if (nearKaikan(x, z) || nearPrince(x, z)) return false;
    return !inPond(x, z, 5) && !inField(x, z, 3);
  };
  // 宝が池公園の大きな山（内馬場の森の大部分を覆う）。ふもとの残りに森
  // 山道の外側（東）も山にする（地面を描く範囲の外は山を置かないが、山すそにもしない）
  const classify = (x: number, z: number): 0 | 1 | 2 => {
    if (nearSchool(x, z) || !occ.free(x, z, 0, 4, 4, 0) || nearOldRoad(x, z, 8)) return 0;
    if (track.insideLoop(x, z)) return ok(x, z, inRoadZone(x, z) ? 7 : 14) ? 1 : 0;
    const p = track.project(x, z);
    if (!inRange(p.s, ZONE.mountainRoad) && !inEastValley(x, z)) return 0;
    const away = -p.lateral - track.halfWidthAt(p.s);
    if (away < 7) return 0;
    return keepAt(track, p.s, p.lateral, x, z) ? 1 : 2;
  };
  // 山道のそばは山すそを短くして、山を切り開いた切り通しのように
  const inRoadZone = (x: number, z: number) => {
    const p = track.project(x, z);
    return inRange(p.s, ZONE.mountainRoad) && Math.abs(p.lateral) - track.halfWidthAt(p.s) < 70;
  };
  const infieldMountain = buildInfieldMountain(topAt, bounds, classify, (x, z) => (inRoadZone(x, z) ? 3 : BIG_MOUNTAIN.foot));
  group.add(infieldMountain.group);
  // 走らない旧道（三宅八幡〜宝ヶ池駅〜北山通）。谷底に景観として残す
  const oldRoad = buildOldRoad(track, topAt, (x, z) => {
    const p = track.project(x, z);
    return keepAt(track, p.s, p.lateral, x, z);
  });
  group.add(oldRoad.group);
  const forest = buildForest(track, topAt, bounds, occ, (x, z, e) => ok(x, z, e) && infieldMountain.heightAt(x, z) < 1, [], rand, {
    conifer: AUTUMN.evergreen,
    broad: [...AUTUMN.maple, ...AUTUMN.ginkgo],
    broadChance: 0.5,
  });
  group.add(forest.group);

  const faders = [
    kaikan.fader,
    prince.fader,
    ...campus.faders,
    ...station.faders,
    ...outside.faders,
    ...inside.faders,
    ...infieldMountain.faders,
    ...oldRoad.faders,
    ...forest.faders,
  ];

  const hideInVideo: THREE.Object3D[] = [];
  const near = 25 / mpb;
  let tunnelOpacity = 1;
  let savedTunnel = 1;
  const savedFaders: [FadeUnit, number][] = [];
  const inTunnel = (h: RaceHorse | null) => h !== null && !h.retired && tunnel.contains(h.s, near);
  /** 中継カメラ（turfVision と同じ置き方：先頭の馬の内側・高さ 12）から先頭の馬への視線 */
  const videoLine = (h: RaceHorse): [THREE.Vector3, THREE.Vector3] => {
    const fc = track.frameAt(h.s - 6, half + 23);
    const fh = track.frameAt(h.s, h.lateral);
    const yh = topAt(fh.position.x, fh.position.z);
    return [
      new THREE.Vector3(fc.position.x, Math.max(topAt(fc.position.x, fc.position.z), yh) + 12, fc.position.z),
      new THREE.Vector3(fh.position.x, yh + 1.6, fh.position.z),
    ];
  };
  return {
    group,
    screenCenter: screen.center.clone(),
    hideInVideo,
    update(dt, renderer, scene, viewer, race, live) {
      pond.water.normalMap!.offset.x += dt * 0.012;
      pond.water.normalMap!.offset.y += dt * 0.007;
      // トンネル：見ている馬がトンネルの近くにいて、カメラがトンネルの外にいる時は半透明（モナコと同じ）
      const focus = live ? race.focus : null;
      const target = inTunnel(focus) && !tunnel.cameraInside(viewer.position) ? 0.18 : 1;
      tunnelOpacity += (target - tunnelOpacity) * Math.min(1, dt * 6);
      if (Math.abs(target - tunnelOpacity) < 0.01) tunnelOpacity = target;
      tunnel.setOpacity(tunnelOpacity);
      // 山：トンネルと一緒に透かす。ほかの時も、カメラと馬群の間に入った区画は透かす。カメラがトンネルの中なら不透明（トンネルらしく）
      const camInTunnel = tunnel.cameraInside(viewer.position);
      const lines = sightLines(viewer.position, race, track, topAt, live);
      for (const u of mountain.chunks) {
        const fade = !camInTunnel && (tunnelOpacity < 0.99 || (lines.length > 0 && u.blocks(lines)));
        // 山はブロックの柱が何重にも重なるので、ほかより薄く（重なっても緑に塗りつぶされないように）
        u.step(fade ? 0.04 : 1, dt);
      }
      // 国際会館・ピット棟・校舎・住宅・丘・森：カメラと馬群の間に入った物だけ透かす
      for (const u of faders) u.step(lines.length && u.blocks(lines) ? 0.15 : 1, dt);
      // 大型スクリーンの中継映像：先頭の馬への視線をふさぐ物（トンネル・校舎・丘など）を、映像を描く間だけ透かす
      screen.update(dt, renderer, scene, viewer, race, live, hideInVideo, {
        before: (leader) => {
          savedTunnel = tunnel.opacity;
          savedFaders.length = 0;
          if (inTunnel(leader)) {
            tunnel.setOpacity(0.18);
            for (const u of mountain.chunks) {
              savedFaders.push([u, u.opacity]);
              u.set(0.04);
            }
          }
          if (leader) {
            const line = [videoLine(leader)];
            for (const u of faders) {
              if (u.opacity > 0.5 && u.blocks(line)) {
                savedFaders.push([u, u.opacity]);
                u.set(0.15);
              }
            }
          }
        },
        after: () => {
          tunnel.setOpacity(savedTunnel);
          for (const [u, o] of savedFaders) u.set(o);
        },
      });
    },
  };
}

// ---------------------------------------------------------------- 宝が池公園の大きな山

/** 山の高さ（ブロック）と、ふもとの平らな幅・山すその長さ（ブロック。山を置けない所からの距離） */
const BIG_MOUNTAIN = { peak: 55, foot: 16, rise: 48, cell: 6, step: 4, chunk: 36 };

/**
 * 内馬場の森の大部分を覆う大きな山。置けない所（コース・ピット・国際会館・池・駅前・学校など）からの距離で高さを決め、
 * ふもとは平らなまま、離れるほど盛り上がる（大きくゆるい起伏を重ねて、いくつかの峰と谷に）。
 * ブロックの柱を並べた地形の上に木を植え、小さな区画ごとにカメラの視線をふさぐ時だけ透かす
 */
function buildInfieldMountain(
  topAt: (x: number, z: number) => number,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  classify: (x: number, z: number) => 0 | 1 | 2,
  footAt: (x: number, z: number) => number,
): { group: THREE.Group; faders: FadeUnit[]; heightAt: (x: number, z: number) => number } {
  const M = BIG_MOUNTAIN;
  const nx = Math.ceil((bounds.maxX - bounds.minX) / M.cell) + 1;
  const nz = Math.ceil((bounds.maxZ - bounds.minZ) / M.cell) + 1;
  // 置けない所からの距離（ブロック）：8 方向の距離変換（2 回なめる）
  // 0 = 置けない所（山すその起点）、1 = 山にする所、2 = 地面を描かない所（山すその起点にはしないが、山も置かない）
  const dist = new Float32Array(nx * nz);
  const kind = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = classify(bounds.minX + i * M.cell, bounds.minZ + j * M.cell);
      kind[j * nx + i] = k;
      dist[j * nx + i] = k === 0 ? 0 : 1e9;
    }
  }
  const D1 = M.cell;
  const D2 = M.cell * Math.SQRT2;
  const relax = (i: number, j: number, di: number, dj: number, w: number) => {
    const a = i + di;
    const b = j + dj;
    if (a < 0 || b < 0 || a >= nx || b >= nz) return;
    const k = j * nx + i;
    const v = dist[b * nx + a] + w;
    if (v < dist[k]) dist[k] = v;
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      relax(i, j, -1, 0, D1);
      relax(i, j, 0, -1, D1);
      relax(i, j, -1, -1, D2);
      relax(i, j, 1, -1, D2);
    }
  }
  for (let j = nz - 1; j >= 0; j--) {
    for (let i = nx - 1; i >= 0; i--) {
      relax(i, j, 1, 0, D1);
      relax(i, j, 0, 1, D1);
      relax(i, j, 1, 1, D2);
      relax(i, j, -1, 1, D2);
    }
  }
  const distAt = (x: number, z: number) => {
    const fx = (x - bounds.minX) / M.cell;
    const fz = (z - bounds.minZ) / M.cell;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    if (i < 0 || j < 0 || i + 1 >= nx || j + 1 >= nz) return 0;
    const u = fx - i;
    const v = fz - j;
    const d = (a: number, b: number) => Math.min(dist[b * nx + a], 1e4);
    // まわりの 4 点のどれかが置けない所・地面のない所なら山にしない
    if (Math.min(d(i, j), d(i + 1, j), d(i, j + 1), d(i + 1, j + 1)) <= 0) return 0;
    if (kind[j * nx + i] === 2 || kind[j * nx + i + 1] === 2 || kind[(j + 1) * nx + i] === 2 || kind[(j + 1) * nx + i + 1] === 2) return 0;
    return (d(i, j) * (1 - u) + d(i + 1, j) * u) * (1 - v) + (d(i, j + 1) * (1 - u) + d(i + 1, j + 1) * u) * v;
  };
  const heightAt = (x: number, z: number) => {
    const d = distAt(x, z) - footAt(x, z);
    if (d <= 0) return 0;
    const t = Math.min(1, d / M.rise);
    const smooth = t * t * (3 - 2 * t);
    const n = 0.78 + 0.22 * Math.sin(x * 0.019 + 1.3) * Math.cos(z * 0.016 - 0.4) + 0.08 * Math.sin((x + z) * 0.047);
    return M.peak * smooth * n;
  };

  // 山の土台：地面の高さを広くならした面（山道の路面の高さ〜まわりの低い地面をなめらかにつなぐ。山の中に崖を作らない）
  const g0 = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) g0[j * nx + i] = topAt(bounds.minX + i * M.cell, bounds.minZ + j * M.cell);
  const R = 5;
  const blur = (src: Float32Array, horizontal: boolean) => {
    const dst = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        let sum = 0;
        let n = 0;
        for (let k = -R; k <= R; k++) {
          const a = horizontal ? i + k : i;
          const b = horizontal ? j : j + k;
          if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
          sum += src[b * nx + a];
          n++;
        }
        dst[j * nx + i] = sum / n;
      }
    }
    return dst;
  };
  const base0 = blur(blur(blur(blur(g0, true), false), true), false);
  const baseAt = (x: number, z: number) => {
    const fx = Math.max(0, Math.min(nx - 1.001, (x - bounds.minX) / M.cell));
    const fz = Math.max(0, Math.min(nz - 1.001, (z - bounds.minZ) / M.cell));
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const u = fx - i;
    const v = fz - j;
    const b = (a: number, c: number) => base0[c * nx + a];
    return (b(i, j) * (1 - u) + b(i + 1, j) * u) * (1 - v) + (b(i, j + 1) * (1 - u) + b(i + 1, j + 1) * u) * v;
  };
  const rand = seededRandom(1966);
  const chunks = new Map<string, { boxes: Boxes; x0: number; x1: number; z0: number; z1: number; y0: number; y1: number }>();
  // 秋の山：山肌は枯れ草色まじり、木は紅葉・黄葉と常緑が混ざる
  const greens = AUTUMN.slope;
  const conifer = AUTUMN.evergreen;
  for (let z = bounds.minZ; z < bounds.maxZ; z += M.step) {
    for (let x = bounds.minX; x < bounds.maxX; x += M.step) {
      const h = heightAt(x, z);
      if (h < 0.6) continue;
      const ground = topAt(x, z);
      const top = Math.round((Math.max(ground, baseAt(x, z)) + h) * 2) / 2;
      const base = ground - 0.5;
      const key = `${Math.floor(x / M.chunk)},${Math.floor(z / M.chunk)}`;
      let c = chunks.get(key);
      if (!c) chunks.set(key, (c = { boxes: new Boxes(), x0: x, x1: x, z0: z, z1: z, y0: base, y1: top }));
      c.x0 = Math.min(c.x0, x);
      c.x1 = Math.max(c.x1, x);
      c.z0 = Math.min(c.z0, z);
      c.z1 = Math.max(c.z1, z);
      c.y0 = Math.min(c.y0, base);
      const rel = h / M.peak;
      // 山肌：高いほど濃い緑。頂上のあたりはところどころ岩
      const rock = rel > 0.82 && rand() < 0.35;
      const shade = rock ? 0x7d7b70 : greens[Math.min(greens.length - 1, Math.floor(rel * greens.length + rand() * 0.8))];
      c.boxes.add(x, (base + top) / 2, z, M.step + 0.1, top - base, M.step + 0.1, 0, shade);
      let ty = top;
      // 山を覆う木（針葉樹が多く、ところどころ広葉樹）
      if (!rock && rand() < 0.4) {
        const k = 0.8 + rand() * 0.6;
        const tx = x + (rand() - 0.5) * 1.2;
        const tz = z + (rand() - 0.5) * 1.2;
        c.boxes.add(tx, top + 1.1 * k, tz, 0.6 * k, 2.2 * k, 0.6 * k, 0, 0x5a3f28);
        if (rand() < 0.55) {
          c.boxes.add(tx, top + 3.8 * k, tz, 3.4 * k, 3.2 * k, 3.4 * k, rand(), autumnLeaf(rand));
          ty = top + 5.6 * k;
        } else {
          const col = conifer[Math.floor(rand() * conifer.length)];
          const rot = rand() * Math.PI;
          let y = top + 1.8 * k;
          for (const [w, hh] of [[3.4, 2], [2.6, 1.8], [1.8, 1.6], [1, 1.4]]) {
            c.boxes.add(tx, y + (hh * k) / 2, tz, w * k, hh * k, w * k, rot, col);
            y += hh * k * 0.8;
          }
          ty = y;
        }
      }
      c.y1 = Math.max(c.y1, ty);
    }
  }
  const group = new THREE.Group();
  group.name = 'iwakura-big-mountain';
  const faders: FadeUnit[] = [];
  for (const c of chunks.values()) {
    const mesh = c.boxes.build(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    if (!mesh) continue;
    group.add(mesh);
    const pad = M.step / 2 + 1;
    faders.push(
      new FadeUnit([mesh], [
        { x: (c.x0 + c.x1) / 2, z: (c.z0 + c.z1) / 2, rot: 0, hw: (c.x1 - c.x0) / 2 + pad, hd: (c.z1 - c.z0) / 2 + pad, y0: c.y0, y1: c.y1 + 0.5 },
      ]),
    );
  }
  return { group, faders, heightAt };
}
