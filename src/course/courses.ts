import { BAKU, INTERLAGOS, MONACO, SPA } from './circuits';
import { KAWASAKI, KYOTO_OUTER, MOONEE_VALLEY, NAKAYAMA, TOKYO } from './racecourses';
import { IWAKURA } from './originals';
import type { CourseDefinition } from './types';

/**
 * 全 10 コース。この順がシリーズ戦の開催順（競馬場と F1 サーキットを交互に）。
 * タイトルのコース選択もこの順に並ぶ。準備中のコース（LOCKED_COURSE_IDS）は選べず、シリーズ戦にも入らない
 */
export const COURSES: readonly CourseDefinition[] = [
  KYOTO_OUTER,
  INTERLAGOS,
  NAKAYAMA,
  MONACO,
  TOKYO,
  SPA,
  KAWASAKI,
  BAKU,
  MOONEE_VALLEY,
  // 準備中だったメキシコの枠に、オリジナルコースの岩倉（メキシコの定義は circuits.ts に残してある）
  IWAKURA,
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
