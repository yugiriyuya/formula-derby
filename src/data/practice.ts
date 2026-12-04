import { ENTRIES, fieldEntries, type EntryData } from './roster';
import type { PracticeRivals } from './settings';

/**
 * 練習走行（1 周フリー走行）の設定：使う馬（出走表の番号）とライバルの有無。
 * 頭数が変わるとワールド（ゲート・ピットボックス）を作り直すので、読み込み直して始める（sessionStorage で渡す）
 */
export interface PracticeConfig {
  horse: number;
  rivals: PracticeRivals;
  /** full のときの頭数（設定の頭数。使う馬が 13 番以降なら 16） */
  fieldSize: 12 | 16;
}

export const PRACTICE_RIVALS: { id: PracticeRivals; label: string; note: string }[] = [
  { id: 'none', label: '単独', note: 'ライン取り・ピットインを自分のペースで' },
  { id: 'few', label: '少頭数（4頭）', note: 'ライバル 3 頭と軽く併せる' },
  { id: 'full', label: 'フルゲート', note: '設定の頭数で本番さながら' },
];

/** 練習走行の出走表（使う馬は必ず入る） */
export function practiceEntries(c: PracticeConfig): EntryData[] {
  const me = ENTRIES.find((e) => e.number === c.horse) ?? ENTRIES[0];
  if (c.rivals === 'none') return [me];
  if (c.rivals === 'few') {
    // 自分の馬の番号に近い順に 3 頭（出走表の番号順に並べる）
    const others = ENTRIES.filter((e) => e !== me)
      .sort((a, b) => Math.abs(a.number - me.number) - Math.abs(b.number - me.number))
      .slice(0, 3);
    return [me, ...others].sort((a, b) => a.number - b.number);
  }
  return fieldEntries(me.number > c.fieldSize ? 16 : c.fieldSize);
}

/** 同じ出走表か（読み込み直しが必要かの判定） */
export const sameEntries = (a: readonly EntryData[], b: readonly EntryData[]) => a.length === b.length && a.every((e, i) => e.id === b[i].id);

/** 練習走行の自己ベスト（コース × 馬ごと。ブラウザに保存） */
const BEST_KEY = 'formula-derby-practice-best';
export function loadPracticeBest(course: string, entryId: string): number | null {
  try {
    const v = (JSON.parse(localStorage.getItem(BEST_KEY) ?? '{}') as Record<string, number>)[`${course}:${entryId}`];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}
export function savePracticeBest(course: string, entryId: string, time: number) {
  try {
    const all = JSON.parse(localStorage.getItem(BEST_KEY) ?? '{}') as Record<string, number>;
    all[`${course}:${entryId}`] = time;
    localStorage.setItem(BEST_KEY, JSON.stringify(all));
  } catch {
    // 保存できなくても練習は続けられる
  }
}
