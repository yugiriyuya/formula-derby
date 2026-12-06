import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { COURSES, courseById, isCourseLocked, PLAYABLE_COURSES } from './course/courses';
import { loadSettings, saveSettings, type LapsOption, type PracticeRivals } from './data/settings';
import {
  formatDelta,
  loadCourseBest,
  loadCourseBests,
  loadPracticeBest,
  practiceEntries,
  PRACTICE_RIVALS,
  PRACTICE_SPLITS,
  sameEntries,
  saveCourseBest,
  savePracticeBest,
  type PracticeConfig,
  type PracticeRecord,
} from './data/practice';
import { runQualifying, type QualifyingResult } from './race/Qualifying';
import { QualifyingScreen } from './ui/QualifyingScreen';
import { SeriesScreen } from './ui/SeriesScreen';
import { BettingScreen } from './ui/BettingScreen';
import { OddsTrials, TRIAL_CONFIG } from './betting/trials';
import { blendTrials } from './betting/odds';
import { Bankroll, settleBets, yen, type Bet, type BetReport } from './betting/bank';
import { EditScreen } from './ui/EditScreen';
import { HowToPlay } from './ui/HowToPlay';
import { aiFactor, applyEdits, loadEdits } from './data/edits';
import { isFinished, loadSeries, newSeries, randomWind, recordRound, saveSeries, type SeriesState } from './race/Series';
import { WeatherView } from './scene/WeatherView';
import type { Weather } from './race/Race';
import { windName } from './ui/RaceHud';
import { CourseTrack } from './course/CourseTrack';
import { buildCourseWorld, type WorldBounds } from './scene/courseWorld';
import { buildFences } from './scene/fences';
import { buildDistanceMarkers } from './scene/markers';
import { buildStructures } from './scene/structures';
import { buildLabels } from './scene/labels';
import { createClouds, createLights, SKY_COLOR } from './scene/sky';
import { CameraRig, FOLLOW_STYLE_LABEL, type CameraMode, type FollowStyle, type ViewId } from './camera/CameraRig';
import { RUNNING_STYLES } from './data/runningStyles';
import { formInfo, goingInfo, GOINGS, isGoing, randomGoing, rankOfScore, weatherOfGoing } from './data/aptitude';
import { constructorOf, ENTRIES, fieldEntries, PLAYER_ENTRY_ID, teamsOf, type FieldSize } from './data/roster';
import { buildScenery } from './scene/scenery';
import { VENUES } from './scene/venues';
import type { Venue } from './scene/venue';
import { Race } from './race/Race';
import { TurfWear } from './race/TurfWear';
import { RACE_CONFIG } from './race/raceConfig';
import { NO_CONTROLS, type RaceHorse } from './race/RaceHorse';
import { KeyboardInput } from './race/KeyboardInput';
import { TouchControls } from './ui/TouchControls';
import { loadControlMode, touchControlsEnabled } from './data/controls';
import { playerControls, shiftPace } from './race/pace';
import { HorseModel, lookOfEntry } from './models/HorseModel';
import { RaceHud } from './ui/RaceHud';
import { StandingsPanel } from './ui/StandingsPanel';
import { Minimap } from './ui/Minimap';
import { StartGate } from './scene/StartGate';
import { TurfParticles } from './scene/TurfParticles';
import { PitCrewView } from './scene/PitCrew';
import { Commentary, marginText } from './ui/Commentary';
import { ResultScreen } from './ui/ResultScreen';
import { Sfx } from './audio/Sfx';
import type { ReplayHorseFrame } from './race/ReplayRecorder';

/**
 * 確認用 URL パラメーター
 *   ?mode=race|spectate タイトルを飛ばしてシンプルレース / 観戦モードで開始
 *   ?course=interlagos コースを指定（kyoto-outer / interlagos。指定がなければタイトルで選んだコース）
 *   ?qual=1            予選ありで開始（?mode= と一緒に使う。予選結果の画面で止まる）
 *   ?weather=rain      天候を指定（sunny / rain。?mode= と一緒に使う）
 *   ?field=16          出走頭数（12 / 16）
 *   ?mode=preview      コース下見で開始
 *   &pitstop=0.8       ?ff= と一緒に：注目している馬がピットに止まって 0.8 秒のところで早送りを止める（&pit=1 で自分の馬をピットへ）
 *   &bet=0             レース前のベッティング画面を出さない（?ff= の時も出さない）
 *   &bet=demo          早送りの前に、オッズ表の 1 番人気の 1 着・2 着などに試しに賭ける（払戻の確認用）
 *   ?edit=1&tab=horses 設定（エディット）画面を開く
 *   &series=1          早送りでレースが終わったら、シリーズ戦の 1 戦目として順位画面を開く（final = 全戦終了の画面。保存はしない）
 *   ?laps=1            周回数を変更（既定 5）
 *   ?start=1300&pit=1  スタート位置（ゴール板から何 m 地点か）を変更 / 最初からピット要求 ON
 *   ?auto=1            ペースを常にハイペースにする（確認用）
 *   ?cam=jockey        騎手視点で開始（観戦モードでは broadcast も可）
 *   ?player=5          操作する馬を出走表の番号で選ぶ（既定 1 = ドゥラメンテ）
 *   ?view=hill         コース確認用の視点で開始（overview / hill / pit / finish）
 *   ?preview=pit&s=380 コースのプレビュー走行で開始
 *   ?ff=300            レースを指定秒数だけ早送りしてから表示（?mode= と一緒に使う）
 *   &crash=60          早送り中、レース時間がこの秒数になったら注目している馬を外ラチに衝突させる（落馬・SC の確認用）
 *   &replay=12         早送りでレースが終わっていたら、ゴール前リプレイのこの秒数で一時停止して開く（photo = 写真判定の瞬間）
 */
const params = new URLSearchParams(location.search);
const numParam = (key: string) => (params.has(key) ? Number(params.get(key)) : undefined);

const container = document.getElementById('app')!;

// --- レース設定（タイトルで選ぶ。ブラウザに保存） ---
const settings = loadSettings();
// 設定（エディット）：名前・能力値などを出走表に反映（起動時だけ。変更したら読み込み直す）
const edits = loadEdits();
applyEdits(edits);
// 確認用に ?mode= でタイトルを飛ばした時は、保存した設定ではなく URL の指定（既定 5 周・予選なし）で走る
if (params.has('mode')) {
  settings.laps = 5;
  settings.qualifying = params.get('qual') === '1';
  settings.weather = params.get('weather') === 'rain' ? 'rain' : 'sunny';
  // 確認用：&going=furyo などで馬場状態を指定（指定がなければ天候どおり：晴れは良、雨は重）
  const g = params.get('going');
  settings.going = isGoing(g) ? g : settings.weather === 'rain' ? 'omo' : 'ryo';
}
/** 走るコース。コースを変えるとワールド全体を作り直すので、ページを読み込み直して切り替える */
const COURSE = courseById(params.get('course') ?? settings.course);
/** 出走表（頭数 12 / 16。?field=16 でも指定できる）。頭数を変える時も読み込み直す */
/**
 * 読み込み直した後に自動で始めるモード（レースセットアップでコース・頭数を変えた時など）。
 * practice（練習走行）なら sessionStorage の fd-practice（使う馬・ライバルの有無）でその出走表にする
 */
let bootAuto: string | null = null;
let bootPractice: PracticeConfig | null = null;
try {
  bootAuto = sessionStorage.getItem('fd-autostart');
  sessionStorage.removeItem('fd-autostart');
  const pr = sessionStorage.getItem('fd-practice');
  sessionStorage.removeItem('fd-practice');
  if (bootAuto === 'practice' && pr) bootPractice = JSON.parse(pr) as PracticeConfig;
} catch {
  bootAuto = null;
}
const FIELD = bootPractice ? practiceEntries(bootPractice) : fieldEntries(numParam('field') ?? settings.fieldSize);
/** 練習走行用の頭数（単独・少頭数など）で読み込んだ（ホームへ戻る時は通常の頭数で読み込み直す） */
const practiceFieldLoaded = bootPractice !== null && !sameEntries(FIELD, fieldEntries(settings.fieldSize));

// --- Renderer ---
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

// --- Scene / Sky ---
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY_COLOR);
scene.fog = new THREE.Fog(SKY_COLOR, 700, 1800);

// --- Camera & Controls ---
const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 3000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49; // 地面の下に潜らない
controls.minDistance = 4;
controls.maxDistance = 1200;
controls.autoRotateSpeed = 0.4;

// --- Lights（影は注視点のまわり 90 ブロックだけ描く） ---
const lights = createLights(90);
scene.add(lights.hemi, lights.sun, lights.sun.target);

// --- Course ---
const track = new CourseTrack(COURSE);
// ワールドの大きさはコースの形から決める（コースの外側に約 90m の余白）
const ext = track.extent();
// 作り込んだコース（京都・インテルラゴス）は、施設の範囲だけを地面にして、その外は描かない
const venueDef = VENUES[COURSE.id] ?? null;
const venueLayout = venueDef ? venueDef.layout(track) : null;
const margin = venueLayout ? venueLayout.margin : Math.ceil(COURSE.trackWidth / 2 + 90 / COURSE.metersPerBlock);
const WORLD_BOUNDS: WorldBounds = {
  minX: Math.floor(ext.minX) - margin,
  maxX: Math.ceil(ext.maxX) + margin,
  minZ: Math.floor(ext.minZ) - margin,
  maxZ: Math.ceil(ext.maxZ) + margin,
};
if (venueLayout) {
  for (const p of venueLayout.footprint) {
    WORLD_BOUNDS.minX = Math.min(WORLD_BOUNDS.minX, Math.floor(p.x) - 6);
    WORLD_BOUNDS.maxX = Math.max(WORLD_BOUNDS.maxX, Math.ceil(p.x) + 6);
    WORLD_BOUNDS.minZ = Math.min(WORLD_BOUNDS.minZ, Math.floor(p.z) - 6);
    WORLD_BOUNDS.maxZ = Math.max(WORLD_BOUNDS.maxZ, Math.ceil(p.z) + 6);
  }
}
const world = buildCourseWorld(track, WORLD_BOUNDS, venueLayout ? { outerGround: false, keep: venueLayout.keep, paved: venueLayout.paved } : {});
scene.add(world.group);
scene.add(buildFences(track, world.topAt));
scene.add(buildDistanceMarkers(track, world.topAt));
const structures = buildStructures(track, world.topAt, WORLD_BOUNDS, teamsOf(FIELD));
scene.add(structures.group);
// コースごとの景観。今はコア施設（ナイターの照明塔）だけを置き、池・山並み・建物・港・城壁・
// 外周スタンド・目印の建物は撤去してクリーンなベース状態にしている（今後コースごとに作り込む）
const CORE_SCENERY_KINDS: readonly string[] = ['lights'];
const coreScenery = (COURSE.scenery ?? []).filter((item) => CORE_SCENERY_KINDS.includes(item.kind));
if (coreScenery.length > 0) scene.add(buildScenery(track, world.topAt, WORLD_BOUNDS, coreScenery));
const labels = buildLabels(track);
scene.add(labels);
// コースごとの作り込み（京都：池と弁天島・ターフビジョン・ウィナーズサークル・スタンド背面・植栽／
// インテルラゴス：ターフビジョン・コース内外のスタンド・オレンジ系の街並み／川崎：舗装・ターフビジョン・高層ビル群／
// モナコ：港と海・トンネル・建物の壁面のスクリーン・地中海風の街並み／スパ：森と丘・コースの奥のスタンド・ターフビジョン／
// 東京：ターフビジョン・調教コースと厩舎・3 コーナーの大ケヤキ・並木と府中の街並み）
const venue: Venue | null = venueDef && venueLayout ? venueDef.build(track, world.topAt, venueLayout, WORLD_BOUNDS) : null;
if (venue) {
  scene.add(venue.group);
  venue.hideInVideo.push(labels);
}

const clouds = createClouds(30, 1800, 520);
scene.add(clouds.group);
// 天候の見た目（雨：灰色の空・霧・濡れた芝・雨粒）
const weatherView = new WeatherView(scene, lights, world.turf.mesh.material as THREE.Material, clouds.group, COURSE.night === true);

// --- Race（出走表の全頭。誰を操作するかはモード選択で決める） ---
// シンプルレースで操作する馬：?player=番号（出走表の番号 1〜）。指定がなければ 1 番 ドゥラメンテ
let playerEntry =
  FIELD.find((e) => e.number === (numParam('player') ?? settings.player)) ?? FIELD.find((e) => e.id === PLAYER_ENTRY_ID) ?? ENTRIES[0];
const race = new Race(track, numParam('laps') ?? settings.laps ?? RACE_CONFIG.laps, FIELD, null);
race.aiAbility = aiFactor(edits);
race.shoeWearMultiplier = edits.shoeWear;
race.setLaps(race.laps);
// 馬場の荒れ度（ブロック単位）。レースをやり直すたびにきれいな芝に戻る
const turfWear = new TurfWear(WORLD_BOUNDS);
race.wear = turfWear;
const startGate = new StartGate(track, race.gate, world.topAt);
scene.add(startGate.root);

const horseModels = new Map(race.horses.map((h) => [h, new HorseModel(lookOfEntry(h.entry))] as const));
for (const m of horseModels.values()) scene.add(m.root);
// 芦毛のセーフティホース（出動中だけ表示）
// 荒れた芝を走る時に蹄から舞う土煙・芝片
const turfParticles = new TurfParticles();
turfParticles.dirt = COURSE.surface === 'dirt';
scene.add(turfParticles.mesh);
const safetyModel = HorseModel.safetyHorse();
safetyModel.root.visible = false;
scene.add(safetyModel.root);
// ピットインした馬の周りの 4 人のクルー（蹄鉄交換のアニメーション）
const pitCrew = new PitCrewView(race.horses, track, world.topAt);
scene.add(pitCrew.group);
const hud = new RaceHud();
const standings = new StandingsPanel(document.querySelector('#standings tbody')!, race.horses.length);
// 順位表の表示：全頭 → 上位5頭＋自分の馬（コンパクト）→ 閉じる。画面が小さい端末（スマホ・タブレット）はコンパクトから
type StandingsView = 'full' | 'compact' | 'closed';
const STANDINGS_LABEL: Record<StandingsView, string> = { full: '全頭', compact: '上位5', closed: '開く' };
const leftPanel = document.getElementById('left-panel')!;
const lpToggle = document.getElementById('lp-toggle')!;
const setStandingsView = (v: StandingsView) => {
  leftPanel.classList.toggle('st-compact', v === 'compact');
  leftPanel.classList.toggle('st-closed', v === 'closed');
  // data-view は使わない：コース確認の視点ボタン（[data-view]）と同じ名前だと、順位表のクリックで視点ボタンの処理が動いてしまう
  leftPanel.dataset.standingsView = v;
  lpToggle.textContent = `順位表：${STANDINGS_LABEL[v]}`;
};
setStandingsView(window.matchMedia?.('(max-width: 1024px), (max-height: 600px)').matches ? 'compact' : 'full');
lpToggle.addEventListener('click', () => {
  const order: StandingsView[] = ['full', 'compact', 'closed'];
  const cur = (leftPanel.dataset.standingsView as StandingsView) ?? 'full';
  setStandingsView(order[(order.indexOf(cur) + 1) % order.length]);
  lpToggle.blur();
});
const minimap = new Minimap(document.getElementById('minimap') as HTMLCanvasElement, track);
const input = new KeyboardInput();
// 画面ボタン（タッチ操作）：設定の「操作方法」（自動ならタッチ端末の時だけ）
const touchControls = new TouchControls(input);
const applyControlMode = () => touchControls.setEnabled(touchControlsEnabled(loadControlMode()));
applyControlMode();
// 自動の時は、端末の入力方法が変わったら（タブレットにキーボードをつないだ等）切り替える
window.matchMedia?.('(pointer: coarse)').addEventListener?.('change', applyControlMode);
const commentary = new Commentary();
const resultScreen = new ResultScreen();
const qualifyingScreen = new QualifyingScreen();
const seriesScreen = new SeriesScreen();
// 所持金（ブラウザに自動保存）とベッティング画面
const bank = new Bankroll();
const bettingScreen = new BettingScreen(bank);
const refreshBank = () => document.querySelectorAll('.bank-balance').forEach((e) => (e.textContent = yen(bank.balance)));
bank.onChange = refreshBank;
refreshBank();
/** 今のレースの買い目（スタート時に所持金から引き済み）と、精算の結果 */
let currentBets: Bet[] = [];
let betReport: BetReport | null = null;
const editScreen = new EditScreen();
// 遊び方ガイド（はじめてホームを開いた時に自動で出す。エディット画面のボタンからいつでも開き直せる）
const howTo = new HowToPlay();
const sfx = new Sfx();

// 鳥瞰カメラ用の目印（チームカラーの丸。画面上で一定の大きさ）
const markerTexture = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(16, 16, 14, 0, Math.PI * 2);
  g.fill();
  return new THREE.CanvasTexture(c);
})();
const topMarkers = new Map(
  race.horses.map((h) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: markerTexture, color: constructorOf(h.entry).color, depthTest: false, sizeAttenuation: false }));
    s.renderOrder = 20;
    s.visible = false;
    scene.add(s);
    return [h, s] as const;
  }),
);

// --- Camera rig ---
const rig = new CameraRig(camera, controls, track);
rig.setFollowSource(() => ({
  ...horseModels.get(race.focus)!.cameraAnchor(race.focus, track, world.topAt),
  // ピットボックスで止まっている間はピットカメラ（4 人のクルーの蹄鉄交換を横から）
  pitStopped: race.focus.pitPhase === 'stopped' && !race.focus.retired,
}))

// --- 画面の状態（タイトル / シンプルレース / 観戦モード） ---
/** preview = コース下見（レースは止めたまま、コースを自由に眺める） */
type AppMode = 'title' | 'race' | 'spectate' | 'preview';
let appMode: AppMode = 'title';
/** タイトルで選んだモード（シンプルレースで落馬して観戦に切り替わっても、R で元に戻すため） */
let chosenMode: 'race' | 'spectate' = 'race';
/** 観戦モードのレース進行速度（1〜4 倍） */
let speedMultiplier = 1;

const mpb = COURSE.metersPerBlock;
const maxH = Math.max(...COURSE.elevation.map((k) => k.h));
document.getElementById('course-name')!.textContent = COURSE.name;
const refreshCourseInfo = () => {
  document.getElementById('course-info')!.textContent =
    `全長 約${Math.round(track.length * mpb)}m（1ブロック=${mpb}m）・高低差 約${Math.round(maxH * mpb)}m（誇張表示）・${race.laps}周・` +
    `${race.weather === 'rain' ? '雨' : '晴れ'}（${goingInfo(race.going).label}馬場）・${windName(race.wind.fromDeg)} ${race.wind.speed.toFixed(1)}m/s`;
};
refreshCourseInfo();
// コース確認用の「坂」の視点ボタンはコースごとの名前
document.querySelector<HTMLButtonElement>('[data-view="hill"]')!.textContent = `2 ${COURSE.views.hill.label}`;

const previewButtons = document.querySelectorAll<HTMLButtonElement>('[data-preview]');
const followButton = document.querySelector<HTMLButtonElement>('[data-follow]')!;
const camButtons = document.querySelectorAll<HTMLButtonElement>('[data-cam]');
// ビジョン視点（スタンドから大型スクリーンを見る）はスクリーンのあるコースだけ
rig.visionTarget = venue ? venue.screenCenter.clone() : null;
document.querySelector<HTMLButtonElement>('[data-cam="vision"]')!.hidden = !venue;
const speedButtons = document.querySelectorAll<HTMLButtonElement>('[data-speed]');
const focusLabel = document.getElementById('sp-focus')!;
let labelsOn = true;
let cameraMode: CameraMode = 'orbit';

const refreshLabels = () => {
  // コースラベルは俯瞰視点の時だけ出す（タイトル画面の背景では出さない）
  // コースラベルはコース下見の俯瞰視点の時だけ出す
  labels.visible = labelsOn && appMode === 'preview' && (cameraMode === 'orbit' || cameraMode === 'transition');
};
const toggleLabels = () => {
  labelsOn = !labelsOn;
  refreshLabels();
};

/** 騎手視点では、追っている馬の騎手の頭（カメラにかぶる）だけ隠す */
const refreshJockeyHeads = () => {
  const firstPerson = cameraMode === 'follow' && rig.followStyle === 'jockey';
  for (const [h, model] of horseModels) model.setJockeyHeadVisible(!(firstPerson && h === race.focus));
};

const refreshCameraButtons = () => {
  followButton.classList.toggle('active', cameraMode === 'follow');
  followButton.textContent = `C ${FOLLOW_STYLE_LABEL[rig.followStyle]}`;
  camButtons.forEach((b) => b.classList.toggle('active', cameraMode === 'follow' && b.dataset.cam === rig.followStyle));
};

rig.onModeChange = (mode, viaPit) => {
  cameraMode = mode;
  refreshLabels();
  refreshJockeyHeads();
  refreshCameraButtons();
  previewButtons.forEach((b) => {
    b.classList.toggle('active', mode === 'preview' && (b.dataset.preview === 'pit') === viaPit);
  });
};

const setSpeed = (mul: number) => {
  speedMultiplier = mul;
  speedButtons.forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === mul));
};

/**
 * カメラで追える馬か。落馬（DNF）した馬はラチの外で止まったままなので、選ぶとカメラが止まって見える
 * （順位表の一番下にいるため、先頭から ◀ で選ぶと落馬した馬に移ってしまっていた）
 */
const watchable = (h: RaceHorse) => !h.retired;

/** 落馬した馬の代わりに追う馬：まだ走っている馬のうち、コース上で一番近い馬 */
const nearestWatchable = (from: RaceHorse): RaceHorse | null => {
  let best: RaceHorse | null = null;
  for (const h of race.standings) {
    if (!watchable(h)) continue;
    if (!best || Math.abs(h.progress - from.progress) < Math.abs(best.progress - from.progress)) best = h;
  }
  return best;
};

/** 観戦モード：注目する馬（カメラ・HUD の対象）を切り替える */
const setFocus = (h: RaceHorse) => {
  if (h === race.focus || !watchable(h)) return;
  race.focus = h;
  // 追従カメラ中なら新しい馬へ滑らかに移って追い続ける。追従していなかったら（全景などから）追従に戻す
  if (rig.mode === 'follow') rig.retarget();
  else if (rig.followEnabled) rig.follow();
  refreshJockeyHeads();
  standings.refresh();
};

const debugStartS = numParam('start');
/** モードごとの画面・カメラの設定 */
const applyModeUi = (mode: 'race' | 'spectate') => {
  appMode = mode;
  document.body.dataset.mode = mode;
  rig.followEnabled = true;
  // シンプルレース（自分で騎乗）は後方⇔騎手だけ。観戦モードは中継俯瞰・スタンド・鳥瞰も
  // 大型スクリーンのあるコース（京都）は、スタンドからスクリーンを見る「ビジョン」視点も
  rig.followStyles =
    mode === 'race' ? ['chase', 'jockey'] : ['chase', 'jockey', 'broadcast', 'stand', ...(venue ? (['vision'] as const) : []), 'topdown'];
};

/** コース下見：レースは止めたまま、コースを自由に眺める（視点切替・プレビュー走行・ラベル） */
const startCoursePreview = () => {
  appMode = 'preview';
  document.body.dataset.mode = 'preview';
  rig.followEnabled = false;
  controls.autoRotate = false;
  race.configure(null);
  startGate.reset();
  turfParticles.clear();
  pitCrew.clear();
  rig.goTo('overview');
  refreshLabels();
};

/** シンプルレースで自分の馬が落馬した：観戦カメラに切り替えて先頭の馬を追う */
const watchAfterRetire = () => {
  applyModeUi('spectate');
  const leader = race.standings.find((h) => !h.retired) ?? race.standings[0];
  setFocus(leader);
  rig.follow(rig.followStyle);
  race.notify('観戦カメラに切替 — R でリスタート', 3.5);
};

// --- レース後：リザルトとゴール前リプレイ ---
/** リザルトを出したか（全馬ゴールの 2.5 秒後に 1 度だけ自動で出す）と、レースが終わった時刻 */
let resultShown = false;
/** シリーズ戦の進み具合（ブラウザに保存）・今のレースがシリーズ戦か・このレースの結果を記録したか */
let series: SeriesState | null = loadSeries();
let inSeries = false;
let seriesRecorded = false;
let finishedAt: number | null = null;
const replay = {
  active: false,
  t: 0,
  speed: 1,
  paused: false,
  look: new THREE.Vector3(),
  lookInit: false,
  /** 写真判定：先頭の馬の鼻先がゴールラインに届くリプレイ上の時刻と、その演出を出したか・一時停止の残り秒 */
  photoT: null as number | null,
  photoDone: false,
  freeze: 0,
};
/** 馬体の中心から鼻先まで（ブロック）。ゴールの判定は馬体の中心で行っているので、鼻先が線に届くのは少し前 */
const NOSE_BLOCKS = 1.7;
/** 写真判定の前後でスローになる範囲（秒）と速さ、ゴールの瞬間に止める秒数 */
const PHOTO_SLOW_BEFORE = 0.8;
const PHOTO_SLOW_AFTER = 1.4;
const PHOTO_SLOW_SPEED = 0.25;
const PHOTO_FREEZE = 1.4;
const photoFlash = document.getElementById('photo-flash')!;
const photoCard = document.getElementById('photo-card')!;
const photoCardSub = photoCard.querySelector('.sub') as HTMLElement;
const finishPost = scene.getObjectByName('finish-post');
const replayPlayBtn = document.getElementById('replay-play')!;
const replayTimeEl = document.getElementById('replay-time')!;
const replaySpeedBtns = document.querySelectorAll<HTMLButtonElement>('[data-replay-speed]');

const showResults = () => {
  resultShown = true;
  document.body.classList.add('showing-result');
  // 騎乗用の画面ボタン（タッチ操作）はリザルトの上に残さない
  touchControls.setSuppressed(true);
  // シリーズ戦：このレースの結果をポイントにして記録し、次のラウンドへ進めて保存する（1 レースにつき 1 回）
  if (series && inSeries && !seriesRecorded && race.phase === 'finished') {
    seriesRecorded = true;
    if (recordRound(series, race)) {
      series.round++;
      // 確認用の &series= では保存しない（遊んでいるシリーズを上書きしないように）
      if (!params.has('series')) saveSeries(series);
    }
  }
  resultScreen.setSeries(inSeries);
  resultScreen.show(race);
  settleIfFinished();
  // 精算前（レースが終わっていない）なら、買い目は「未確定」として出す
  resultScreen.showBets(betReport, bank.balance, race.horses.length, betReport ? [] : currentBets);
};

/**
 * ベッティングの精算（1 レースにつき 1 回）：全馬がゴール（または落馬）した時点で、的中した買い目の払戻（賭け金 × オッズ）を
 * 所持金に加える。自分が騎乗する馬への買い目（DNF 以外）もほかの馬と同じに判定する。
 * リザルトを開くのを待たずにレース終了の時点で精算する（リザルトの前にやり直し・タイトルへ戻っても払戻が消えないように）
 */
function settleIfFinished() {
  if (race.phase !== 'finished' || betReport || currentBets.length === 0) return;
  betReport = settleBets(currentBets, race);
  bank.deposit(betReport.totalPayout);
}

const hideResults = () => {
  resultScreen.hide();
  document.body.classList.remove('showing-result');
  touchControls.setSuppressed(false);
};

const setReplaySpeed = (speed: number) => {
  replay.speed = speed;
  replaySpeedBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.replaySpeed) === speed));
};

/** ゴール前リプレイを始める（レースは止めて、記録した 4コーナー出口〜ゴール後を再生） */
const startReplay = () => {
  if (!race.replay.available) return;
  hideResults();
  document.body.classList.add('replaying');
  replay.active = true;
  replay.t = 0;
  replay.paused = false;
  replay.lookInit = false;
  replayPlayBtn.textContent = '一時停止';
  setReplaySpeed(1);
  setupPhotoFinish();
  rig.hold();
  if (finishPost) finishPost.visible = false;
  for (const m of horseModels.values()) m.setJockeyHeadVisible(true);
  safetyModel.root.visible = false;
  turfParticles.clear();
  pitCrew.clear();
};

const stopReplay = (backToResults = true) => {
  if (!replay.active) return;
  replay.active = false;
  document.body.classList.remove('replaying', 'photo-locked');
  photoCard.classList.remove('show');
  if (finishPost) finishPost.visible = true;
  for (const m of horseModels.values()) m.root.visible = true;
  rig.follow(rig.followStyle);
  if (backToResults) showResults();
};

/**
 * 写真判定の準備：1 着の馬（記録中にゴールしていなければ最初に線を越えた馬）の鼻先がゴールラインに届く時刻と、
 * 判定結果（1 着・2 着と着差）。着差はリザルトと同じペナルティ込みのタイム差。
 */
const setupPhotoFinish = () => {
  const list = [...race.replay.finishes].sort((a, b) => a.t - b.t);
  replay.photoDone = false;
  replay.freeze = 0;
  photoCard.classList.remove('show');
  const target = list.find((f) => race.horses[f.index].finishPosition === 1) ?? list[0];
  if (!target) {
    replay.photoT = null;
    return;
  }
  replay.photoT = Math.max(0, target.t - (NOSE_BLOCKS * mpb) / Math.max(1, target.speed));
  const name = (h: RaceHorse) => `${h.postNumber}番 ${h.entry.horse.name}`;
  const winner = race.horses[target.index];
  const second = race.horses.find((h) => h.finishPosition === 2);
  const lines = [`1着 ${name(winner)}`];
  if (second) {
    const gap = (race.correctedTime(second) ?? 0) - (race.correctedTime(winner) ?? 0);
    lines.push(`2着 ${name(second)}　着差 ${marginText(gap)}${gap < 0.15 ? '（大接戦）' : ''}`);
  }
  // ペナルティで順位が入れ替わった時は、先頭で線を越えた馬も書いておく
  const firstAcross = race.horses[list[0].index];
  if (firstAcross !== winner) lines.push(`<small>先頭入線 ${name(firstAcross)}（ペナルティ +${firstAcross.penaltySeconds}s）</small>`);
  photoCardSub.innerHTML = lines.join('<br>');
};

/** 写真判定の瞬間：フラッシュ・シャッター音・判定結果の表示 */
const firePhotoFinish = () => {
  replay.photoDone = true;
  replay.freeze = PHOTO_FREEZE;
  photoFlash.classList.remove('flash');
  void photoFlash.offsetWidth;
  photoFlash.classList.add('flash');
  photoCard.classList.add('show');
  sfx.shutter();
};

/** リプレイの時間を進める（写真判定の前後はスロー、鼻先がラインに届いた瞬間に一瞬止める） */
const advanceReplay = (dt: number) => {
  if (replay.paused) return;
  if (replay.freeze > 0) {
    replay.freeze -= dt;
    return;
  }
  const pt = replay.photoT;
  let speed = replay.speed;
  if (pt !== null && replay.t > pt - PHOTO_SLOW_BEFORE && replay.t < pt + PHOTO_SLOW_AFTER) speed = Math.min(speed, PHOTO_SLOW_SPEED);
  let next = replay.t + dt * speed;
  if (pt !== null && !replay.photoDone && replay.t <= pt && next >= pt) {
    next = pt;
    firePhotoFinish();
  }
  replay.t = Math.min(race.replay.duration, next);
  // 判定結果はゴールから 5 秒ほどで消す
  if (pt !== null && replay.t > pt + 5) photoCard.classList.remove('show');
};

/**
 * リプレイのカメラ：写真判定カメラのように、コース外側・ゴールラインの延長線上に固定する。
 * 馬が遠いうちは先頭の馬を追ってパン・ズームし、ゴール前 50m からゴールラインの真横を向いて固定する。
 * 固定するとゴールラインが画面のちょうど中央の縦線になるので、そこに判定線を重ねる。
 */
const updateReplayCamera = (frames: ReplayHorseFrame[], dt: number) => {
  const finishS = COURSE.finishS;
  const camPos = track.frameAt(finishS, -(track.railLateral + 8 / mpb)).position;
  camPos.y += 6 / mpb;
  // 先頭の馬（ゴール板の 600m 手前を基準に、いちばん進んでいる馬）
  const ref = finishS - 600 / mpb;
  let lead: ReplayHorseFrame | null = null;
  for (const f of frames) if (!f.hidden && (!lead || track.diff(f.s, ref) > track.diff(lead.s, ref))) lead = f;
  if (!lead) return;
  const follow = track.frameAt(lead.s, lead.lateral + 2).position;
  follow.y = world.topAt(follow.x, follow.z) + 1.4;
  // ゴールライン上（先頭の馬と同じ進路）の点。カメラもゴールラインの延長線上なので、ここを向けば線は画面中央
  const line = track.frameAt(finishS, lead.lateral).position;
  line.y = world.topAt(line.x, line.z) + 1.2;
  const toLineM = -track.diff(lead.s, finishS) * mpb;
  const lock = 1 - THREE.MathUtils.smoothstep(toLineM, 12, 50);
  const target = follow.lerp(line, lock);
  if (!replay.lookInit) {
    replay.look.copy(target);
    replay.lookInit = true;
  } else replay.look.lerp(target, 1 - Math.exp(-dt * (lock > 0.99 ? 12 : 4)));
  camera.position.copy(camPos);
  camera.up.set(0, 1, 0);
  camera.lookAt(replay.look);
  controls.target.copy(replay.look);
  document.body.classList.toggle('photo-locked', lock > 0.97);
  // 遠いうちは横幅 約 20m、固定したら 約 15m を画面に収める（ズーム）
  const dist = camPos.distanceTo(replay.look);
  const halfHeight = THREE.MathUtils.lerp(8, 3.6, lock);
  const fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(halfHeight / dist)), 5, 45);
  if (Math.abs(camera.fov - fov) > 0.05) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
};

/** 同じモードのままレースをやり直す */
const restartRace = (offerBets = true) => {
  stopReplay(false);
  hideResults();
  hidePracticePanel();
  // 前のレースの買い目は、途中でやめた場合も戻さない（賭け金は没収）
  currentBets = [];
  betReport = null;
  hideSeriesScreen();
  seriesRecorded = false;
  resultShown = false;
  finishedAt = null;
  race.restart();
  startGate.reset();
  turfParticles.clear();
  pitCrew.clear();
  commentary.reset();
  sfxRead = 0;
  // 落馬で観戦に切り替わっていたら、シンプルレースに戻す
  if (chosenMode === 'race' && appMode === 'spectate' && race.player) {
    applyModeUi('race');
    race.focus = race.player;
    rig.follow('chase');
    refreshJockeyHeads();
  }
  if (appMode === 'race' && race.player) {
    if (debugStartS !== undefined) race.player.reset(debugStartS / mpb, 0);
    if (params.get('pit') === '1') race.player.togglePitRequest();
  }
  rig.snapFollow();
  standings.refresh();
  if (offerBets) openBetting();
};

/** レース前のベッティング画面（全頭 × 着順のオッズ表）。開いている間はスタートを止めておく */
const bettingEnabled = params.get('bet') !== '0' && !params.has('ff');
function openBetting() {
  // 練習走行はベッティングなし
  if (!bettingEnabled || practice || (appMode !== 'race' && appMode !== 'spectate')) return;
  const w = race.weather === 'rain' ? '雨' : '晴れ';
  bettingScreen.show(
    race.oddsMatrix,
    appMode === 'race' ? race.player : null,
    `${COURSE.shortName} ${race.laps}周 ${race.horses.length}頭 ${w}・${goingInfo(race.going).label}`,
    { surface: COURSE.surface === 'dirt' ? 'dirt' : 'turf', going: race.going },
  );
  startOddsTrials();
}

/**
 * オッズの事前シミュレーション：本番と同じ条件の試走を数十回、少しずつ（1 回 35ms 程度）走らせ、
 * 終わったら能力評価のオッズに混ぜて表を描き直す。ベッティング画面を閉じたら（スキップ・タイトルへ）やめる。
 */
let oddsJob = 0;
function startOddsTrials() {
  const job = ++oddsJob;
  const trials = new OddsTrials(race);
  bettingScreen.setPending(0, TRIAL_CONFIG.target);
  const tick = () => {
    if (job !== oddsJob || !bettingScreen.visible) return;
    const finished = trials.step(35);
    if (finished) {
      race.useOdds(blendTrials(race.oddsMatrix, trials.orders));
      bettingScreen.updateOdds(race.oddsMatrix);
    } else {
      bettingScreen.setPending(trials.done, TRIAL_CONFIG.target);
      setTimeout(tick, 0);
    }
  };
  setTimeout(tick, 0);
}
bettingScreen.onConfirm = (bets) => {
  const total = bets.reduce((a, b) => a + b.stake, 0);
  if (!bank.withdraw(total)) return;
  currentBets = bets;
  betReport = null;
};
bettingScreen.onSkip = () => {
  currentBets = [];
};

/** 予選の結果（枠順・ピットボックス）をレースに反映する。null なら抽選の枠順・既定のピット */
const applyQualifying = (q: QualifyingResult | null) => {
  race.gridOrder = q ? q.rows.map((r) => race.horses.find((h) => h.entry.id === r.entry.id)!) : null;
  race.assignGarages(q ? q.garageOrder : null);
  structures.garages.paint(q ? q.garageOrder : null);
};

/** 予選（1 周タイムアタック）を走らせて結果を出す。計算の間「予選中…」を出すため、少し待ってから計算する */
let qualifyingFor: { mode: 'race' | 'spectate'; followStyle?: FollowStyle; result: QualifyingResult } | null = null;
const runQualifyingFlow = (mode: 'race' | 'spectate', followStyle?: FollowStyle) => {
  titleBusy.textContent = '予選（1周タイムアタック）を計算中…';
  document.body.classList.add('qualifying');
  qualifyingScreen.hide();
  setTimeout(() => {
    const result = runQualifying(track, FIELD, race.going);
    titleBusy.textContent = '';
    qualifyingFor = { mode, followStyle, result };
    applyQualifying(result);
    qualifyingScreen.show(result, COURSE, mode === 'race' ? playerEntry.id : null);
  }, 30);
};

/**
 * 天候と風を決める。指定がなければタイトルの設定（ランダムならコースの雨の降りやすさで抽選）と、
 * コースの基本の風を少し揺らしたもの。「同じ条件で再レース」ではそのまま使う
 */
const prepareConditions = (weather?: Weather, wind?: { fromDeg: number; speed: number }) => {
  // 馬場状態を選んでいれば（単発レース・練習走行）それに合う天候。シリーズ戦など天候が決まっている時は天候から抽選
  const fixedGoing = weather === undefined && settings.going !== 'auto' ? settings.going : null;
  const w: Weather =
    weather ??
    (fixedGoing ? weatherOfGoing(fixedGoing) : settings.weather === 'random' ? (Math.random() < COURSE.rainChance ? 'rain' : 'sunny') : settings.weather);
  race.setWeather(w);
  race.setGoing(fixedGoing ?? randomGoing(w));
  const wd = wind ?? (params.has('mode') ? COURSE.wind : randomWind(COURSE.wind));
  race.setWind(wd.fromDeg, wd.speed);
  weatherView.set(w);
  refreshCourseInfo();
};

/** モードを選んでレースを始める（予選ありなら先に予選） */
const startMode = (mode: 'race' | 'spectate', followStyle?: FollowStyle, qualifying = settings.qualifying, keepConditions = false) => {
  practice = false;
  race.practice = false;
  if (!keepConditions) prepareConditions();
  if (qualifying) {
    runQualifyingFlow(mode, followStyle);
    return;
  }
  applyQualifying(null);
  beginRace(mode, followStyle);
};

/** 決勝を始める */
const beginRace = (mode: 'race' | 'spectate', followStyle?: FollowStyle) => {
  qualifyingScreen.hide();
  document.body.classList.remove('qualifying');
  chosenMode = mode;
  applyModeUi(mode);
  controls.autoRotate = false;
  race.configure(mode === 'race' ? playerEntry.id : null);
  setSpeed(1);
  restartRace(false);
  const style = followStyle && rig.followStyles.includes(followStyle) ? followStyle : mode === 'spectate' ? 'broadcast' : 'chase';
  rig.follow(style);
  refreshLabels();
  refreshJockeyHeads();
  openBetting();
};

/**
 * ホームの背景：全頭 AI のデモレースを実際に走らせ、自動カメラで巡回する
 * （ゲートの間はコース全景をゆっくり回し、スタート後は中継・後方・スタンドを数秒ごとに切り替えて上位の馬を映す）
 */
const HOME_SHOTS: FollowStyle[] = ['broadcast', 'chase', 'stand', 'broadcast', 'chase', 'stand'];
const HOME_SHOT_SECONDS = 7;
const homeDemo = {
  timer: 0,
  shot: 0,
  reset() {
    this.timer = 0;
    this.shot = 0;
  },
  update(dt: number) {
    if (race.phase === 'finished') {
      race.restart();
      startGate.reset();
      turfParticles.clear();
      pitCrew.clear();
      this.reset();
      rig.snapTo('overview');
      controls.autoRotate = true;
      return;
    }
    race.update(dt, NO_CONTROLS);
    if (race.phase !== 'running') return;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = HOME_SHOT_SECONDS;
    // 上位 5 頭の中から 1 頭を選んで映す
    const field = race.standings.filter((h) => !h.retired && !h.finished);
    if (field.length === 0) return;
    race.focus = field[Math.floor(Math.random() * Math.min(5, field.length))];
    controls.autoRotate = false;
    rig.follow(HOME_SHOTS[this.shot++ % HOME_SHOTS.length]);
    refreshJockeyHeads();
  },
};

/** タイトル（モード選択）に戻る。背景ではデモレースを自動カメラで巡回する */
/**
 * @param keepPracticeField 練習走行の頭数（単独など）で読み込んでいても、読み込み直さずにホームを出す
 *   （練習走行の「コース・馬を変える」でセットアップを開く時）
 */
const showTitle = (keepPracticeField = false) => {
  // 練習走行をやめる：周回数を設定に戻す。練習用の頭数で読み込んでいたら、通常の頭数で読み込み直す
  const wasPractice = practice;
  practice = false;
  race.practice = false;
  hidePracticePanel();
  if (wasPractice) race.setLaps(settings.laps);
  if (practiceFieldLoaded && !keepPracticeField) {
    reloadWithCourse(COURSE.id, settings.fieldSize);
    return;
  }
  bettingScreen.hide();
  currentBets = [];
  betReport = null;
  stopReplay(false);
  hideResults();
  qualifyingScreen.hide();
  document.body.classList.remove('qualifying');
  titleBusy.textContent = '';
  hideSeriesScreen();
  if (inSeries) {
    inSeries = false;
    race.setLaps(settings.laps);
  }
  resultScreen.setSeries(false);
  refreshSeriesButtons();
  resultShown = false;
  finishedAt = null;
  commentary.reset();
  pitCrew.clear();
  appMode = 'title';
  document.body.dataset.mode = 'title';
  race.configure(null);
  startGate.reset();
  turfParticles.clear();
  setSpeed(1);
  rig.snapTo('overview');
  controls.autoRotate = true;
  refreshLabels();
  document.body.classList.remove('setup-open');
  homeDemo.reset();
};

// ボタンにフォーカスが残ると Space（ムチ）でボタンが押されてしまうので外す
const onClick = (b: HTMLElement, fn: () => void) =>
  b.addEventListener('click', () => {
    fn();
    b.blur();
  });

/** コースを切り替える：読み込み中の幕を出してから読み込み直す（新しいページも同じ幕から始まるので白い画面は出ない） */
const reloadWithCourse = (courseId: string, fieldSize = settings.fieldSize) => {
  settings.course = courseId;
  settings.fieldSize = fieldSize;
  saveSettings(settings);
  const cover = document.getElementById('boot-cover')!;
  document.getElementById('boot-text')!.textContent = `${courseById(courseId).shortName} を読み込み中…`;
  cover.classList.remove('hidden');
  // URL でコースを指定していたら外す
  const url = new URL(location.href);
  url.searchParams.delete('course');
  setTimeout(() => location.replace(url.toString()), 120);
};

const togglePreview = (viaPit: boolean) => {
  const sameMode = rig.previewing && document.querySelector(`[data-preview="${viaPit ? 'pit' : 'normal'}"].active`);
  if (sameMode) rig.stopPreview();
  else rig.startPreview(viaPit);
};

// --- 練習走行（1 周フリー走行） ---
// 好きなコース・馬場状態・馬で 1 周だけ自分で騎乗する。ベッティング・所持金・シリーズのポイントには関係しない。
// ライバルの有無（単独 / 少頭数 / フルゲート）で頭数が変わる時は、読み込み直してから始める
let practice = false;
let practicePanelShown = false;
const practicePanel = document.getElementById('practice-panel')!;
const practiceConfig = (): PracticeConfig => ({ horse: settings.player, rivals: settings.practiceRivals, fieldSize: settings.fieldSize });
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmtLap = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(2).padStart(5, '0')}`;

function startPracticeFromSetup() {
  const cfg = practiceConfig();
  if (pendingCourse !== COURSE.id || !sameEntries(practiceEntries(cfg), FIELD)) {
    try {
      sessionStorage.setItem('fd-autostart', 'practice');
      sessionStorage.setItem('fd-practice', JSON.stringify(cfg));
    } catch {
      // 自動で始められなくても、ホームからもう一度選べばよい
    }
    reloadWithCourse(pendingCourse, settings.fieldSize);
    return;
  }
  beginPractice();
}

// コース別の自己ベスト（タイムアタック）：走行中は 1 周を 10 等分した地点ごとに自己ベストの通過タイムと比べる
let practiceRecord: PracticeRecord | null = null;
let practiceSplits: number[] = [];
const pbEl = document.getElementById('h-pb')!;

const deltaClass = (d: number) => (d <= -0.005 ? 'faster' : d >= 0.005 ? 'slower' : 'even');

/** 練習走行のタイムアタック表示（HUD）：自己ベストと、直近の通過地点での差 */
function updatePracticeTimer() {
  const me = race.player;
  if (!practice || !me) {
    pbEl.hidden = true;
    return;
  }
  pbEl.hidden = false;
  // リトライ（スタート位置に戻った）で区間タイムを消す
  if (me.distance <= 0.01 || race.phase !== 'running') {
    if (me.distance <= 0.01) practiceSplits = [];
  } else if (!me.finished && !me.retired) {
    const step = track.length / PRACTICE_SPLITS;
    while (practiceSplits.length < PRACTICE_SPLITS - 1 && me.distance >= step * (practiceSplits.length + 1)) practiceSplits.push(Math.round(race.time * 100) / 100);
  }
  const rec = practiceRecord;
  if (!rec) {
    pbEl.innerHTML = `<span class="k">自己ベスト</span><b>記録なし</b><small>このコース初挑戦！</small>`;
    return;
  }
  let delta = '';
  const k = practiceSplits.length;
  if (me.finished && me.finishTime !== null) {
    const d = me.finishTime + me.penaltySeconds - rec.time;
    delta = `<b class="pb-delta ${deltaClass(d)}">${formatDelta(d)}</b><small>ゴール</small>`;
  } else if (k > 0 && rec.splits.length >= k) {
    const d = practiceSplits[k - 1] - rec.splits[k - 1];
    delta = `<b class="pb-delta ${deltaClass(d)}">${formatDelta(d)}</b><small>${k}/${PRACTICE_SPLITS} 地点</small>`;
  }
  pbEl.innerHTML = `<span class="k">自己ベスト</span><b>${fmtLap(rec.time)}</b>${delta}`;
}

function beginPractice() {
  inSeries = false;
  practiceRecord = loadCourseBest(COURSE.id);
  practiceSplits = [];
  prepareConditions();
  applyQualifying(null);
  race.setLaps(1);
  playerEntry = FIELD.find((e) => e.number === settings.player) ?? FIELD[0];
  practice = true;
  race.practice = true;
  beginRace('race');
  document.body.classList.remove('setup-open');
}

function hidePracticePanel() {
  practicePanelShown = false;
  practicePanel.classList.remove('show');
  document.body.classList.remove('practice-done');
  touchControls.setSuppressed(false);
}

/** 1 周を走り終えた（または落馬した）：タイム・自己ベストと、次の操作（リトライ / コース・馬を変える / ホームへ） */
function showPracticePanel() {
  const h = race.player;
  if (!h) return;
  practicePanelShown = true;
  const best = loadPracticeBest(COURSE.id, h.entry.id);
  const courseBest = practiceRecord;
  const cond = `${COURSE.shortName}・${goingInfo(race.going).label}馬場・${h.entry.horse.name}（体調 ${formInfo(h.form).label}・今日の適性 ${rankOfScore(h.fit.score)}）`;
  let body: string;
  const recordLine = (r: PracticeRecord | null) =>
    r ? `${COURSE.shortName}の自己ベスト <b>${fmtLap(r.time)}</b>${r.horse ? `（${r.horse}${r.going ? `・${goingInfo(r.going).label}` : ''}）` : ''}` : `${COURSE.shortName}の自己ベスト：記録なし`;
  if (h.retired || h.finishTime === null) {
    body = `<div class="pp-time dnf">落馬（DNF）</div>
      <div class="pp-sub">スタミナ切れ・ラチへの接触に気をつけて、もう一度チャレンジ！</div>
      <div class="pp-sub pp-record">${recordLine(courseBest)}</div>
      <div class="pp-sub">${cond}</div>`;
  } else {
    const raw = h.finishTime;
    const total = Math.round((raw + h.penaltySeconds) * 100) / 100;
    const isBest = best === null || total < best;
    if (isBest) savePracticeBest(COURSE.id, h.entry.id, total);
    // コース別の自己ベスト（どの馬でも）。更新したら区間タイムごと保存して、次の走行の比較に使う
    const newRecord = courseBest === null || total < courseBest.time;
    const diff = courseBest ? total - courseBest.time : null;
    if (newRecord) {
      practiceRecord = { time: total, splits: [...practiceSplits], entryId: h.entry.id, horse: h.entry.horse.name, going: race.going, at: Date.now() };
      saveCourseBest(COURSE.id, practiceRecord);
    }
    const rivals = race.horses.length > 1 ? `・${h.finishPosition}着 / ${race.horses.length}頭` : '';
    const deltaHtml =
      diff === null
        ? '<span class="pp-delta faster">NEW RECORD!</span><small class="pp-first">このコース初記録</small>'
        : `<span class="pp-delta ${deltaClass(diff)}">${formatDelta(diff)}${newRecord ? ' NEW RECORD!' : ''}</span>`;
    body = `<div class="pp-time">${fmtLap(total)}${deltaHtml}</div>
      <div class="pp-sub pp-record">${newRecord && courseBest ? `これまでの${recordLine(courseBest).replace(`${COURSE.shortName}の`, '')} → 更新！` : recordLine(practiceRecord)}</div>
      <div class="pp-sub">走破 ${fmtLap(raw)}${h.penaltySeconds > 0 ? ` ＋ ペナルティ ${h.penaltySeconds.toFixed(1)}s` : ''}・${esc(h.entry.horse.name)}での自己ベスト ${fmtLap(isBest ? total : best!)}${isBest ? '（更新）' : ''}${rivals}・ピット ${h.pitCount}回</div>
      <div class="pp-sub">${cond}</div>`;
  }
  document.getElementById('pp-body')!.innerHTML = body;
  practicePanel.classList.add('show');
  document.body.classList.add('practice-done');
  touchControls.setSuppressed(true);
}
onClick(document.getElementById('pp-retry')!, () => restartRace(false));
onClick(document.getElementById('pp-change')!, () => {
  showTitle(true);
  openSetup('practice');
});
onClick(document.getElementById('pp-home')!, () => showTitle());

// --- ホーム → レースセットアップ ---
// ホームでモード（シンプルレース・観戦・シリーズ戦）を選ぶと、次の画面で条件（コース・周回数・頭数・天候・予選・操作馬）を選ぶ。
// コースと頭数は「スタート」を押すまで読み込み直さない（違えば読み込み直してから自動でスタート）
type SetupMode = 'race' | 'spectate' | 'series' | 'practice';
let setupMode: SetupMode = 'race';
let seriesJoin: 'race' | 'spectate' = 'race';
let pendingCourse = COURSE.id;
/** セットアップで選んでいる頭数（練習走行の頭数で読み込んでいる時は設定の頭数） */
const currentFieldSize = (): FieldSize => (practiceFieldLoaded ? settings.fieldSize : (FIELD.length as FieldSize));
let pendingField: FieldSize = currentFieldSize();
const setupScreen = document.getElementById('setup-screen')!;
const titleBusy = document.createElement('div');
titleBusy.className = 'busy';
setupScreen.querySelector('.setup-box')!.appendChild(titleBusy);
// シリーズ戦の戦数（準備中のコースを除いた遊べるコースの数）
document.querySelectorAll('.series-count').forEach((e) => (e.textContent = String(PLAYABLE_COURSES.length)));
const courseOpts = document.getElementById('set-course')!;
courseOpts.classList.add('courses');
for (const c of COURSES) {
  const b = document.createElement('button');
  b.dataset.course = c.id;
  if (isCourseLocked(c.id)) {
    // 準備中のコース：名前は伏せて「？？」、押しても選べない
    b.disabled = true;
    b.classList.add('locked');
    b.title = '準備中（COMING SOON）';
    b.innerHTML = `<b>？？</b><small>COMING SOON</small><small class="pb-line"></small>`;
    courseOpts.appendChild(b);
    continue;
  }
  const tags = `${c.surface === 'dirt' ? '・ダート' : ''}${c.night ? '・ナイター' : ''}`;
  b.innerHTML = `<b>${c.shortName}</b><small>${c.direction === 'right' ? '右回り' : '左回り'}・約${Math.round(new CourseTrack(c).length * c.metersPerBlock).toLocaleString()}m${tags}</small><small class="pb-line"></small>`;
  courseOpts.appendChild(b);
}
// 馬場状態（自動 = 天候から抽選）。良・稍重を選ぶと晴れ、重・不良を選ぶと雨になる
const goingOpts = document.getElementById('set-going')!;
const GOING_NOTE: Record<string, string> = { auto: '天候から抽選', ryo: '乾いた高速馬場', yayaomo: '少し湿った芝', omo: '雨・道悪適性が効く', furyo: '最も渋った馬場' };
for (const g of [{ id: 'auto', label: '自動' }, ...GOINGS]) {
  const b = document.createElement('button');
  b.dataset.going = g.id;
  b.innerHTML = `<b>${g.label}</b><small>${GOING_NOTE[g.id]}</small>`;
  goingOpts.appendChild(b);
}
// 練習走行のライバル
const rivalOpts = document.getElementById('set-rivals')!;
for (const r of PRACTICE_RIVALS) {
  const b = document.createElement('button');
  b.dataset.rivals = r.id;
  b.innerHTML = `<b>${r.label}</b><small>${r.note}</small>`;
  rivalOpts.appendChild(b);
}
// 操作馬（16 頭ぶん。12 頭立ての時は 13〜16 番は選べない）
const playerOpts = document.getElementById('set-player')!;
for (const e of ENTRIES) {
  const b = document.createElement('button');
  b.dataset.player = String(e.number);
  const a = e.horse.aptitude;
  b.innerHTML = `<b>${e.number}. ${e.horse.name}</b><small>${RUNNING_STYLES[e.horse.style].label}・速${e.horse.stats.speed} 久${e.horse.stats.stamina}</small><small class="apt-line">芝${a.turf} 道悪${a.wet} ダ${a.dirt}</small>`;
  b.title = `${constructorOf(e).name}・騎手 ${e.jockey.name}・馬場適性 スピード芝 ${a.turf} / 道悪 ${a.wet} / ダート ${a.dirt}`;
  playerOpts.appendChild(b);
}
const SETUP_TEXT: Record<SetupMode, [string, string]> = {
  race: ['シンプルレース', '自分の馬に騎乗して 1 戦を走ります。条件を選んでスタート（ベッティング画面へ）'],
  spectate: ['観戦モード', '全頭 AI のレースを観戦。オッズ表で勝負してからスタート'],
  series: ['シリーズ戦', `全 ${PLAYABLE_COURSES.length} コースを順に転戦するチャンピオンシップ（天候は各戦で抽選）`],
  practice: ['練習走行', '好きなコース・馬場・馬で 1 周だけのフリー走行（ベッティング・賞金・シリーズへの影響なし）'],
};
const refreshTitleSettings = () => {
  const course = courseById(pendingCourse);
  document.querySelectorAll<HTMLButtonElement>('[data-course]').forEach((b) => b.classList.toggle('active', b.dataset.course === pendingCourse));
  document.querySelectorAll<HTMLButtonElement>('[data-laps]').forEach((b) => b.classList.toggle('active', Number(b.dataset.laps) === settings.laps));
  document.querySelectorAll<HTMLButtonElement>('[data-qual]').forEach((b) => b.classList.toggle('active', (b.dataset.qual === '1') === settings.qualifying));
  document.querySelectorAll<HTMLButtonElement>('[data-weather]').forEach((b) => b.classList.toggle('active', b.dataset.weather === settings.weather));
  document.querySelectorAll<HTMLButtonElement>('[data-going]').forEach((b) => b.classList.toggle('active', b.dataset.going === settings.going));
  document.querySelectorAll<HTMLButtonElement>('[data-rivals]').forEach((b) => b.classList.toggle('active', b.dataset.rivals === settings.practiceRivals));
  document.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((b) => b.classList.toggle('active', Number(b.dataset.field) === pendingField));
  document.querySelectorAll<HTMLButtonElement>('[data-series-mode]').forEach((b) => b.classList.toggle('active', b.dataset.seriesMode === seriesJoin));
  // 練習走行はどの馬でも選べる（頭数に関係なく、その馬を入れた出走表で走る）
  // 頭数より大きい番号は表示だけ 1 番にする（設定は書き換えない：練習走行で選んだ 13〜16 番が消えないように。
  // 頭数に入っていない馬はレース開始時に先頭の馬になる）
  const maxPlayer = setupMode === 'practice' ? ENTRIES.length : pendingField;
  const shownPlayer = settings.player > maxPlayer ? 1 : settings.player;
  document.querySelectorAll<HTMLButtonElement>('[data-player]').forEach((b) => {
    const n = Number(b.dataset.player);
    b.classList.toggle('active', n === shownPlayer);
    b.disabled = n > maxPlayer;
  });
  document.getElementById('set-course-desc')!.textContent =
    `${course.description}　風：${windName(course.wind.fromDeg)} 約${course.wind.speed}m/s・雨の確率 ${Math.round(course.rainChance * 100)}%`;
  // 練習走行：各コースの自己ベスト（タイムアタック）
  if (setupMode === 'practice') {
    const bests = loadCourseBests();
    document.querySelectorAll<HTMLButtonElement>('[data-course]').forEach((b) => {
      const r = bests[b.dataset.course!];
      if (isCourseLocked(b.dataset.course!)) return;
      b.querySelector('.pb-line')!.textContent = r ? `PB ${fmtLap(r.time)}` : 'PB --:--.--';
    });
    const r = bests[pendingCourse];
    const pb = document.createElement('span');
    pb.className = 'pb-desc';
    pb.textContent = r
      ? `自己ベスト ${fmtLap(r.time)}${r.horse ? `（${r.horse}${r.going ? `・${goingInfo(r.going).label}` : ''}）` : ''}`
      : '自己ベスト：記録なし（初挑戦）';
    document.getElementById('set-course-desc')!.prepend(pb);
  }
  // 画面の見出し・どの行を出すか
  const [title, desc] = SETUP_TEXT[setupMode];
  document.getElementById('setup-title')!.textContent = title;
  document.getElementById('setup-desc')!.textContent = desc;
  setupScreen.dataset.mode = setupMode;
  setupScreen.classList.toggle('with-player', setupMode === 'race' || setupMode === 'practice' || (setupMode === 'series' && seriesJoin === 'race'));
  document.getElementById('setup-start')!.textContent =
    setupMode === 'practice' ? '練習走行スタート ▶' : setupMode === 'series' ? '新しく始める ▶' : settings.qualifying ? '予選へ ▶' : 'ベッティングへ ▶';
  // ホームの表示（前回の条件・操作馬）
  const weatherText = settings.weather === 'random' ? '天候ランダム' : settings.weather === 'rain' ? '雨' : '晴れ';
  document.getElementById('title-sub')!.textContent =
    `${COURSE.name}・${settings.laps}周・${FIELD.length}頭・${weatherText}・${settings.qualifying ? '予選あり' : '予選なし'}`;
};
const openSetup = (mode: SetupMode) => {
  setupMode = mode;
  pendingCourse = COURSE.id;
  pendingField = currentFieldSize();
  refreshSeriesButtons();
  refreshTitleSettings();
  document.body.classList.add('setup-open');
};
const closeSetup = () => {
  document.body.classList.remove('setup-open');
  // 練習走行の頭数（単独など）で読み込んでいたら、ホームは通常の頭数で読み込み直す
  if (practiceFieldLoaded) reloadWithCourse(COURSE.id, settings.fieldSize);
};
document.querySelectorAll<HTMLButtonElement>('[data-course]').forEach((b) =>
  onClick(b, () => {
    // 準備中のコースは選べない
    if (isCourseLocked(b.dataset.course!)) return;
    pendingCourse = b.dataset.course!;
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((b) =>
  onClick(b, () => {
    pendingField = Number(b.dataset.field) as FieldSize;
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-player]').forEach((b) =>
  onClick(b, () => {
    settings.player = Number(b.dataset.player);
    saveSettings(settings);
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-series-mode]').forEach((b) =>
  onClick(b, () => {
    seriesJoin = b.dataset.seriesMode as 'race' | 'spectate';
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-going]').forEach((b) =>
  onClick(b, () => {
    const g = b.dataset.going!;
    settings.going = isGoing(g) ? g : 'auto';
    // 馬場状態を選んだら、天候もそれに合わせる（良・稍重 = 晴れ、重・不良 = 雨）
    if (settings.going !== 'auto') settings.weather = weatherOfGoing(settings.going);
    saveSettings(settings);
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-rivals]').forEach((b) =>
  onClick(b, () => {
    settings.practiceRivals = b.dataset.rivals as PracticeRivals;
    saveSettings(settings);
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-weather]').forEach((b) =>
  onClick(b, () => {
    settings.weather = b.dataset.weather as typeof settings.weather;
    // 天候を選び直したら、馬場状態は天候から抽選（自動）に戻す
    settings.going = 'auto';
    saveSettings(settings);
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-laps]').forEach((b) =>
  onClick(b, () => {
    settings.laps = Number(b.dataset.laps) as LapsOption;
    saveSettings(settings);
    refreshTitleSettings();
  }),
);
document.querySelectorAll<HTMLButtonElement>('[data-qual]').forEach((b) =>
  onClick(b, () => {
    settings.qualifying = b.dataset.qual === '1';
    saveSettings(settings);
    refreshTitleSettings();
  }),
);
/** セットアップの「スタート」：コース・頭数が今と違えば読み込み直して、読み込み後に自動でスタート */
const startFromSetup = () => {
  if (setupMode === 'practice') {
    startPracticeFromSetup();
    return;
  }
  if (setupMode === 'series') {
    settings.fieldSize = pendingField;
    saveSettings(settings);
    playerEntry = FIELD.find((e) => e.number === settings.player) ?? FIELD[0];
    startNewSeries(seriesJoin);
    return;
  }
  const mode = setupMode;
  if (pendingCourse !== COURSE.id || pendingField !== FIELD.length) {
    try {
      sessionStorage.setItem('fd-autostart', mode);
    } catch {
      // 自動で始められなくても、ホームからもう一度選べばよい
    }
    reloadWithCourse(pendingCourse, pendingField);
    return;
  }
  // セットアップ画面は閉じずに始める（予選の計算中は「計算中…」をここに出す。レースが始まればモードが変わって消える）
  race.setLaps(settings.laps);
  playerEntry = FIELD.find((e) => e.number === settings.player) ?? FIELD[0];
  startMode(mode);
};
onClick(document.getElementById('setup-start')!, startFromSetup);
onClick(document.getElementById('setup-back')!, closeSetup);
// ホームの背景：コースの基本の風と、設定の天候（ランダムは晴れで表示）
race.setWind(COURSE.wind.fromDeg, COURSE.wind.speed);
race.setWeather(settings.weather === 'rain' ? 'rain' : 'sunny');
weatherView.set(race.weather);

// 予選結果
qualifyingScreen.onStart = () => {
  if (qualifyingFor) beginRace(qualifyingFor.mode, qualifyingFor.followStyle);
};
qualifyingScreen.onRedo = () => {
  if (qualifyingFor) runQualifyingFlow(qualifyingFor.mode, qualifyingFor.followStyle);
};
qualifyingScreen.onTitle = () => showTitle();

// --- シリーズ戦 ---
const seriesResumeBtn = document.getElementById('btn-series-resume') as HTMLButtonElement;
function refreshSeriesButtons() {
  const s = series;
  if (s && !isFinished(s)) {
    const next = s.rounds[s.round];
    seriesResumeBtn.style.display = '';
    seriesResumeBtn.textContent = `続きから：第${s.round + 1}戦 ${courseById(next.courseId).shortName}（${s.mode === 'race' ? '騎乗' : '観戦'}）`;
    document.getElementById('series-card-note')!.textContent = `（続き：第${s.round + 1}戦）`;
  } else {
    seriesResumeBtn.style.display = 'none';
    document.getElementById('series-card-note')!.textContent = '';
  }
  // 「続きから」はシリーズ戦のセットアップ画面にだけ出す
  if (setupMode !== 'series') seriesResumeBtn.style.display = 'none';
}
function hideSeriesScreen() {
  seriesScreen.hide();
  document.body.classList.remove('series-shown');
}
/** シリーズの今のラウンドを始める（天候・風はシリーズ開始時に決めたもの） */
function startSeriesRace() {
  if (!series) return;
  const round = series.rounds[series.round];
  inSeries = true;
  race.setLaps(series.laps);
  prepareConditions(round.weather, round.wind);
  startMode(series.mode, undefined, series.qualifying, true);
}
/** 次のラウンドのコースへ（違うコースなら読み込み直して、読み込み後に自動でスタート） */
const goToSeriesRound = () => {
  if (!series || isFinished(series)) return;
  const round = series.rounds[series.round];
  const fieldSize = series.fieldSize ?? 12;
  if (round.courseId !== COURSE.id || fieldSize !== FIELD.length) {
    try {
      sessionStorage.setItem('fd-series-go', '1');
    } catch {
      // 自動スタートできなくても、タイトルの「続きから」で続けられる
    }
    reloadWithCourse(round.courseId, fieldSize as FieldSize);
    return;
  }
  startSeriesRace();
};
function startNewSeries(mode: 'race' | 'spectate') {
  series = newSeries(mode, settings.laps, settings.qualifying, settings.fieldSize);
  saveSeries(series);
  goToSeriesRound();
}
onClick(seriesResumeBtn, goToSeriesRound);
resultScreen.onSeries = () => {
  if (!series) return;
  hideResults();
  document.body.classList.add('series-shown');
  seriesScreen.show(series);
};
seriesScreen.onNext = () => {
  hideSeriesScreen();
  goToSeriesRound();
};
seriesScreen.onBack = () => {
  hideSeriesScreen();
  showResults();
};
seriesScreen.onTitle = showTitle;
refreshSeriesButtons();
refreshTitleSettings();

// 設定（エディット）：保存したら読み込み直して出走表に反映
onClick(document.getElementById('btn-edit')!, () => editScreen.show(edits));
onClick(document.getElementById('edit-help')!, () => howTo.show());
editScreen.onApply = () => reloadWithCourse(COURSE.id);
editScreen.onControlMode = applyControlMode;
// エディットの「コース下見」：今のコースならそのまま、違うコースなら読み込み直してから下見モードへ
editScreen.onPreview = (courseId) => {
  editScreen.hide();
  if (courseId === COURSE.id) {
    startCoursePreview();
    return;
  }
  try {
    sessionStorage.setItem('fd-autostart', 'preview');
  } catch {
    // 自動で開けなくても、もう一度選べばよい
  }
  reloadWithCourse(courseId);
};

// 所持金の資金リセット（再融資）
onClick(document.getElementById('title-refinance')!, () => {
  if (confirm('所持金を ¥1,000,000 にリセット（再融資）しますか？')) bank.reset();
});

// タイトル
onClick(document.getElementById('btn-race')!, () => openSetup('race'));
onClick(document.getElementById('btn-spectate')!, () => openSetup('spectate'));
onClick(document.getElementById('btn-series')!, () => openSetup('series'));
document.querySelectorAll<HTMLButtonElement>('.to-title').forEach((b) => onClick(b, () => showTitle()));
onClick(document.getElementById('btn-practice')!, () => openSetup('practice'));

// シンプルレース（コース確認用の視点切替）
document.querySelectorAll<HTMLButtonElement>('button[data-view]').forEach((b) => {
  onClick(b, () => rig.goTo(b.dataset.view as ViewId));
});
previewButtons.forEach((b) => onClick(b, () => togglePreview(b.dataset.preview === 'pit')));
onClick(followButton, () => rig.toggleFollowStyle());
onClick(document.getElementById('toggle-labels')!, toggleLabels);

// 観戦モード
onClick(document.getElementById('sp-prev')!, () => setFocus(neighbor(-1)));
onClick(document.getElementById('sp-next')!, () => setFocus(neighbor(1)));
camButtons.forEach((b) => onClick(b, () => rig.follow(b.dataset.cam as FollowStyle)));
speedButtons.forEach((b) => onClick(b, () => setSpeed(Number(b.dataset.speed))));
standings.onSelect = (h) => {
  if (appMode !== 'spectate') return;
  if (!watchable(h)) race.notify('落馬した馬はカメラで追えません', 1.6);
  else setFocus(h);
};

// リザルト・リプレイ
resultScreen.onReplay = startReplay;
resultScreen.onRetry = restartRace;
resultScreen.onTitle = () => showTitle();
onClick(replayPlayBtn, () => {
  // 最後まで再生していたら最初から
  if (replay.t >= race.replay.duration) {
    replay.t = 0;
    setupPhotoFinish();
  }
  replay.paused = !replay.paused;
  replayPlayBtn.textContent = replay.paused ? '再生' : '一時停止';
});
replaySpeedBtns.forEach((b) => onClick(b, () => setReplaySpeed(Number(b.dataset.replaySpeed))));
onClick(document.getElementById('replay-close')!, () => stopReplay(true));

// 効果音：ブラウザは操作があるまで音を出せないので、最初のクリック・キーで有効にする
let sfxRead = 0;
const sfxButton = document.getElementById('sfx-toggle')!;
const refreshSfxButton = () => {
  sfxButton.textContent = sfx.muted ? 'SE OFF' : 'SE ON';
  sfxButton.classList.toggle('off', sfx.muted);
};
const toggleSfx = () => {
  sfx.unlock();
  sfx.setMuted(!sfx.muted);
  refreshSfxButton();
};
refreshSfxButton();
onClick(sfxButton, toggleSfx);
window.addEventListener('pointerdown', () => sfx.unlock());
window.addEventListener('keydown', () => sfx.unlock());

/** 順位で 1 つ上（-1）/ 下（+1）の馬 */
function neighbor(dir: 1 | -1): RaceHorse {
  const list = race.standings;
  const n = list.length;
  const i = list.indexOf(race.focus);
  // 落馬した馬は飛ばす（全頭落馬なら今の馬のまま）
  for (let k = 1; k < n; k++) {
    const h = list[(i + dir * k + n * k) % n];
    if (watchable(h)) return h;
  }
  return race.focus;
}

const KEY_VIEWS: Record<string, ViewId> = { Digit1: 'overview', Digit2: 'hill', Digit3: 'pit', Digit4: 'finish' };
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyM' && (appMode === 'race' || appMode === 'spectate')) toggleSfx();
  if (replay.active) {
    if (e.code === 'Escape') stopReplay(true);
    return;
  }
  // 視点切替・プレビュー走行はコース下見だけ（レース中の自分の馬の視点は C キーの後方⇔騎手だけにする）
  if (appMode === 'preview') {
    if (KEY_VIEWS[e.code]) rig.goTo(KEY_VIEWS[e.code]);
    else if (e.code === 'Digit5') togglePreview(false);
    else if (e.code === 'Digit6') togglePreview(true);
    else if (e.code === 'KeyL') toggleLabels();
    else if (e.code === 'Escape') rig.stopPreview();
  } else if (appMode === 'spectate') {
    if (e.code === 'Digit1') setSpeed(1);
    else if (e.code === 'Digit2') setSpeed(2);
    else if (e.code === 'Digit3') setSpeed(3);
    else if (e.code === 'Digit4') setSpeed(4);
  }
});

// --- 初期状態 ---
// ?mode= があればタイトルを飛ばす。以前の確認用パラメーターだけ付いている時はシンプルレースで始める
const debugKeys = ['view', 'preview', 'start', 'auto', 'cam', 'pit'];
const initialMode = params.get('mode') ?? (debugKeys.some((k) => params.has(k)) ? 'race' : 'title');
if (initialMode === 'race' || initialMode === 'spectate') {
  startMode(initialMode, (params.get('cam') as FollowStyle | null) ?? undefined);
  const startView = params.get('view') as ViewId | null;
  if (startView) rig.snapTo(startView);
  if (params.has('preview')) {
    const s = params.get('s');
    rig.startPreview(params.get('preview') === 'pit', s !== null ? Number(s) : undefined);
  }
  // 確認用：?ff=秒数 でレースを早送りしてから表示（馬場の荒れ・ペナルティなどの確認に）
  // 確認用：&bet=demo なら、オッズ表の 1 番人気の 1 着・2 着、2 番人気の 1 着、最下位人気の最下位に 1 万円ずつ賭ける
  if (params.get('bet') === 'demo') {
    const m = race.oddsMatrix;
    const byWin = [...m.horses.keys()].sort((a, b) => m.odds[a][0] - m.odds[b][0]);
    const mk = (i: number, k: number): Bet => ({
      entryId: m.horses[i].entry.id,
      horseName: m.horses[i].entry.horse.name,
      postNumber: m.horses[i].postNumber,
      pick: k === m.n ? 'DNF' : k + 1,
      odds: m.odds[i][k],
      stake: 10000,
    });
    currentBets = [mk(byWin[0], 0), mk(byWin[0], 1), mk(byWin[1], 0), mk(byWin[byWin.length - 1], m.n - 1)];
    bank.withdraw(40000);
  }
  const ff = numParam('ff');
  if (ff) {
    const crashAt = numParam('crash');
    let crashed = false;
    // 確認用：&pitstop=秒 なら、注目している馬がピットに止まってから その秒数だけ進めたところで止める（ピットクルーの確認用）
    const pitStopAt = numParam('pitstop');
    let stoppedAt: number | null = null;
    for (let t = 0; t < ff; t += 1 / 60) {
      if (pitStopAt !== undefined) {
        if (stoppedAt === null && race.focus.pitPhase === 'stopped') stoppedAt = t;
        if (stoppedAt !== null && t - stoppedAt >= pitStopAt) break;
      }
      if (crashAt !== undefined && !crashed && race.time > crashAt) {
        // 確認用：注目している馬（シンプルレースでは自分の馬）を外ラチへ（落馬 → セーフティホース出動）
        const v = race.focus;
        v.lateral = -v.crashLimit - 0.3;
        crashed = true;
      }
      const p = race.player;
      race.update(1 / 60, p ? playerControls(p, 0, false, race.condition) : NO_CONTROLS);
      startGate.update(1 / 60, race);
    }
    rig.snapFollow();
    // 早送りでレースが終わっていたらすぐリザルト。&replay=秒 ならその時点のリプレイで一時停止
    if (race.phase === 'finished') {
      // 確認用：&series=1 ならシリーズ戦の 1 戦目として記録し、シリーズ順位を開く（保存はしない）。
      // &series=final なら全戦をこのレースの結果で埋めてチャンピオン画面を開く
      const demo = params.get('series');
      if (demo) {
        series = newSeries(chosenMode, race.laps, false);
        inSeries = true;
        if (demo === 'final') {
          for (let i = 0; i < series.rounds.length - 1; i++) {
            recordRound(series, race);
            series.round++;
          }
        }
      }
      showResults();
      if (demo) resultScreen.onSeries?.();
      // &replay=photo なら写真判定の瞬間（鼻先がゴールラインに届いた所）で止める
      const rt = params.get('replay') === 'photo' ? 'photo' : numParam('replay');
      if (rt !== undefined) {
        startReplay();
        replay.t = rt === 'photo' ? (replay.photoT ?? 0) : rt;
        replay.paused = true;
        // 写真判定の瞬間より後から開いたら、判定結果を出しておく
        if (replay.photoT !== null && replay.t >= replay.photoT) {
          replay.photoDone = true;
          if (replay.t < replay.photoT + 5) photoCard.classList.add('show');
        }
        replayPlayBtn.textContent = '再生';
      }
    }
  }
} else if (initialMode === 'preview') {
  showTitle();
  startCoursePreview();
} else {
  // 練習走行の頭数で読み込んだ直後はホームへ戻さない（このあと練習走行を始める）
  showTitle(practiceFieldLoaded);
  // 確認用：?edit=1 で設定（エディット）画面を開く（&tab=horses / teams でそのタブ）
  if (params.get('edit')) {
    editScreen.show(edits);
    const tab = params.get('tab');
    if (tab) document.querySelector<HTMLButtonElement>(`[data-edit-tab="${tab}"]`)?.click();
  }
  // シリーズ戦で次のコースへ読み込み直した直後なら、そのままスタート
  let go = false;
  try {
    go = sessionStorage.getItem('fd-series-go') === '1';
    sessionStorage.removeItem('fd-series-go');
  } catch {
    go = false;
  }
  if (go && series && !isFinished(series) && series.rounds[series.round].courseId === COURSE.id && (series.fieldSize ?? 12) === FIELD.length) {
    startSeriesRace();
  }
  // レースセットアップでコース・頭数を変えて読み込み直した直後なら、そのモードでスタート
  const auto = bootAuto;
  if (!go && (auto === 'race' || auto === 'spectate')) startMode(auto);
  if (!go && auto === 'preview') startCoursePreview();
  // 練習走行の出走表で読み込み直した直後なら、そのまま練習走行を始める
  if (!go && auto === 'practice' && bootPractice) beginPractice();
  // 確認用：?demo=秒 でホーム背景のデモレースをその秒数だけ早送りする（自動カメラ巡回の確認用）
  const demoFf = numParam('demo');
  if (demoFf) {
    for (let t = 0; t < demoFf; t += 1 / 60) race.update(1 / 60, NO_CONTROLS);
    homeDemo.update(0);
    rig.snapFollow();
  }
  // 確認用：?setup=race / spectate / series でレースセットアップ画面を開く
  const setup = params.get('setup');
  if (setup === 'race' || setup === 'spectate' || setup === 'series') openSetup(setup);
  // はじめての人には遊び方ガイドを出す（ホームをそのまま開いた時だけ。確認用の ?nohelp=1 で出さない）
  if (!go && !auto && !setup && !params.get('edit') && !params.has('nohelp') && appMode === 'title') howTo.showIfFirstVisit();
}

// --- Resize ---
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// --- Loop ---
const autoRun = params.get('auto') === '1';
const timer = new THREE.Timer();
/** 最初のフレームを描いたら読み込み中の幕を消す */
let bootCoverShown = true;
const hideBootCover = () => {
  if (!bootCoverShown) return;
  bootCoverShown = false;
  requestAnimationFrame(() => document.getElementById('boot-cover')!.classList.add('hidden'));
};
renderer.setAnimationLoop((time) => {
  timer.update(time);
  // 初回やタブ復帰時に経過時間が負・巨大になることがあるので 0〜0.1 秒に収める
  const dt = Math.min(Math.max(timer.getDelta(), 0), 0.1);

  const pressed = input.consumePressed();

  // --- ゴール前リプレイ再生中：レースは止めて、記録を再生する ---
  if (replay.active) {
    advanceReplay(dt);
    if (replay.t >= race.replay.duration && !replay.paused) {
      replay.paused = true;
      replayPlayBtn.textContent = 'もう一度';
    }
    replayTimeEl.textContent = `${replay.t.toFixed(1)}s`;
    const frames = race.replay.sample(replay.t, track);
    race.horses.forEach((h, i) => {
      const model = horseModels.get(h)!;
      const f = frames[i];
      model.root.visible = !f.hidden;
      if (!f.hidden) model.sync(f, track, world.topAt, dt);
    });
    updateReplayCamera(frames, dt);
    clouds.update(dt);
    weatherView.update(dt, camera);
    lights.follow(controls.target);
    venue?.update(dt, renderer, scene, camera, race, true);
    renderer.render(scene, camera);
    hideBootCover();
    return;
  }

  // ベッティング画面を開いている間は、スタート前のまま止めておく（キー操作も受け付けない）
  const racing = (appMode === 'race' || appMode === 'spectate') && !bettingScreen.visible;
  if (racing) {
    if (pressed.has('KeyC')) rig.toggleFollowStyle();
    // シリーズ戦ではやり直しできない
    if (pressed.has('KeyR') && !inSeries) restartRace();
  }

  // 効果音：赤ランプの点灯・ゲート開放
  const litBefore = race.lightsOn;
  const phaseBefore = race.phase;
  const focusWhipsBefore = race.focus.whipsThisLap;
  const focusBefore = race.focus;

  if (racing && appMode === 'race' && race.player) {
    if (pressed.has('KeyP')) race.player.togglePitRequest();
    if (pressed.has('KeyT')) race.player.cycleNextShoe();
    // 前進は自動。W/S はペース（巡航速度とスタミナの使い方）を 1 段階ずつ上げ下げする
    const shift = input.paceShift(pressed);
    if (shift !== 0) shiftPace(race.player, shift);
    if (autoRun) race.player.paceLevel = 'high';
    race.update(dt, playerControls(race.player, input.steer() * track.side, pressed.has('Space'), race.condition));
  } else if (appMode === 'title') {
    // ホームの背景のデモレース
    homeDemo.update(dt);
  } else if (racing && appMode === 'spectate') {
    if (pressed.has('ArrowLeft')) setFocus(neighbor(-1));
    if (pressed.has('ArrowRight')) setFocus(neighbor(1));
    // 2〜4 倍速は 1 フレームに倍率の回数だけ進める（dt を大きくするより物理・接触判定・リプレイ記録が安定する）
    // フレームが重い時（dt が大きい時）は 1/60 秒程度に刻んで、高速再生でも 1 回の進みを小さく保つ
    const sub = Math.max(1, Math.ceil(dt * 60 - 0.25));
    for (let k = 0; k < speedMultiplier * sub; k++) race.update(dt / sub, NO_CONTROLS);
    // 注目していた馬が落馬した：倒れる様子を少し見せてから、近くを走っている馬へカメラを移す（止まった馬を映し続けない）
    if (race.focus.retired && race.time - race.focus.retireTime > 2.5) {
      const next = nearestWatchable(race.focus);
      if (next) setFocus(next);
    }
  }

  // シンプルレースで落馬したら、倒れる様子を少し見せてから観戦カメラへ
  // （練習走行では観戦に切り替えず、練習の結果を出す）
  if (appMode === 'race' && !practice && race.player?.retired && race.time - race.player.retireTime > 2.5) watchAfterRetire();

  if (racing) {
    // --- 効果音 ---
    if (race.lightsOn > litBefore) sfx.lightOn();
    if (phaseBefore === 'countdown' && race.phase === 'running') sfx.gateOpen();
    if (race.focus === focusBefore && race.focus.whipsThisLap > focusWhipsBefore) sfx.whip();
    while (sfxRead < race.events.length) {
      const ev = race.events[sfxRead++];
      if (ev.type === 'crash') sfx.crash();
      else if (ev.type === 'safety') sfx.safety();
      else if (ev.type === 'green') sfx.greenFlag();
      else if (ev.type === 'penalty') sfx.penalty(ev.horse === race.focus);
      else if (ev.type === 'finish' && (ev.value === 1 || ev.horse === race.player)) sfx.finish();
    }
    // --- 実況テロップ ---
    commentary.update(dt, race);
    // --- 全馬ゴール（レース終了）から 2.5 秒でリザルト ---
    if (race.phase === 'finished') {
      settleIfFinished();
      finishedAt ??= race.clock;
      if (!resultShown && !practice && race.clock - finishedAt > 2.5) showResults();
    }
    // 練習走行：自分の馬が 1 周を走り終えたら（落馬したら少し後に）すぐ次の操作を選べるようにする
    const me = race.player;
    if (practice && !practicePanelShown && me && (me.finished || (me.retired && race.time - me.retireTime > 2))) showPracticePanel();
  }

  for (const [h, model] of horseModels) model.sync(h, track, world.topAt, dt);
  // 荒れた芝の上では蹄から土煙・芝片が舞う
  if (race.phase === 'running') {
    for (const [h, model] of horseModels) {
      if (h.inPit || h.retired) continue;
      turfParticles.emit(h, model.root.position, track.frameAt(h.s, h.lateral).dir, h.speed, h.groundWear, dt);
    }
  }
  turfParticles.update(dt);
  pitCrew.update(dt);
  safetyModel.root.visible = race.safety.visible;
  if (race.safety.visible) safetyModel.sync(race.safety, track, world.topAt, dt);
  startGate.update(dt, race);
  // 鳥瞰カメラの時だけ、馬の位置にチームカラーの目印を出す（真上からは馬が小さいので）
  const topdown = racing && cameraMode === 'follow' && rig.followStyle === 'topdown';
  for (const [h, marker] of topMarkers) {
    marker.visible = topdown && !h.inPit && !(h.retired && h.fallen === 0);
    if (marker.visible) {
      const p = horseModels.get(h)!.root.position;
      marker.position.set(p.x, p.y + 4, p.z);
      marker.scale.setScalar(h === race.focus ? 0.03 : 0.018);
    }
  }
  if (racing) {
    hud.update(race);
    updatePracticeTimer();
    if (appMode === 'race') touchControls.update(race.player);
    standings.update(dt, race);
    minimap.update(race);
    if (appMode === 'spectate') {
      const f = race.focus;
      const team = constructorOf(f.entry);
      const pos = f.finishPosition !== null ? `${f.finishPosition}着` : `${race.positionOf(f)}位`;
      focusLabel.textContent = `${pos} ${f.entry.horse.name}（${team.name}）`;
    }
  }

  clouds.update(dt);
    weatherView.update(dt, camera);
  rig.update(dt);
  lights.follow(controls.target); // 影はカメラが見ている所のまわりに描く
  world.turf.sync(turfWear); // 荒れたマスの芝の色を更新
  // 注目している馬がスリップストリーム中なら、画面の縁に風切りエフェクト（追従・騎手視点の時）
  const slipFx = racing && cameraMode === 'follow' && rig.followStyle !== 'broadcast' && race.focus.slipstream > 0.5;
  document.body.classList.toggle('slipstream', slipFx);
  venue?.update(dt, renderer, scene, camera, race, racing);
  renderer.render(scene, camera);
  hideBootCover();
});
