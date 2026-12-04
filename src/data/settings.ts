import { isGoing, type Going } from './aptitude';
/**
 * タイトル画面で選ぶレース設定（コース・周回数・予選の有無）。ブラウザに保存して次回も使う。
 */
export type LapsOption = 5 | 10 | 20;

export type WeatherOption = 'sunny' | 'rain' | 'random';
/** 馬場状態（auto = 天候から抽選。良・稍重は晴れ、重・不良は雨になる） */
export type GoingOption = 'auto' | Going;
/** 練習走行のライバル（none = 単独、few = 3 頭、full = 設定の頭数） */
export type PracticeRivals = 'none' | 'few' | 'full';

export interface RaceSettings {
  course: string;
  laps: LapsOption;
  qualifying: boolean;
  /** 単発レースの天候（random = コースごとの雨の降りやすさで抽選） */
  weather: WeatherOption;
  /** 出走頭数（12 / 16） */
  fieldSize: 12 | 16;
  /** シンプルレースで操作する馬（出走表の番号） */
  player: number;
  /** 馬場状態 */
  going: GoingOption;
  /** 練習走行（1 周フリー走行）のライバルの有無 */
  practiceRivals: PracticeRivals;
}

const KEY = 'formula-derby-settings';
const DEFAULTS: RaceSettings = { course: 'kyoto-outer', laps: 5, qualifying: false, weather: 'sunny', fieldSize: 12, player: 1, going: 'auto', practiceRivals: 'none' };

export function loadSettings(): RaceSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const v = JSON.parse(raw) as Partial<RaceSettings>;
    return {
      course: typeof v.course === 'string' ? v.course : DEFAULTS.course,
      laps: v.laps === 20 ? 20 : v.laps === 10 ? 10 : 5,
      qualifying: v.qualifying === true,
      weather: v.weather === 'rain' || v.weather === 'random' ? v.weather : 'sunny',
      fieldSize: v.fieldSize === 16 ? 16 : 12,
      player: typeof v.player === 'number' && v.player >= 1 && v.player <= 16 ? Math.round(v.player) : 1,
      going: isGoing(v.going) ? v.going : 'auto',
      practiceRivals: v.practiceRivals === 'few' || v.practiceRivals === 'full' ? v.practiceRivals : 'none',
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: RaceSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // 保存できなくても動作には影響しない
  }
}
