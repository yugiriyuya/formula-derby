import * as THREE from 'three';
import type { CourseTrack } from '../course/CourseTrack';
import type { Race } from '../race/Race';
import type { RaceHorse } from '../race/RaceHorse';
import { bracketColor } from '../data/brackets';
import { constructorOf } from '../data/roster';
import { goingInfo } from '../data/aptitude';

/**
 * 大型スクリーン（ターフビジョン）。京都・インテルラゴスなど、作り込んだコースで使う。
 *  - 左：いま先頭を走っている馬を追う中継映像（別カメラで数フレームおきに描く）
 *  - 右：LAP・タイム・上位 12 頭（2 列）・中継で追っている馬・天候と馬場
 * 画面はコースの外側（スタンド側）を向く。置く位置（s・中心線からの内側への距離）と大きさはコースごとに指定する。
 */

type TopAt = (x: number, z: number) => number;

export interface TurfVisionSpec {
  /** 置く場所：コースの s と、中心線から内側への距離（ブロック） */
  s: number;
  lateral: number;
  /** 画面の幅・高さ（ブロック）と、地面から画面の下端までの高さ */
  width: number;
  height: number;
  bottom: number;
  /** 上の看板・右の表示の見出し・レース前の歓迎表示 */
  sign: string;
  heading: string;
  welcome: [string, string];
  /**
   * コースの外側に置いて、内側（内馬場越しのスタンド）の方を向けるか。省略時はコースの内側に置いて外側（スタンド）を向ける。
   * lateral は内側が +（外側に置く時は負の値）
   */
  faceInward?: boolean;
  /** 建物の壁面に貼り付ける（支柱・控えの梁を付けない。画面の裏＝ローカル +z 側を壁にくっつける） */
  wallMounted?: boolean;
  /**
   * 中継カメラの位置：先頭の馬の内側 lateral ブロック・地面から height ブロック。
   * 省略時は内側（芝の端 + 23）・高さ 12（建物が多いコースでは高くしてヘリ中継のように）
   */
  videoCam?: { lateral: number; height: number };
}

/** 中継映像を描く直前・直後に呼ぶ処理（モナコのトンネルを映像の間だけ透かす、など） */
export interface VideoHooks {
  before?: (leader: RaceHorse | null) => void;
  after?: () => void;
}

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

/**
 * コースの s 地点・lateral に、ローカル +z = コースの内側、-z = 外側（スタンド側）になるグループを作る。
 * 左回りのコースでは内側が進行方向の左なので、半回転させて向きをそろえる（鏡写しにはしないので文字も読める）
 */
export function facingGroup(track: CourseTrack, s: number, lateral: number, y: number): THREE.Group {
  const f = track.frameAt(s, lateral);
  const g = new THREE.Group();
  g.position.set(f.position.x, y, f.position.z);
  g.rotation.y = Math.atan2(-f.dir.z, f.dir.x) + (track.side === 1 ? 0 : Math.PI);
  return g;
}

const fmtTime = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`;
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/**
 * 中継映像で追う馬：いま先頭を走っている馬（ゴールした馬・落馬した馬は除く）。
 * 全頭ゴールしたら勝ち馬、発走前は 1 番手（ゲートの並び）
 */
export function screenLeader(race: Race): RaceHorse | null {
  if (race.phase === 'finished') return race.horses.find((h) => h.finishPosition === 1) ?? race.standings[0] ?? null;
  return race.standings.find((h) => !h.finished && !h.retired) ?? race.horses.find((h) => h.finishPosition === 1) ?? race.standings[0] ?? null;
}

export class TurfVisionScreen {
  readonly group: THREE.Group;
  /** 画面の中心（ワールド）。観戦モードの「ビジョン」視点で見る所 */
  readonly center: THREE.Vector3;
  private readonly screens: THREE.Object3D[];
  private readonly rt: THREE.WebGLRenderTarget;
  private readonly cam = new THREE.PerspectiveCamera(30, 16 / 9, 0.5, 1600);
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tex: THREE.CanvasTexture;
  private infoTimer = 0;
  private frame = 0;
  private wasLive: boolean | null = null;
  private readonly camPos = new THREE.Vector3();
  private readonly camLook = new THREE.Vector3();
  private camInit = false;
  private idleT = 0;
  private lastLeader: RaceHorse | null = null;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly sphere: THREE.Sphere;

  constructor(
    private readonly track: CourseTrack,
    private readonly topAt: TopAt,
    private readonly spec: TurfVisionSpec,
  ) {
    const { width: W, height: H, bottom: B } = spec;
    const videoW = (H * 16) / 9;
    const f = track.frameAt(spec.s, spec.lateral);
    const g = facingGroup(track, spec.s, spec.lateral, topAt(f.position.x, f.position.z));
    // 画面はいつもローカル -z を向く。外側に置いて内側を向ける時は半回転
    if (spec.faceInward) g.rotation.y += Math.PI;
    g.name = 'turf-vision';
    const steel = lambert(0x6c727c);
    const frame = lambert(0x23272e);
    // 支柱と控えの梁（裏＝ローカル +z 側）。壁に貼り付ける時は付けない
    if (!spec.wallMounted) {
      for (const x of [-W / 2 + 4, -W / 6, W / 6, W / 2 - 4]) {
        put(g, box(1.4, B, 1.4, steel), x, 0, 0.6);
        put(g, box(0.5, B * 0.9, 0.5, steel), x, 0, 3.2).rotation.x = -0.35;
      }
      put(g, box(W + 3, 1.2, 2.4, steel), 0, B - 1.2, 0.6);
    }
    // 外枠（裏面は骨組み風に）
    put(g, box(W + 2, H + 3.2, 1.6, frame), 0, B - 0.4, 0.4);
    for (let x = -W / 2; x <= W / 2; x += 5) put(g, box(0.3, H + 2.4, 0.3, steel, false), x, B, 1.35);
    for (let y = 1; y < H + 2; y += 3.4) put(g, box(W + 1, 0.3, 0.3, steel, false), 0, B + y, 1.35);
    // 上の看板
    const sign = document.createElement('canvas');
    sign.width = 768;
    sign.height = 48;
    const sctx = sign.getContext('2d')!;
    sctx.fillStyle = '#0d3b2a';
    sctx.fillRect(0, 0, 768, 48);
    sctx.fillStyle = '#ffd23a';
    sctx.font = 'bold 30px system-ui, sans-serif';
    sctx.textAlign = 'center';
    sctx.textBaseline = 'middle';
    sctx.fillText(spec.sign, 384, 26);
    const signTex = new THREE.CanvasTexture(sign);
    signTex.colorSpace = THREE.SRGBColorSpace;
    const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(W - 12, 2.2), new THREE.MeshBasicMaterial({ map: signTex }));
    signMesh.rotation.y = Math.PI; // 外側（ローカル -z）の方を向ける
    signMesh.position.set(0, B + H + 1.6, -0.45);
    g.add(signMesh);

    // 中継映像（左）と順位・ラップ表示（右）。映像はリニアのまま描き、スクリーンの描画で画面の色空間に変換する（半精度で暗部の縞を防ぐ）
    this.rt = new THREE.WebGLRenderTarget(448, 252, { type: THREE.HalfFloatType });
    const video = new THREE.Mesh(new THREE.PlaneGeometry(videoW, H), new THREE.MeshBasicMaterial({ map: this.rt.texture }));
    video.rotation.y = Math.PI;
    // 正面から見て左 = ローカル +x（PI 回転しているので）
    video.position.set(W / 2 - videoW / 2 - 0.3, B + H / 2, -0.42);
    g.add(video);
    const infoW = W - videoW - 1;
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = Math.round((1024 * H) / infoW);
    this.ctx = canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    const info = new THREE.Mesh(new THREE.PlaneGeometry(infoW, H), new THREE.MeshBasicMaterial({ map: this.tex }));
    info.rotation.y = Math.PI;
    info.position.set(-(W / 2 - infoW / 2 - 0.3), B + H / 2, -0.42);
    g.add(info);

    this.group = g;
    this.screens = [video, info];
    this.center = new THREE.Vector3(f.position.x, g.position.y + B + H / 2, f.position.z);
    this.sphere = new THREE.Sphere(this.center, W * 0.6);
    this.drawInfo(null, false, null);
    this.tex.needsUpdate = true;
  }

  /**
   * 毎フレーム：順位表示（0.25 秒ごと）と、中継カメラ（先頭の馬を追う）。中継映像は 3 フレームに 1 回、
   * スクリーンが画面に入っていて近い時だけ描く
   * @param live レース中（ベッティング・タイトル中は false：歓迎表示と場内の映像）
   * @param hide 中継映像に映したくない物（画面上のラベルなど）
   */
  update(
    dt: number,
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    viewer: THREE.Camera,
    race: Race,
    live: boolean,
    hide: readonly THREE.Object3D[],
    hooks: VideoHooks = {},
  ) {
    const track = this.track;
    const topAt = this.topAt;
    const half = track.def.trackWidth / 2;
    const leader = live ? screenLeader(race) : null;
    this.infoTimer -= dt;
    if (this.infoTimer <= 0 || this.wasLive !== live || leader !== this.lastLeader) {
      this.infoTimer = 0.25;
      this.wasLive = live;
      this.drawInfo(race, live, leader);
      this.tex.needsUpdate = true;
    }
    // 中継カメラ：先頭の馬を内馬場側の高い所から望遠で追う（外ラチの外は植栽・建物で視界がふさがりやすい）。
    // 先頭が変わったら新しい先頭へ素早く振る。レース前・タイトルではゴール前を見渡す
    let desiredPos: THREE.Vector3;
    let desiredLook: THREE.Vector3;
    if (leader) {
      const fh = track.frameAt(leader.s, leader.lateral);
      const vc = this.spec.videoCam ?? { lateral: half + 23, height: 12 };
      const fc = track.frameAt(leader.s - 6, vc.lateral);
      desiredLook = new THREE.Vector3(fh.position.x + fh.dir.x * 3, topAt(fh.position.x, fh.position.z) + 1.6, fh.position.z + fh.dir.z * 3);
      desiredPos = new THREE.Vector3(fc.position.x, Math.max(topAt(fc.position.x, fc.position.z), topAt(fh.position.x, fh.position.z)) + vc.height, fc.position.z);
    } else {
      this.idleT += dt;
      const s = track.def.finishS - 20 + Math.sin(this.idleT * 0.08) * 30;
      const fl = track.frameAt(s, 0);
      const fc = track.frameAt(s - 25, half + 30);
      const ground = topAt(fl.position.x, fl.position.z);
      desiredLook = new THREE.Vector3(fl.position.x, ground + 1, fl.position.z);
      desiredPos = new THREE.Vector3(fc.position.x, ground + 14, fc.position.z);
    }
    const switched = leader !== this.lastLeader;
    this.lastLeader = leader;
    const k = this.camInit ? 1 - Math.exp(-dt * (switched ? 10 : 4)) : 1;
    this.camPos.lerp(desiredPos, k);
    this.camLook.lerp(desiredLook, Math.min(1, k * 1.5));
    this.camInit = true;
    this.cam.position.copy(this.camPos);
    this.cam.lookAt(this.camLook);

    this.frame++;
    if (this.frame % 3 !== 0) return;
    this.projScreen.multiplyMatrices(viewer.projectionMatrix, viewer.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    if (viewer.position.distanceTo(this.center) > 900 || !this.frustum.intersectsSphere(this.sphere)) return;
    const prevTarget = renderer.getRenderTarget();
    const autoShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // 影は本番の描画のものを使い回す
    for (const o of this.screens) o.visible = false; // 自分自身を映すと描画のループになる
    const hidden = hide.filter((o) => o.visible);
    for (const o of hidden) o.visible = false;
    hooks.before?.(leader);
    renderer.setRenderTarget(this.rt);
    renderer.render(scene, this.cam);
    renderer.setRenderTarget(prevTarget);
    hooks.after?.();
    for (const o of hidden) o.visible = true;
    for (const o of this.screens) o.visible = true;
    renderer.shadowMap.autoUpdate = autoShadow;
  }

  /** 右側の表示（順位・ラップ・馬場）を描き直す。上位 12 頭を 2 列に */
  private drawInfo(race: Race | null, live: boolean, leader: RaceHorse | null) {
    const ctx = this.ctx;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    ctx.fillStyle = '#05090f';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#0d3b2a';
    ctx.fillRect(0, 0, W, 56);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffd23a';
    ctx.font = 'bold 28px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(this.spec.heading, 16, 29);
    if (!race || !live) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 64px system-ui, sans-serif';
      ctx.fillText(this.spec.welcome[0], W / 2, H * 0.4);
      ctx.font = '30px system-ui, sans-serif';
      ctx.fillStyle = '#9fd8b8';
      ctx.fillText(this.spec.welcome[1], W / 2, H * 0.58);
      const d = new Date();
      ctx.fillStyle = '#ffd23a';
      ctx.font = 'bold 36px system-ui, sans-serif';
      ctx.fillText(`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`, W / 2, H * 0.74);
      return;
    }
    const n = race.horses.length;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 28px system-ui, sans-serif';
    const top = race.standings[0];
    const status =
      race.phase === 'finished' ? '確定' : race.phase === 'countdown' ? '発走前' : `LAP ${Math.min(race.laps, top.lapsCompleted + 1)}/${race.laps}   ${fmtTime(race.time)}`;
    ctx.fillText(status, W - 16, 29);

    const mpb = race.track.def.metersPerBlock;
    const rows = race.standings.slice(0, 12);
    const perCol = 6;
    const colW = (W - 24) / 2;
    const rowH = (H - 56 - 58) / perCol;
    rows.forEach((h, i) => {
      const x0 = 8 + Math.floor(i / perCol) * (colW + 8);
      const y = 56 + 6 + (i % perCol) * rowH + rowH / 2;
      ctx.fillStyle = h === leader ? '#3a2f08' : i % 2 ? '#0b121c' : '#0f1824';
      ctx.fillRect(x0, y - rowH / 2 + 2, colW, rowH - 4);
      ctx.textAlign = 'center';
      ctx.fillStyle = i === 0 ? '#ffd23a' : '#fff';
      ctx.font = 'bold 28px system-ui, sans-serif';
      const pos = h.finishPosition ?? i + 1;
      ctx.fillText(h.retired ? '中' : String(pos), x0 + 24, y + 1);
      const bc = bracketColor(h.postNumber, n);
      ctx.fillStyle = bc.bg;
      ctx.fillRect(x0 + 46, y - 16, 34, 32);
      ctx.fillStyle = bc.fg;
      ctx.font = 'bold 22px system-ui, sans-serif';
      ctx.fillText(String(h.postNumber), x0 + 63, y + 1);
      ctx.fillStyle = hex(constructorOf(h.entry).color);
      ctx.fillRect(x0 + 86, y - 16, 7, 32);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(h.entry.horse.name.slice(0, 9), x0 + 102, y + 1);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#9fb3c8';
      ctx.font = '22px system-ui, sans-serif';
      let gap = '';
      if (h.finishTime !== null && top.finishTime !== null) gap = i === 0 ? fmtTime(h.finishTime) : `+${(h.finishTime - top.finishTime).toFixed(2)}`;
      else if (i > 0 && !h.retired) gap = `+${(((top.progress - h.progress) * mpb) / Math.max(8, top.speed)).toFixed(1)}`;
      ctx.fillText(gap, x0 + colW - 10, y + 1);
    });
    // 下の帯：中継で追っている先頭の馬と、天候・馬場
    ctx.fillStyle = '#0d3b2a';
    ctx.fillRect(0, H - 52, W, 52);
    ctx.textAlign = 'left';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.fillStyle = '#ffd23a';
    const lead = leader ? `${race.phase === 'finished' ? '優勝' : '先頭'}  ${leader.postNumber}番 ${leader.entry.horse.name}` : '';
    ctx.fillText(`◀ 中継映像：${lead}`, 16, H - 25);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e8f5ee';
    const surface = race.track.def.surface === 'dirt' ? 'ダート' : '芝';
    ctx.fillText(`${race.weather === 'rain' ? '雨' : '晴'}・${surface} ${goingInfo(race.going).label}　${n}頭立て　${race.laps}周`, W - 16, H - 25);
  }
}
