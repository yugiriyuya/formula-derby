/**
 * 馬場適性・馬場状態・当日の体調（パドック気配）。
 *
 *  - 馬場適性（各馬 3 種類、ランク S / A / B / C / D）
 *      turf = スピード芝（高速な良馬場の芝での最高速・加速）
 *      wet  = 道悪（稍重〜不良での速さの維持・スタミナの減りにくさ）
 *      dirt = ダート（ダートコースでの走り・パワー）
 *  - 馬場状態（良 / 稍重 / 重 / 不良）：天候とあわせてレースごとに決まり、適性の効き方を変える
 *  - 体調（絶好調〜不調）：レースごとに変わり、最高速・加速・スタミナ効率にわずかに効く
 *
 * どれも RaceHorse.fit（最高速・加速・スタミナ消費の倍率）にまとめて、レース処理とオッズの両方で使う。
 */
import type { Weather } from '../race/Race';

export type AptRank = 'S' | 'A' | 'B' | 'C' | 'D';
export const APT_RANKS: AptRank[] = ['S', 'A', 'B', 'C', 'D'];
/** ランクの強さ（B が標準） */
export const APT_SCORE: Record<AptRank, number> = { S: 1, A: 0.5, B: 0, C: -0.5, D: -1 };

export interface Aptitude {
  turf: AptRank;
  wet: AptRank;
  dirt: AptRank;
}
export type AptKind = keyof Aptitude;
export const APT_KINDS: { id: AptKind; label: string; short: string }[] = [
  { id: 'turf', label: 'スピード芝', short: '芝' },
  { id: 'wet', label: '道悪', short: '道悪' },
  { id: 'dirt', label: 'ダート', short: 'ダ' },
];
export const isAptRank = (v: unknown): v is AptRank => typeof v === 'string' && (APT_RANKS as string[]).includes(v);

// --- 馬場状態 ---
export type Going = 'ryo' | 'yayaomo' | 'omo' | 'furyo';
export const GOINGS: { id: Going; label: string; /** 湿り具合 0〜1（道悪適性の効き方） */ wet: number }[] = [
  { id: 'ryo', label: '良', wet: 0 },
  { id: 'yayaomo', label: '稍重', wet: 0.35 },
  { id: 'omo', label: '重', wet: 0.7 },
  { id: 'furyo', label: '不良', wet: 1 },
];
export const goingInfo = (g: Going) => GOINGS.find((x) => x.id === g)!;
export const isGoing = (v: unknown): v is Going => GOINGS.some((g) => g.id === v);
/** 馬場状態に合う天候（重・不良は雨、良・稍重は晴れ） */
export const weatherOfGoing = (g: Going): Weather => (g === 'omo' || g === 'furyo' ? 'rain' : 'sunny');
/** 天候から馬場状態を抽選（晴れ：たまに稍重、雨：重か不良） */
export function randomGoing(weather: Weather, rand: () => number = Math.random): Going {
  if (weather === 'rain') return rand() < 0.4 ? 'furyo' : 'omo';
  return rand() < 0.2 ? 'yayaomo' : 'ryo';
}

// --- 体調（パドック気配） ---
export type FormLevel = 2 | 1 | 0 | -1 | -2;
export const FORMS: { level: FormLevel; label: string; mark: string; weight: number; comments: string[] }[] = [
  { level: 2, label: '絶好調', mark: '◎', weight: 0.1, comments: ['毛ヅヤ抜群、気合い乗り十分', '踏み込み力強く、仕上がり万全', 'トモの張りが目立つ好気配'] },
  { level: 1, label: '好調', mark: '○', weight: 0.22, comments: ['落ち着いて周回、好気配', '馬体の張り良好', 'リズム良く歩けている'] },
  { level: 0, label: '普通', mark: '△', weight: 0.36, comments: ['平行線の仕上がり', '可もなく不可もなし', 'いつも通りの気配'] },
  { level: -1, label: 'やや不調', mark: '▽', weight: 0.22, comments: ['少しチャカつき気味', '発汗がやや目立つ', '馬体にやや余裕残し'] },
  { level: -2, label: '不調', mark: '×', weight: 0.1, comments: ['イレ込みが激しい', '覇気がなく歩様が硬い', '大きく発汗、消耗が心配'] },
];
export const formInfo = (level: FormLevel) => FORMS.find((f) => f.level === level)!;

/**
 * 所属コンストラクターの調整力（1〜10）で変えた、体調の出やすさ（合計 1）。
 * 5.5 がちょうど標準（FORMS の weight のまま）。高いほど好調側へ寄って大きな崩れが減り（安定）、
 * 低いほど不調側へ寄って両端（絶好調・不調）も出やすくなる（バラつき）
 */
export function formWeights(conditioning = 5.5): number[] {
  const t = Math.min(1, Math.max(-1, (conditioning - 5.5) / 4.5)); // -1（調整力 1）〜 +1（調整力 10）
  const w = FORMS.map((f) => {
    let v = f.weight * Math.exp(0.55 * t * f.level); // 好調側 / 不調側へ寄せる
    if (Math.abs(f.level) === 2) v *= t < 0 ? 1 - 0.5 * t : 1; // 調整力が低いほど両端（バラつき）を増やす
    if (f.level < 0 && t > 0) v *= 1 - 0.35 * t; // 調整力が高いほど崩れ（やや不調・不調）をさらに減らす
    return v;
  });
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / sum);
}

/** 当日の体調と気配コメントを抽選する（conditioning = 所属コンストラクターの調整力 1〜10。省略時は標準） */
export function rollForm(rand: () => number = Math.random, conditioning = 5.5): { level: FormLevel; comment: string } {
  const weights = formWeights(conditioning);
  let r = rand();
  let pick = FORMS[2];
  for (let i = 0; i < FORMS.length; i++) {
    if (r < weights[i]) {
      pick = FORMS[i];
      break;
    }
    r -= weights[i];
  }
  return { level: pick.level, comment: pick.comments[Math.floor(rand() * pick.comments.length)] };
}

// --- レースへの効き方 ---
/** 馬場適性・体調をまとめた、その日のレースでの倍率 */
export interface TrackFit {
  /** 最高速度の倍率 */
  speed: number;
  /** 加速の倍率 */
  accel: number;
  /** スタミナ消費の倍率（小さいほど減りにくい） */
  drain: number;
  /** 今日の馬場への適性（-1〜1。表示用） */
  score: number;
}
export const NEUTRAL_FIT: TrackFit = { speed: 1, accel: 1, drain: 1, score: 0 };

/**
 * 効き方の大きさ。最高速 1% は能力値スピード約 1.2 ぶん。
 * 適性 S と C の差で最高速 2〜3%、体調は 1 段階で 0.7%（絶好調と不調の差で約 3%）
 */
export const FIT_CONFIG = {
  turfSpeed: 0.014,
  turfAccel: 0.05,
  wetSpeed: 0.02,
  wetAccel: 0.03,
  wetDrain: 0.08,
  dirtSpeed: 0.02,
  dirtAccel: 0.06,
  dirtDrain: 0.05,
  /** ダートでの道悪（不良ダートは脚抜きが良い）の効き方 */
  dirtWetSpeed: 0.008,
  dirtWetDrain: 0.04,
  formSpeed: 0.007,
  formAccel: 0.02,
  formDrain: 0.04,
};

/** 今日のコース（芝 / ダート）・馬場状態に対する適性（-1〜1） */
export function aptitudeScore(apt: Aptitude, surface: 'turf' | 'dirt', going: Going): number {
  const w = goingInfo(going).wet;
  if (surface === 'dirt') return APT_SCORE[apt.dirt] * (1 - 0.3 * w) + APT_SCORE[apt.wet] * 0.3 * w;
  return APT_SCORE[apt.turf] * (1 - w) + APT_SCORE[apt.wet] * w;
}

/** スコアに近いランク（今日の適性の表示用） */
export function rankOfScore(score: number): AptRank {
  let best: AptRank = 'B';
  for (const r of APT_RANKS) if (Math.abs(APT_SCORE[r] - score) < Math.abs(APT_SCORE[best] - score)) best = r;
  return best;
}

export function trackFit(apt: Aptitude, surface: 'turf' | 'dirt', going: Going, form: FormLevel): TrackFit {
  const C = FIT_CONFIG;
  const w = goingInfo(going).wet;
  const turf = APT_SCORE[apt.turf];
  const wet = APT_SCORE[apt.wet];
  const dirt = APT_SCORE[apt.dirt];
  let speed: number;
  let accel: number;
  let drain: number;
  if (surface === 'dirt') {
    speed = 1 + dirt * C.dirtSpeed + wet * w * C.dirtWetSpeed;
    accel = 1 + dirt * C.dirtAccel;
    drain = 1 - dirt * C.dirtDrain - wet * w * C.dirtWetDrain;
  } else {
    // 芝：良馬場ほどスピード芝、湿るほど道悪の適性が効く
    speed = 1 + turf * (1 - w) * C.turfSpeed + wet * w * C.wetSpeed;
    accel = 1 + turf * (1 - w) * C.turfAccel + wet * w * C.wetAccel;
    drain = 1 - wet * w * C.wetDrain;
  }
  speed *= 1 + form * C.formSpeed;
  accel *= 1 + form * C.formAccel;
  drain *= 1 - form * C.formDrain;
  return { speed, accel, drain, score: aptitudeScore(apt, surface, going) };
}
