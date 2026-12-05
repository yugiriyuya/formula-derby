/**
 * 競馬新聞風の予想印（◎ 本命・○ 対抗・▲ 単穴・△ 連下・☆ 穴／注目）。
 *
 * 毎レース、各馬の
 *  - 基礎能力（能力値・脚質とコースの相性から見た実力。馬場適性・体調ぶんは除く）
 *  - 今日の馬場適性（路面・馬場状態に対する適性）
 *  - パドックの体調
 *  - オッズ（人気 = 事前シミュレーションを混ぜた単勝の確率）
 * を総合して印を打ち、短評と根拠を付ける。重み付けの違う 3 人の予想家（本紙・データ班・パドック班）が
 * それぞれ印を打つので、新聞の印の欄のように見比べられる。レース結果やオッズには影響しない（表示だけ）。
 */
import type { OddsMatrix } from './odds';
import { fitRating, ODDS_SHAPE } from './odds';
import type { RaceHorse } from '../race/RaceHorse';
import { formInfo, goingInfo, rankOfScore, type AptRank, type Going } from '../data/aptitude';

export type Mark = '◎' | '○' | '▲' | '△' | '☆';
export const MARK_INFO: Record<Mark, { label: string; cls: string }> = {
  '◎': { label: '本命', cls: 'mk-hon' },
  '○': { label: '対抗', cls: 'mk-tai' },
  '▲': { label: '単穴', cls: 'mk-tan' },
  '△': { label: '連下', cls: 'mk-ren' },
  '☆': { label: '穴・注目', cls: 'mk-ana' },
};

/** 予想家ごとの重み（z = 出走馬の中での偏差。apt・form は -1〜1） */
export const TIPSTERS = [
  { id: 'main', name: '本紙', ability: 0.9, market: 0.8, apt: 0.7, form: 0.5 },
  { id: 'data', name: 'データ班', ability: 1.2, market: 1.0, apt: 0.3, form: 0.2 },
  { id: 'paddock', name: 'パドック班', ability: 0.6, market: 0.4, apt: 0.9, form: 1.0 },
] as const;
export type TipsterId = (typeof TIPSTERS)[number]['id'];

export interface HorseForecast {
  horse: RaceHorse;
  /** 予想家ごとの印（無印は null） */
  marks: Record<TipsterId, Mark | null>;
  /** 本紙の総合評価の順位（1〜） */
  rank: number;
  /** 基礎能力の順位（1〜） */
  abilityRank: number;
  /** 今日の馬場への適性 */
  today: AptRank;
  /** 短評（見出し）と根拠のタグ */
  comment: string;
  reasons: { text: string; good: boolean }[];
}

export interface Forecast {
  /** 馬番順 */
  horses: HorseForecast[];
  /** 本紙の結論（◎→○→▲→△→☆ の順） */
  picks: HorseForecast[];
}

export interface ForecastGround {
  surface: 'turf' | 'dirt';
  going: Going;
}

const zScores = (v: number[]) => {
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) || 1;
  return v.map((x) => (x - mean) / sd);
};

/** △ を打つ頭数（12 頭なら 2 頭、16 頭なら 3 頭） */
const renkaCount = (n: number) => (n >= 14 ? 3 : n >= 8 ? 2 : 1);

export function computeForecast(m: OddsMatrix, ground: ForecastGround): Forecast {
  const horses = m.horses;
  const n = horses.length;
  const wet = goingInfo(ground.going).wet;
  // 基礎能力：オッズの元の実力から、馬場適性・体調ぶんを引いたもの
  const ability = horses.map((h, i) => m.ratings[i] * ODDS_SHAPE.temperature - fitRating(h));
  const zAbility = zScores(ability);
  // 人気：単勝の確率（対数で、本命と大穴の差を見やすく）
  const zMarket = zScores(horses.map((_, i) => Math.log(Math.max(1e-4, m.probs[i][0]))));
  const apt = horses.map((h) => h.fit.score);
  const form = horses.map((h) => h.form / 2);

  const abilityOrder = [...horses.keys()].sort((a, b) => ability[b] - ability[a]);
  const abilityRank = new Array<number>(n);
  abilityOrder.forEach((i, k) => (abilityRank[i] = k + 1));

  const marks = horses.map(() => ({ main: null, data: null, paddock: null }) as Record<TipsterId, Mark | null>);
  let mainOrder: number[] = [];
  for (const t of TIPSTERS) {
    const score = horses.map((_, i) => t.ability * zAbility[i] + t.market * zMarket[i] + t.apt * apt[i] + t.form * form[i]);
    const order = [...horses.keys()].sort((a, b) => score[b] - score[a] || horses[a].postNumber - horses[b].postNumber);
    if (t.id === 'main') mainOrder = order;
    const seq: Mark[] = ['◎', '○', '▲', ...Array<Mark>(renkaCount(n)).fill('△')];
    order.slice(0, Math.min(seq.length, n)).forEach((i, k) => (marks[i][t.id] = seq[k]));
    // ☆：印の付いていない人気薄（6 番人気以下）から、今日の馬場が得意か体調の良い馬を 1 頭
    let best = -1;
    let bestValue = 0.45;
    horses.forEach((h, i) => {
      if (marks[i][t.id] || h.popularity < 6) return;
      const value = apt[i] * (0.6 + t.apt * 0.5) + form[i] * (0.4 + t.form * 0.5) + zAbility[i] * 0.25 + (h.popularity - 6) * 0.02;
      if (value > bestValue) {
        bestValue = value;
        best = i;
      }
    });
    if (best >= 0) marks[best][t.id] = '☆';
  }
  const rank = new Array<number>(n);
  mainOrder.forEach((i, k) => (rank[i] = k + 1));

  const list: HorseForecast[] = horses.map((h, i) => {
    const today = rankOfScore(h.fit.score);
    const aptitude = h.entry.horse.aptitude;
    const fi = formInfo(h.form);
    const reasons: { text: string; good: boolean }[] = [];
    reasons.push({ text: `能力${abilityRank[i]}位`, good: abilityRank[i] <= Math.ceil(n / 4) });
    reasons.push({ text: `適性${today}`, good: today === 'S' || today === 'A' });
    reasons.push({ text: `${fi.mark}${fi.label}`, good: h.form >= 1 });
    reasons.push({ text: `${h.popularity}番人気`, good: h.popularity <= 3 });

    const wetAce = wet >= 0.35 && (aptitude.wet === 'S' || aptitude.wet === 'A');
    const dirtAce = ground.surface === 'dirt' && aptitude.dirt === 'S';
    const speedAce = ground.surface === 'turf' && wet === 0 && aptitude.turf === 'S';
    // 長所と不安材料（短評の材料）
    const strengths: string[] = [];
    if (abilityRank[i] === 1) strengths.push('地力は出走馬中No.1');
    else if (abilityRank[i] <= 3) strengths.push('地力上位');
    if (wetAce && wet >= 0.7) strengths.push('道悪巧者');
    else if (dirtAce) strengths.push('ダートは得意中の得意');
    else if (speedAce) strengths.push('高速馬場は大歓迎');
    else if (today === 'S' || today === 'A') strengths.push(`今日の馬場は適性${today}`);
    if (h.form === 2) strengths.push('パドック絶好調');
    else if (h.form === 1) strengths.push('気配良好');
    if (h.popularity === 1) strengths.push('ファンの支持も厚い');
    const worries: string[] = [];
    if (today === 'C' || today === 'D') worries.push('馬場適性');
    if (h.form <= -1) worries.push('パドックの気配');
    if (abilityRank[i] > n - 3) worries.push('能力面');
    const s1 = strengths[0] ?? '大崩れはなさそう';
    const s2 = strengths[1];

    const mark = marks[i].main;
    let comment: string;
    switch (mark) {
      case '◎':
        if ((today === 'S' || today === 'A') && h.form >= 1) comment = `適性${today}＆${fi.label}で軸不動`;
        else if (worries.length) comment = `${worries[0]}に不安残るも、${s1}で押し切る`;
        else if (h.popularity === 1) comment = `${s1}。1番人気も納得の本命`;
        else comment = `${s1}${s2 ? `・${s2}` : ''}、ここは主役`;
        break;
      case '○':
        comment = worries.length ? `${worries[0]}が唯一の不安、逆転候補の筆頭` : `${s1}、本命を脅かす逆転候補`;
        break;
      case '▲':
        comment = `${s1}${s2 ? `＆${s2}` : ''}、展開ひとつで頂点も`;
        break;
      case '△':
        comment = worries.length ? `${worries[0]}に課題も、ヒモには押さえたい` : `${s1}、連下なら押さえ必須`;
        break;
      case '☆':
        if (wetAce && wet >= 0.35) comment = '道悪なら一発ある穴馬';
        else if (dirtAce) comment = 'ダート巧者、人気薄なら狙い目';
        else if (h.form === 2) comment = `パドック絶好調、${h.popularity}番人気なら妙味たっぷり`;
        else comment = `人気の盲点、${s1}`;
        break;
      default:
        comment = worries.length ? `${worries.join('・')}に不安、今回は様子見` : `${s1}だが、今回は見送り`;
    }
    return { horse: h, marks: marks[i], rank: rank[i], abilityRank: abilityRank[i], today, comment, reasons };
  });

  const order: Mark[] = ['◎', '○', '▲', '△', '☆'];
  const picks = list
    .filter((f) => f.marks.main)
    .sort((a, b) => order.indexOf(a.marks.main!) - order.indexOf(b.marks.main!) || a.rank - b.rank);
  return { horses: list, picks };
}

/** 印の小さな表示（オッズ表・パドックの馬名の前） */
export function markBadge(f: HorseForecast | undefined, tipster: TipsterId = 'main'): string {
  const mark = f?.marks[tipster];
  if (!mark) return '<span class="np-mark none"></span>';
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<span class="np-mark ${MARK_INFO[mark].cls}" title="${MARK_INFO[mark].label}：${esc(f!.comment)}">${mark}</span>`;
}
