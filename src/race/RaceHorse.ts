import { NEUTRAL_FIT, type FormLevel, type TrackFit } from '../data/aptitude';
import type { CourseTrack } from '../course/CourseTrack';
import { HORSESHOES, HORSESHOE_ORDER, MAX_WEAR_PENALTY, type HorseshoeType, type TrackCondition } from '../data/horseshoes';
import { constructorOf, type EntryData } from '../data/roster';
import { RUNNING_STYLES } from '../data/runningStyles';
import { PACE_LEVELS, RACE_CONFIG as C, type PaceLevel } from './raceConfig';

/** 発馬の結果 */
export type StartResult = 'rocket' | 'normal' | 'late';

/** 1 フレーム分の操作。プレイヤーはキーボードから、AI は思考ルーチンから作る */
export interface HorseControls {
  accelerate: boolean;
  brake: boolean;
  /** -1 = 左（外側）, +1 = 右（内側） */
  steer: number;
  whip: boolean;
  /** 目指している巡航速度（m/s）。上回っている時はゆっくり（2m/s²）落として合わせる。省略時は惰性 */
  targetSpeed?: number;
}

export const NO_CONTROLS: HorseControls = { accelerate: false, brake: false, steer: 0, whip: false };

/**
 * ピットの進行段階
 *  none     : 本コース走行中
 *  approach : ピット要求 ON でピット入口手前。内側へ自動で寄せる
 *  lane     : ピットレーン走行中（速度制限・自動走行）
 *  stopped  : ピットボックスで停止して蹄鉄交換中
 */
export type PitPhase = 'none' | 'approach' | 'lane' | 'stopped';

/** タイムペナルティの種類：接触 / ムチ超過 / STOP & GO 未消化 */
export type PenaltyKind = 'contact' | 'whip' | 'stopGo';
/** 科されたタイムペナルティの合計（秒）と回数 */
export type PenaltyLog = Record<PenaltyKind, number> & Record<`${PenaltyKind}Count`, number>;
export const emptyPenaltyLog = (): PenaltyLog => ({ contact: 0, contactCount: 0, whip: 0, whipCount: 0, stopGo: 0, stopGoCount: 0 });

/**
 * 1 頭の走行状態と物理。描画やキー入力には依存しない（AI 馬にもそのまま使う）。
 * 位置は s（コース上の距離）と lateral（横位置, + が内側）で持つ（単位はブロック）。
 * 速度は実寸の m/s で持つ（km/h = speed × 3.6）。
 */
export class RaceHorse {
  s = 0;
  lateral = 0;
  /** 横方向の速度 m/s（描画で馬体を少し向けるのに使う） */
  lateralVelocity = 0;
  /** 速度 m/s */
  speed = 0;
  stamina = 100;
  shoe: HorseshoeType;
  shoeWear = 0;
  /** 次のピットで履き替える蹄鉄 */
  nextShoe: HorseshoeType;
  pitRequested = false;
  pitPhase: PitPhase = 'none';
  pitTimer = 0;
  /** 今回の停止の蹄鉄交換にかかる時間（秒。ペナルティ消化の分は含まない）と、その出来 */
  pitWork = 0;
  pitWorkResult: PitWorkResult | null = null;
  pitCount = 0;
  private serviced = false;
  whipsThisLap = 0;
  whipBoost = 0;
  /** 直前のムチの効き（0〜1。スタミナが少ないほど弱い） */
  private whipPower = 1;
  private whipCooldown = 0;
  /** 馬番（ゲート番号 1〜頭数） */
  postNumber = 0;
  /** 今のペース（巡航速度とスタミナの使い方） */
  paceLevel: PaceLevel = 'normal';
  /** 発馬：ゲートが開いてから走り出すまでの遅れ（秒）、ロケットスタートの残り時間、結果 */
  startDelay = 0;
  startBoost = 0;
  startResult: StartResult | null = null;
  /** ムチを振った直後のアニメーション用（1 → 0） */
  whipAnim = 0;
  /** タイムペナルティの合計（秒）。ゴールタイムに加算する */
  penaltySeconds = 0;
  /** 今いるブロックの荒れ度（0〜1）。Race が毎フレーム入れる */
  groundWear = 0;
  /** 最後に荒らしたマス（同じマスに留まっている間は何度も荒らさない） */
  lastWearCell = -1;
  /** スリップストリーム：Race が判定（true/false）し、ここで 0〜1 になめらかに効かせる */
  slipstreamTarget = false;
  slipstream = 0;
  /** 落馬してリタイア（DNF）した */
  retired = false;
  /** 落馬したレース時間（順位表でリタイアの順を決める） */
  retireTime = 0;
  private retireTimer = 0;
  /** 倒れ具合（0 = 立っている 〜 1 = 横倒し）。描画用 */
  fallen = 0;
  /** レース側が決める速度の上限（m/s）。セーフティホース中の 50km/h 制限・追い越し禁止 */
  speedCap = Infinity;
  /** STOP & GO ペナルティ：次のピットインでボックスに完全停止する */
  stopGoPending = false;
  private servingStopGo = false;
  /** 最後に接触・押し出しをしてきた馬と時刻（落馬させた馬を判定するため） */
  lastHitBy: RaceHorse | null = null;
  lastHitAt = -Infinity;
  /** 最後の接触ペナルティ（相手を落馬させた時に STOP & GO へ置き換える） */
  lastContactPenalty: { victim: RaceHorse; at: number; seconds: number } | null = null;
  /** このレースで接触ペナルティを受けた回数（k 回目は +0.1 × k 秒） */
  contactCount = 0;
  /** 科されたタイムペナルティの内訳（秒・回数）。リザルトで「何のペナルティで何秒」かを出す */
  penaltyLog: PenaltyLog = emptyPenaltyLog();

  // --- リザルト用の計測（次のフェーズのリザルト画面で使う） ---
  /** 単勝オッズ（倍）と人気順（1 = 1 番人気）。レース前に Race が決める */
  odds = 0;
  popularity = 0;
  /** 追い抜いた回数（コース上で前の馬を抜いた回数。ピットで順位が入れ替わった分は数えない） */
  overtakes = 0;
  /** ゴール板の通過回数 */
  lineCrossings = 0;
  /** 規定周回を走り終えた */
  finished = false;
  /** ゴールしたレース時間（秒）と着順 */
  finishTime: number | null = null;
  finishPosition: number | null = null;
  /** 各周のラップタイム（秒）と、今の周を走り始めたレース時間 */
  lapTimes: number[] = [];
  lapStartTime = 0;
  /** true の間は進路を変えられない（ゲートの中など） */
  steerLocked = false;
  private startedBehindLine = false;
  /** 走った累積距離（ブロック） */
  distance = 0;
  /** 走行アニメーションの位相 */
  gallopPhase = 0;
  /** 停止するピットボックス前の s（僚馬と重ならないよう少しずらす） */
  pitBoxS: number;
  /** ピットボックスの番号（ピットレーンの入口側から 0, 1, …。予選の結果で変わる） */
  garageIndex: number;
  /** 周回数に合わせた調整（20 周では蹄鉄の摩耗・スタミナの消耗を緩める）。Race.setLaps で設定 */
  shoeWearScale = 1;
  staminaScale = 1;
  /** 馬群の接戦：先頭から離されている分の最高速度の上乗せ率（Race が毎ステップ決める） */
  catchUp = 0;
  /** 今、先頭を走っている（空気抵抗をまともに受ける） */
  leading = false;
  /** 先頭・逃げ馬の空気抵抗によるスタミナの減りの倍率（コースの直線が長いほど大きい。Race が決める） */
  leadDrag = 1;
  /** 差し・追込の末脚：最高速度の上乗せ率（Race が最終盤に決める。0 = なし） */
  finalKick = 0;
  /** 能力の倍率（設定の「AI の強さ」。AI が走らせる馬だけ 1 以外になる） */
  abilityFactor = 1;
  /** 当日の体調（パドック気配。+2 絶好調 〜 -2 不調）と気配コメント。レースごとに Race が抽選する */
  form: FormLevel = 0;
  formComment = '';
  /** 馬場適性（今日のコース・馬場状態）と体調をまとめた、最高速・加速・スタミナ消費の倍率（Race が restart で決める） */
  fit: TrackFit = NEUTRAL_FIT;
  /** 進行方向の風速（m/s。追い風が +、向かい風が -）。Race が毎フレーム設定する */
  windAlong = 0;
  /** スタート時に履く蹄鉄（AI の作戦で決める。null なら出走表のとおり） */
  startShoeOverride: HorseshoeType | null = null;

  /** ゴール板を通過した時に呼ばれる */
  onCrossLine?: (horse: RaceHorse) => void;
  /** ピット作業が終わった時に呼ばれる */
  onPitComplete?: (horse: RaceHorse, from: HorseshoeType, to: HorseshoeType) => void;
  /** タイムペナルティを受けた時に呼ばれる */
  onPenalty?: (horse: RaceHorse, seconds: number, reason: string) => void;
  /** STOP & GO を消化した時に呼ばれる */
  onStopGoServed?: (horse: RaceHorse) => void;

  /** ピットで消化中のペナルティ（秒。停止時間に上乗せしている分） */
  servingPenalty = 0;
  /** ピットで消化したペナルティの合計（秒。ゴールタイムには加算しない） */
  penaltyServed = 0;
  /** ピットでタイムペナルティを消化した時に呼ばれる */
  onPenaltyServed?: (horse: RaceHorse, seconds: number) => void;

  /** STOP & GO でピットボックスに停止中 */
  get isServingStopGo(): boolean {
    return this.servingStopGo;
  }

  constructor(
    readonly track: CourseTrack,
    readonly entry: EntryData,
    /** ピットボックスの番号（コンストラクターの並び順） */
    garageIndex: number,
    readonly garageCount: number,
    /** 同じ厩舎の前で止まる位置のずらし幅（ブロック） */
    private readonly boxOffset = 0,
  ) {
    this.shoe = entry.startShoe;
    this.nextShoe = this.defaultNextShoe();
    this.garageIndex = garageIndex;
    this.pitBoxS = track.wrap(track.garageS(garageIndex, garageCount) + boxOffset);
  }

  /** ピットボックスを割り当て直す（予選の結果） */
  assignGarage(index: number) {
    this.garageIndex = index;
    this.pitBoxS = this.track.wrap(this.track.garageS(index, this.garageCount) + this.boxOffset);
  }

  /** ピットの番号（1 = ピット出口にいちばん近い有利なボックス） */
  get pitNumber(): number {
    return this.garageCount - this.garageIndex;
  }

  /**
   * レースの進み具合（ブロック）。順位付けに使う。
   * スタート直後（ゴール板の手前）は負、以降は 周回数 × 1 周 + ゴール板からの距離。
   */
  get progress(): number {
    const fromLine = this.track.wrap(this.s - this.track.def.finishS);
    if (this.startedBehindLine && this.lineCrossings === 0) return this.track.diff(this.s, this.track.def.finishS);
    return this.lapsCompleted * this.track.length + fromLine;
  }

  /** スタート位置に並べる */
  reset(startS: number, startLateral: number) {
    this.s = this.track.wrap(startS);
    this.lateral = startLateral;
    this.lateralVelocity = 0;
    this.speed = 0;
    this.stamina = 100;
    this.shoe = this.startShoeOverride ?? this.entry.startShoe;
    this.shoeWear = 0;
    this.nextShoe = this.defaultNextShoe();
    this.pitRequested = false;
    this.pitPhase = 'none';
    this.pitTimer = 0;
    this.pitWork = 0;
    this.pitWorkResult = null;
    this.pitCount = 0;
    this.serviced = false;
    this.whipsThisLap = 0;
    this.whipBoost = 0;
    this.whipCooldown = 0;
    this.whipAnim = 0;
    this.lineCrossings = 0;
    this.finished = false;
    this.finishTime = null;
    this.finishPosition = null;
    this.lapTimes = [];
    this.lapStartTime = 0;
    this.steerLocked = false;
    this.paceLevel = 'normal';
    this.whipPower = 1;
    this.startDelay = 0;
    this.startBoost = 0;
    this.startResult = null;
    this.penaltySeconds = 0;
    this.penaltyServed = 0;
    this.servingPenalty = 0;
    this.groundWear = 0;
    this.lastWearCell = -1;
    this.slipstreamTarget = false;
    this.slipstream = 0;
    this.retired = false;
    this.retireTime = 0;
    this.retireTimer = 0;
    this.fallen = 0;
    this.speedCap = Infinity;
    this.stopGoPending = false;
    this.servingStopGo = false;
    this.lastHitBy = null;
    this.lastHitAt = -Infinity;
    this.lastContactPenalty = null;
    this.contactCount = 0;
    this.penaltyLog = emptyPenaltyLog();
    this.overtakes = 0;
    this.distance = 0;
    this.startedBehindLine = this.track.diff(this.s, this.track.def.finishS) < 0;
  }

  /**
   * ゲートが開いた瞬間の反応を決める（運＋賢さ・パワー補正）。
   *  - ロケットスタート：遅れなし＋最初の数秒の加速が増す
   *  - 普通：わずかな反応の遅れ
   *  - 出遅れ：ワンテンポ遅れて走り出す
   */
  rollStart(rand: () => number): StartResult {
    const st = this.entry.horse.stats;
    const q = rand() * C.startLuckWeight + ((st.intelligence + st.power) / 20) * (1 - C.startLuckWeight);
    const between = (r: readonly [number, number]) => r[0] + rand() * (r[1] - r[0]);
    if (q >= C.rocketStartThreshold) {
      this.startDelay = 0;
      this.startBoost = C.rocketDuration;
      this.startResult = 'rocket';
    } else if (q < C.lateStartThreshold) {
      this.startDelay = between(C.lateReaction);
      this.startResult = 'late';
    } else {
      this.startDelay = between(C.normalReaction);
      this.startResult = 'normal';
    }
    return this.startResult;
  }

  /** 完了した周回数（スタート直後のゴール板通過は数えない） */
  get lapsCompleted(): number {
    return Math.max(0, this.lineCrossings - (this.startedBehindLine ? 1 : 0));
  }

  get inPit(): boolean {
    return this.pitPhase === 'lane' || this.pitPhase === 'stopped';
  }

  /** 脚質の性能 */
  get style() {
    return RUNNING_STYLES[this.entry.horse.style];
  }

  /** ファステストラップ（最速の周回タイムと、それが何周目か）。まだ 1 周も走っていなければ null */
  get fastestLap(): { time: number; lap: number } | null {
    if (this.lapTimes.length === 0) return null;
    let best = 0;
    this.lapTimes.forEach((t, i) => {
      if (t < this.lapTimes[best]) best = i;
    });
    return { time: this.lapTimes[best], lap: best + 1 };
  }

  private defaultNextShoe(): HorseshoeType {
    return this.shoe === 'SOFT' ? 'HARD' : 'SOFT';
  }

  /** スタミナが尽きた（0）：脚がもつれて落馬する（Race が DNF にする） */
  get exhausted(): boolean {
    return C.staminaCollapse && !this.retired && !this.finished && this.stamina <= 0 && (this.pitPhase === 'none' || this.pitPhase === 'approach');
  }

  /** 柵に衝突して落馬：リタイア（DNF） */
  retire(raceTime: number) {
    if (this.retired) return;
    this.retired = true;
    this.retireTime = raceTime;
    this.retireTimer = 0;
    this.pitRequested = false;
    this.pitPhase = 'none';
    this.slipstream = 0;
    this.whipBoost = 0;
  }

  /** 馬の中心がこれより外（|lateral|）に出たら柵に衝突（ブロック） */
  get crashLimit(): number {
    return this.crashLimitAt(this.s);
  }

  /** s 地点での衝突限界（道幅が場所で変わるコースでは、この先の狭い所を見越すのに使う） */
  crashLimitAt(s: number): number {
    const mpb = this.track.def.metersPerBlock;
    return this.track.railLateralAt(s) - (C.horseHalfWidth + C.railPostHalfWidth) / mpb;
  }

  /** 内ラチ・外ラチまでの近い方の距離（m）。HUD の注意表示用 */
  get railDistance(): number {
    const mpb = this.track.def.metersPerBlock;
    const toOuter = this.crashLimit + this.lateral;
    const toInner = this.track.innerRailOpenAt(this.s) ? Infinity : this.crashLimit - this.lateral;
    return Math.min(toOuter, toInner) * mpb;
  }

  /** タイムペナルティを加える（0.1 秒単位にそろえる。0.1 + 0.2 の端数が表示に出ないように） */
  addPenalty(seconds: number, kind?: PenaltyKind) {
    this.penaltySeconds = Math.max(0, Math.round((this.penaltySeconds + seconds) * 10) / 10);
    if (kind) {
      const log = this.penaltyLog;
      log[kind] = Math.max(0, Math.round((log[kind] + seconds) * 10) / 10);
      // 取り消し（マイナス）は回数に数えない
      if (seconds > 0) log[`${kind}Count`]++;
    }
  }

  /** STOP & GO を科す（次のピットインを強制） */
  giveStopAndGo() {
    this.stopGoPending = true;
    this.pitRequested = true;
  }

  togglePitRequest() {
    if (this.inPit) return; // ピットレーンに入ったら取り消せない
    if (this.stopGoPending && this.pitRequested) return; // STOP & GO を消化するまでは取り消せない
    this.pitRequested = !this.pitRequested;
    if (!this.pitRequested && this.pitPhase === 'approach') this.pitPhase = 'none';
  }

  cycleNextShoe() {
    const i = HORSESHOE_ORDER.indexOf(this.nextShoe);
    this.nextShoe = HORSESHOE_ORDER[(i + 1) % HORSESHOE_ORDER.length];
  }

  /** 風によるムチの効き（追い風でよく伸び、向かい風で伸びにくい。0.5〜1.5 倍） */
  get windWhipFactor(): number {
    return Math.min(1.5, Math.max(0.5, 1 + C.windWhipPerMs * this.windAlong));
  }

  /** 能力値・蹄鉄・スタミナ・勾配を反映した、現在の最高速度（ムチ込み） */
  topSpeed(condition: TrackCondition): number {
    const st = this.entry.horse.stats;
    const pace = this.track.def.pace;
    let top = (C.topSpeedBase + st.speed * C.topSpeedPerStat) * (pace?.topSpeed ?? 1);
    top *= this.abilityFactor;
    // 馬場適性・体調
    top *= this.fit.speed;
    top *= HORSESHOES[this.shoe].grip[condition] * (1 - MAX_WEAR_PENALTY * this.shoeWear);
    if (this.stamina < C.staminaTiredThreshold) {
      top *= 1 - C.staminaTiredPenalty * (1 - this.stamina / C.staminaTiredThreshold);
    }
    const slopeEffect = (C.slopeEffectBase - st.power * C.slopeEffectPerStat) * (pace?.slope ?? 1);
    top *= Math.min(1.15, Math.max(0.8, 1 - this.track.slopeAt(this.s) * slopeEffect));
    // ムチ：脚質（差し・追込ほど伸びる）と疲れ具合で効きが変わる
    if (this.whipBoost > 0) top *= 1 + (C.whipBoostBase + st.intelligence * C.whipBoostPerStat) * this.whipPower * this.style.whipPower * this.windWhipFactor;
    // 風：追い風で伸び、向かい風で空気抵抗が増える
    top += C.windTopSpeedPerMs * this.windAlong;
    // 荒れた馬場：柔らかい蹄鉄ほど大きく減速（ピットレーンは対象外）
    if (this.pitPhase !== 'lane') top *= 1 - this.groundWear * C.roughPenalty[this.shoe];
    // スリップストリーム：前の馬の風よけで +3km/h
    top += C.slipstreamSpeedBonus * this.slipstream;
    // 馬群の接戦（離された馬ほど速い）と、差し・追込の末脚
    if (this.pitPhase === 'none' || this.pitPhase === 'approach') top *= 1 + this.catchUp + this.finalKick;
    // セーフティホース中の速度制限・追い越し禁止（ピットレーンでは別の制限がかかる）
    if (this.pitPhase !== 'lane') top = Math.min(top, this.speedCap);
    // タイトなシケインなどの速度制限（コースに区間がある時だけ。手前からブレーキの曲線で減速）
    if (this.pitPhase !== 'lane') top = Math.min(top, this.track.speedLimitAt(this.s, C.overSpeedDecel * 0.75));
    return top;
  }

  /**
   * @param raceRunning false の間（スタート前・ゴール後）は走れない
   */
  update(dt: number, c: HorseControls, raceRunning: boolean, condition: TrackCondition) {
    const track = this.track;
    const def = track.def;
    const pit = def.pitLane;
    const st = this.entry.horse.stats;
    const half = track.halfWidthAt(this.s);
    /** 速度・距離の設定値（m）をコース上の位置（ブロック）に換算する */
    const mpb = def.metersPerBlock;

    // --- 落馬：倒れて止まり、しばらくしたらコース脇（ラチの外）へ退避 ---
    if (this.retired) {
      this.retireTimer += dt;
      this.speed = approach(this.speed, 0, 14 * dt);
      this.s = track.wrap(this.s + (this.speed * dt) / mpb);
      this.whipAnim = 0;
      if (this.retireTimer < C.retireFallSeconds) {
        this.fallen = Math.min(1, this.retireTimer / 0.4);
      } else {
        this.fallen = 0;
        const side = this.lateral >= 0 ? 1 : -1;
        this.lateral = side * (track.railLateralAt(this.s) + C.retireClearOffset / mpb);
      }
      this.lateralVelocity = 0;
      return;
    }

    // ゲートが開いても、反応が遅れている間（出遅れ）はまだ走り出さない
    if (raceRunning && this.startDelay > 0) this.startDelay = Math.max(0, this.startDelay - dt);
    const canRace = raceRunning && this.startDelay <= 0;
    if (canRace) this.startBoost = Math.max(0, this.startBoost - dt);

    this.whipCooldown = Math.max(0, this.whipCooldown - dt);
    this.whipBoost = Math.max(0, this.whipBoost - dt);
    this.whipAnim = Math.max(0, this.whipAnim - dt * 3);
    // スリップストリームは 0.3 秒ほどでかかり、抜けるとすぐ切れる
    this.slipstream = approach(this.slipstream, this.slipstreamTarget && canRace ? 1 : 0, dt * (this.slipstreamTarget ? 3.5 : 5));

    // --- ピット停止中 ---
    if (this.pitPhase === 'stopped') {
      this.speed = 0;
      this.pitTimer -= dt;
      if (this.pitTimer <= 0) {
        // ペナルティ消化の完了（タイムペナルティは消化済みへ移す）
        if (this.servingPenalty > 0) {
          const timePart = this.penaltySeconds;
          this.penaltySeconds = 0;
          this.penaltyServed = Math.round((this.penaltyServed + timePart + (this.servingStopGo ? C.stopGoSeconds : 0)) * 10) / 10;
          this.servingPenalty = 0;
          if (this.servingStopGo) {
            this.servingStopGo = false;
            this.stopGoPending = false;
            this.onStopGoServed?.(this);
          } else this.onPenaltyServed?.(this, timePart);
        }
        // スタミナが回復するのはピットイン完了時だけ
        this.stamina = Math.min(100, this.stamina + C.pitStaminaBonus);
        const from = this.shoe;
        this.shoe = this.nextShoe;
        this.shoeWear = 0;
        this.nextShoe = this.defaultNextShoe();
        this.pitCount++;
        this.serviced = true;
        this.pitRequested = false;
        this.pitPhase = 'lane';
        this.onPitComplete?.(this, from, this.shoe);
      }
      return;
    }

    // --- ムチ ---
    if (c.whip && canRace && this.whipCooldown <= 0 && this.pitPhase === 'none') {
      // 疲れているほどムチへの反応が鈍い
      this.whipPower = C.whipTiredEffect + (1 - C.whipTiredEffect) * (this.stamina / 100);
      this.whipBoost = C.whipDuration;
      this.whipCooldown = C.whipCooldown;
      this.whipAnim = 1;
      this.stamina = Math.max(0, this.stamina - C.whipStaminaCost);
      this.whipsThisLap++;
      // 叩いた瞬間にグッと伸びる
      this.speed += C.whipImpulse * this.whipPower * this.style.whipPower * this.windWhipFactor;
      // 1 周 5 回目以降のムチ（上限 4 回の超過）は超過 1 回ごとに +0.5 秒
      if (this.whipsThisLap >= C.whipPenaltyCount) {
        this.addPenalty(C.whipPenaltySeconds, 'whip');
        this.onPenalty?.(this, C.whipPenaltySeconds, 'EXCESSIVE WHIP');
      }
    }

    // --- 速度 ---
    const top = this.topSpeed(condition);
    let cap = top;
    if (this.pitPhase === 'lane') {
      cap = Math.min(cap, C.pitSpeedLimit);
      if (!this.serviced) {
        // 自分のピットボックス前でぴったり止まるよう減速
        const dist = (track.pitOffset(this.pitBoxS) - track.pitOffset(this.s)) * mpb;
        cap = Math.min(cap, Math.max(1, Math.sqrt(2 * C.pitLimiterDecel * 0.75 * Math.max(0, dist))));
      }
    }

    let accel = (C.accelBase + st.power * C.accelPerStat) * this.fit.accel * (track.def.pace?.accel ?? 1);
    if (this.whipBoost > 0) accel *= 1 + (C.whipAccelMultiplier - 1) * this.whipPower * this.style.whipPower;
    if (this.finalKick > 0) accel *= C.kickAccelMultiplier;
    if (this.startBoost > 0) accel *= C.rocketAccelMultiplier;
    if (!canRace) {
      // スタート前は停止、ゴール後はキャンター程度までゆっくり落とす
      this.speed = this.finished ? approach(this.speed, 6, C.brakeDecel * 0.4 * dt) : 0;
    } else if (this.pitPhase === 'lane' || c.accelerate) {
      // ピットレーンは自動走行（リミッター速度まで加速）
      if (this.speed < cap) this.speed = Math.min(cap, this.speed + accel * dt);
    } else if (c.brake) {
      this.speed -= C.brakeDecel * dt;
    } else {
      // ペースを落とした時は目標の巡航速度までゆっくり下げる（ムチの効き目がある間は惰性で伸びを残す）
      const easing = c.targetSpeed !== undefined && this.whipBoost <= 0 && this.speed > c.targetSpeed + 0.3;
      this.speed -= (easing ? C.paceEaseDecel : C.coastDecel) * dt;
    }
    if (this.speed > cap) {
      const decel = this.pitPhase === 'lane' ? C.pitLimiterDecel : C.overSpeedDecel;
      this.speed = Math.max(cap, this.speed - decel * dt);
    }
    this.speed = Math.max(0, this.speed);

    // --- スタミナ ---
    if (canRace && !this.finished) {
      const baseTop = (C.topSpeedBase + st.speed * C.topSpeedPerStat) * (track.def.pace?.topSpeed ?? 1);
      const drainK = C.staminaDrainBase - st.stamina * C.staminaDrainPerStat;
      // 馬群に追いつく上乗せ（catchUp）の分の速さではスタミナを使わない
      let rate = drainK * (this.speed / (baseTop * (1 + this.catchUp)) - C.staminaCruiseRatio);
      rate += Math.max(0, track.slopeAt(this.s)) * C.staminaHillDrain * (1.2 - st.power * 0.05) * (this.speed / baseTop);
      // ペース：ハイペースは消耗が増える。レース中の回復はなし（ピットイン完了時だけ）
      const pace = PACE_LEVELS[this.paceLevel];
      if (rate > 0) {
        // スリップストリーム中は風よけで消耗が大きく減る
        // 脚質：逃げ・先行は前で風を受けるぶん消耗しやすく、差し・追込は道中に脚をためやすい
        const styleDrain = this.paceLevel === 'high' ? this.style.highPaceDrain : this.style.cruiseDrain;
        // 馬場適性（道悪・ダート）と体調でも減り方が変わる
        rate *= pace.drain * styleDrain * C.staminaDrainScale * this.staminaScale * this.fit.drain * (1 - C.slipstreamDrainCut * this.slipstream);
        // 先頭・前に風よけのいない逃げ馬は空気抵抗をまともに受ける
        if ((this.leading || this.entry.horse.style === 'nige') && this.slipstream < 0.2) rate *= this.leadDrag;
      }
      // どんなにゆっくり走っても少しずつ減る。折り合い＋スリップストリーム中だけは ±0
      rate = Math.max(rate, C.staminaMinDrain * this.staminaScale);
      if (this.paceLevel === 'relaxed' && this.slipstream > 0.5) rate = 0;
      this.stamina = Math.min(100, Math.max(0, this.stamina - rate * dt));
    }

    // --- 前進（内側ほど同じ速さで s が進む = インコースが有利） ---
    const k = track.curvatureAt(this.s);
    const ds = (this.speed * dt) / mpb / Math.max(0.5, 1 - k * this.lateral);
    const prevS = this.s;
    this.s = track.wrap(this.s + ds);
    this.distance += ds;
    this.gallopPhase += ds * mpb * C.gallopPhasePerMeter;
    this.shoeWear = Math.min(1, this.shoeWear + (ds / track.length) * HORSESHOES[this.shoe].wearPerLap * this.shoeWearScale);

    if (track.diff(prevS, def.finishS) < 0 && track.diff(this.s, def.finishS) >= 0) {
      this.lineCrossings++;
      this.onCrossLine?.(this);
    }

    // --- ピット進行 ---
    const prevOff = track.pitOffset(prevS);
    const off = track.pitOffset(this.s);
    const crossedEntry = off < prevOff; // オフセットが一周して戻った = 入口を通過

    if (this.pitPhase === 'none' && this.pitRequested && !this.serviced) {
      const toEntry = track.wrap(pit.entryStart - this.s);
      // 道幅が場所で変わるコースでは、狭い区間で内ラチへ寄ると馬どうしで押し合ってラチに当たるので、
      // ほぼ全幅（ホームストレート）に広がってから寄り始める（どこも同じ幅のコースでは今までどおり）
      const wide = track.halfWidthAt(this.s) >= def.trackWidth / 2 - 1;
      if (toEntry > 0 && toEntry <= C.pitApproachDistance / mpb && wide) this.pitPhase = 'approach';
    }
    if (this.pitPhase === 'approach' && crossedEntry) this.pitPhase = 'lane';
    // ピットレーンの終端を過ぎたら本コースへ合流し、次のピットに入れるようにする
    if (this.pitPhase === 'lane' && off >= track.pitLength) {
      this.pitPhase = 'none';
      this.serviced = false;
    }
    this.checkPitStop();

    // --- 横位置 ---
    const prevLat = this.lateral;
    if (this.pitPhase === 'approach') {
      // ピット入口へ内ラチ側に寄る。道幅が場所で変わるコース（狭い区間）では、その場所の内ラチから 1m の所まで
      const target = Math.min(pit.mergeLateral, this.crashLimitAt(this.s + 10 / mpb) - 1 / mpb);
      this.lateral = approach(this.lateral, target, (C.pitApproachSteerRate / mpb) * dt);
    } else if (this.pitPhase === 'lane') {
      // 走行中はコース側（ファストレーン）、自分のボックスが近づいたら厩舎側（作業レーン）へ寄る
      const center = track.pitLateralAt(this.s) ?? pit.mergeLateral;
      const toBox = track.pitOffset(this.pitBoxS) - track.pitOffset(this.s);
      const nearBox = !this.serviced && toBox < 25 / mpb;
      const workLane = pit.width / 4;
      const target = center + (nearBox || this.pitTimer > 0 ? workLane : -workLane * 0.75);
      this.lateral = approach(this.lateral, target, (C.pitLaneSteerRate / mpb) * dt);
    } else if (this.pitPhase === 'none' && !this.steerLocked) {
      // 本コース上だけ進路を取れる。ラチぎりぎりまで寄れるが、越えたら柵に衝突（落馬判定は Race で）。
      // 内ラチが開いているピット出入口だけは、コースの端で止まる
      const grip = Math.min(1, this.speed / 6);
      this.lateral += c.steer * (C.steerRate / mpb) * grip * dt;
      const over = this.crashLimit + 0.05;
      const innerLimit = track.innerRailOpenAt(this.s) ? half - 0.2 : over;
      this.lateral = Math.max(-over, Math.min(innerLimit, this.lateral));
    }
    this.lateralVelocity = dt > 0 ? ((this.lateral - prevLat) * mpb) / dt : 0;
  }

  /** 次の周回に入った（ムチ回数のリセットなど） */
  startNewLap() {
    this.whipsThisLap = 0;
  }

  /** 自分のピットボックス前に達したら停止して作業を始める */
  private checkPitStop() {
    if (this.pitPhase !== 'lane' || this.serviced) return;
    const track = this.track;
    const stopS = this.pitBoxS;
    const dist = track.pitOffset(stopS) - track.pitOffset(this.s);
    if (dist <= 0.05) {
      this.s = stopS;
      this.speed = 0;
      this.pitPhase = 'stopped';
      // ピットでペナルティを消化：抱えているタイムペナルティ（秒）と STOP & GO（stopGoSeconds）の分だけ
      // 停止時間を延ばし、その後で蹄鉄を交換して出ていく。消化した分はゴールタイムに加算されない
      this.servingStopGo = this.stopGoPending;
      this.servingPenalty = this.penaltySeconds + (this.stopGoPending ? C.stopGoSeconds : 0);
      // 作業時間はコンストラクターのピットクルーの腕と運（と騎手の戦略値を少し）で決まる
      const w = pitWorkTime(constructorOf(this.entry).pitCrew, this.entry.jockey.strategy, Math.random);
      this.pitWork = w.time;
      this.pitWorkResult = w.result;
      this.pitTimer = w.time + this.servingPenalty;
    }
  }
}

/** 蹄鉄交換の出来：fast = FAST PIT（約 2 秒）、normal = 約 3 秒、slow = SLOW PIT（4 秒以上のミス） */
export type PitWorkResult = 'fast' | 'normal' | 'slow';

/**
 * 4 人のクルーによる蹄鉄交換の作業時間。腕（1〜10）が高いほど成功しやすく、低いほどミスが多い。
 * ミスの時間は 4 秒から、腕が低いほど大きなミス（最大 10 秒）が出やすい。
 */
export function pitWorkTime(crew: number, strategy: number, rand: () => number): { time: number; result: PitWorkResult } {
  const k = Math.min(1, Math.max(0, (crew - 1) / 9));
  const lerp = (r: readonly [number, number], t: number) => r[0] + (r[1] - r[0]) * t;
  const pFast = lerp(C.pitFastChance, k);
  const pSlow = lerp(C.pitSlowChance, k);
  const jockey = (5 - strategy) * C.pitWorkPerStat;
  const u = rand();
  let result: PitWorkResult;
  let time: number;
  if (u < pFast) {
    result = 'fast';
    // 腕の良いクルーほど 2 秒を切りやすい
    time = lerp(C.pitFastTime, rand() * (1.15 - k * 0.5));
  } else if (u < pFast + pSlow) {
    result = 'slow';
    // 腕が低いほど大きなミス（蹄鉄を落とす・釘が曲がる）になりやすい
    const big = Math.pow(rand(), 1.4 + k * 3);
    time = C.pitSlowMin + (C.pitSlowMax - C.pitSlowMin) * big;
  } else {
    result = 'normal';
    time = lerp(C.pitNormalTime, rand());
  }
  time = result === 'slow' ? time : time + jockey;
  return { time: Math.round(Math.min(C.pitSlowMax, Math.max(1.7, time)) * 10) / 10, result };
}

function approach(value: number, target: number, maxStep: number): number {
  if (Math.abs(target - value) <= maxStep) return target;
  return value + Math.sign(target - value) * maxStep;
}
