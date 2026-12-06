import { BAKU, INTERLAGOS, MONACO, SPA } from './circuits';
import { KAWASAKI, KYOTO_OUTER, MOONEE_VALLEY, NAKAYAMA, TOKYO } from './racecourses';
import { IWAKURA } from './originals';
import type { CourseDefinition } from './types';

/**
 * 全 10 コース。コース選択（1 段 5 コース）とシリーズ戦の開催順もこの順。
 * 遊べる 7 コースを前に詰めて並べ（上段：京都〜スパ、下段の左から川崎・岩倉）、準備中のコース（LOCKED_COURSE_IDS。「？？」）はその後ろにまとめる。
 * 準備中のコースは選べず、シリーズ戦にも入らない（シリーズ戦の開催順は今までと同じ）
 */
export const COURSES: readonly CourseDefinition[] = [
  KYOTO_OUTER,
  INTERLAGOS,
  MONACO,
  TOKYO,
  SPA,
  KAWASAKI,
  // 準備中だったメキシコの枠に、オリジナルコースの岩倉（特別コース。メキシコの定義は circuits.ts に残してある）
  IWAKURA,
  // ここから準備中（「？？」）
  NAKAYAMA,
  BAKU,
  MOONEE_VALLEY,
];

/**
 * 準備中（景観・施設が未整備）のコース。選択画面では「？？」「COMING SOON」で選べず、シリーズ戦にも入らない。
 * コースの定義と id はそのまま残す（作り込みが済んだらここから外せば戻る）
 */
export const LOCKED_COURSE_IDS: ReadonlySet<string> = new Set(['nakayama', 'baku', 'moonee-valley', 'mexico']);

export const isCourseLocked = (id: string) => LOCKED_COURSE_IDS.has(id);

/** 選べる（遊べる）コース。シリーズ戦の開催順もこの順 */
export const PLAYABLE_COURSES: readonly CourseDefinition[] = COURSES.filter((c) => !isCourseLocked(c.id));

/** id のコース。見つからない・準備中のコースは京都（保存された設定や URL で準備中のコースが指定されていても遊べるコースにする） */
export function courseById(id: string | null | undefined): CourseDefinition {
  const c = COURSES.find((x) => x.id === id);
  return c && !isCourseLocked(c.id) ? c : KYOTO_OUTER;
}
