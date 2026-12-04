import { bracketColor, bracketOf } from '../data/brackets';
import { CONSTRUCTORS } from '../data/roster';
import type { Race, RaceResultRow } from '../race/Race';
import { marginText } from './Commentary';
import { signedYen, yen, type Bet, type BetReport } from '../betting/bank';
import { pointsBreakdown, racePoints, type RacePoints } from '../race/points';

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function fmtTime(sec: number | null): string {
  if (sec === null) return '—';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/**
 * レース後の詳細リザルト。
 *  - 左：確定掲示板（上位 5 頭の着順・馬番・着差）
 *  - 右：F1 リザルト風の全馬の成績一覧
 *  - 下：ゴール前リプレイ／同じ条件で再レース／タイトルへ
 */
export class ResultScreen {
  private readonly el = document.getElementById('result-screen')!;
  private readonly board = document.getElementById('result-board')!;
  private readonly table = document.getElementById('result-table')!;
  private readonly replayBtn = document.getElementById('result-replay') as HTMLButtonElement;

  onReplay?: () => void;
  onRetry?: () => void;
  onTitle?: () => void;
  onSeries?: () => void;

  private readonly retryBtn = document.getElementById('result-retry') as HTMLButtonElement;
  private readonly seriesBtn = document.getElementById('result-series') as HTMLButtonElement;
  private readonly titleBtn = document.getElementById('result-title') as HTMLButtonElement;

  /** シリーズ戦中は「同じ条件で再レース」を出さず、「シリーズ順位へ」を出す */
  setSeries(on: boolean) {
    this.retryBtn.style.display = on ? 'none' : '';
    this.seriesBtn.style.display = on ? '' : 'none';
    this.titleBtn.textContent = on ? 'タイトルへ（シリーズは保存）' : 'タイトルへ戻る';
  }

  constructor() {
    this.seriesBtn.addEventListener('click', () => this.onSeries?.());
    this.setSeries(false);
    this.replayBtn.addEventListener('click', () => this.onReplay?.());
    document.getElementById('result-retry')!.addEventListener('click', () => this.onRetry?.());
    document.getElementById('result-title')!.addEventListener('click', () => this.onTitle?.());
  }

  /**
   * ベッティング結果（収支レポート）。賭けていなければ空にする。
   * まだ精算していない（レースが終わっていない）時は、買い目を「未確定」として出す
   */
  showBets(report: BetReport | null, balance: number, n: number, unsettled: readonly Bet[] = []) {
    const el = document.getElementById('result-bets')!;
    const label = (p: number | 'DNF') => (p === 'DNF' ? 'DNF' : p === n ? `${p}着（最下位）` : `${p}着`);
    const horse = (b: Bet) => `${b.postNumber}番 ${esc(b.horseName)}${b.own ? ' <span class="you">YOU</span>' : ''}`;
    const tableHead = '<thead><tr><th class="l">馬</th><th>予想着順</th><th>実際の着順<br><small>（確定）</small></th><th>オッズ</th><th>賭け金</th><th>結果</th><th>払戻金</th></tr></thead>';
    if (!report || report.bets.length === 0) {
      if (unsettled.length === 0) {
        el.innerHTML = '';
        return;
      }
      const stake = unsettled.reduce((a, b) => a + b.stake, 0);
      const rows = unsettled
        .map((b) => `<tr><td class="l">${horse(b)}</td><td>${label(b.pick)}</td><td>—</td><td>${b.odds.toFixed(1)}</td><td>${yen(b.stake)}</td><td>未確定</td><td>—</td></tr>`)
        .join('');
      el.innerHTML = `
        <div class="bets-head"><b class="title">ベッティング（未確定）</b><span>賭け金 ${yen(stake)}</span><span>全馬のゴール後に精算します</span>
          <span>所持金 <b>${yen(balance)}</b></span></div>
        <table>${tableHead}<tbody>${rows}</tbody></table>`;
      return;
    }
    const rows = report.bets
      .map(
        (b) => `<tr class="${b.hit ? 'hit' : ''}"><td class="l">${horse(b)}</td><td>${label(b.pick)}</td><td>${label(b.actual)}</td>
          <td>${b.odds.toFixed(1)}</td><td>${yen(b.stake)}</td><td>${b.hit ? '<span class="hitmark">的中</span>' : 'ハズレ'}</td><td>${b.hit ? yen(b.payout) : '—'}</td></tr>`,
      )
      .join('');
    const cls = report.profit > 0 ? 'pos' : report.profit < 0 ? 'neg' : '';
    el.innerHTML = `
      <div class="bets-head"><b class="title">ベッティング結果（収支レポート）</b>
        <span>賭け金 ${yen(report.totalStake)} ・ 払戻 ${yen(report.totalPayout)}</span>
        <span>今回の収支 <span class="profit ${cls}">${signedYen(report.profit)}</span></span>
        <span>所持金 <b>${yen(balance)}</b></span></div>
      <table>${tableHead}<tbody>${rows}</tbody></table>`;
  }

  get visible(): boolean {
    return this.el.classList.contains('show');
  }

  hide() {
    this.el.classList.remove('show');
  }

  show(race: Race) {
    const rows = race.results();
    const n = race.horses.length;
    const finished = rows.filter((r) => r.status === 'FINISHED');
    const topTime = finished[0]?.time ?? null;

    // --- 確定掲示板（上位 5 頭）---
    const boardRows = finished.slice(0, 5).map((r, i) => {
      const prev = finished[i - 1];
      const margin = prev && r.time !== null && prev.time !== null ? marginText(r.time - prev.time) : '';
      return `<div class="b-row"><span class="b-pos">${r.position}</span><span class="b-num">${r.postNumber}</span><span class="b-margin">${margin}</span></div>`;
    });
    this.board.innerHTML = `
      <div class="b-head"><span class="b-lamp">確定</span><span class="b-title">${esc(race.track.def.shortName)} ${race.laps}周 ${race.weather === 'rain' ? '重' : '良'}</span></div>
      ${boardRows.join('')}
      <div class="b-foot">タイム ${fmtTime(topTime)}</div>`;

    // --- 成績一覧 ---
    // 「ペナルティなし（実際にゴール板を通過したタイム・順）」と「ペナルティ加算後（確定）」を並べて出す
    const crossed = rows.filter((r) => r.rawTime !== null);
    const rawTop = crossed.length ? Math.min(...crossed.map((r) => r.rawTime!)) : null;
    const head = `<tr>
      <th rowspan="2">着<br><small>確定</small></th><th rowspan="2">枠</th><th rowspan="2">番</th><th rowspan="2" class="l">馬名 / 騎手</th><th rowspan="2" class="l">コンストラクター</th>
      <th colspan="2" class="grp raw">ペナルティなし（走破）</th><th rowspan="2" class="grp pen">ペナルティ<br><small>加算 / 内訳</small></th><th colspan="2" class="grp fin">ペナルティ加算後（確定）</th>
      <th rowspan="2">オッズ</th><th rowspan="2">ファステストラップ</th><th rowspan="2">追抜</th><th rowspan="2">ピット</th><th rowspan="2" class="pts">獲得pt</th></tr>
      <tr><th class="raw">タイム<br><small>（純粋着順）</small></th><th class="raw">着差</th><th class="fin">タイム</th><th class="fin">着差</th></tr>`;
    // F1 方式のポイント（着順 + ファステストラップ +1 + オーバーテイク最多 +1）
    const pts = racePoints(race);
    const ptsOf = (post: number) => pts.get(race.horses.find((h) => h.postNumber === post)!)!;
    const body = rows.map((r) => this.row(r, n, topTime, rawTop, race.phase === 'finished' ? ptsOf(r.postNumber) : null)).join('');
    this.table.innerHTML = `${this.changeSummary(finished)}<table><thead>${head}</thead><tbody>${body}</tbody></table>
      <div class="pen-note">ペナルティ：接触は k 回目に +0.1×k 秒、ムチ超過（1 周 5 回目以降）は 1 回 +0.5 秒。ゴール後にタイムへ加算し、確定の着順を決めます。<br>
        ※ ピット消化：ピットで止まって消化したペナルティ（停止した時間は走破タイムに含まれ、ゴール後には加算しません）</div>`;

    this.replayBtn.disabled = !race.replay.available;
    this.replayBtn.title = race.replay.available ? '' : 'ゴール前の記録がありません';
    this.el.classList.add('show');
  }

  /** ペナルティで着順が変わった馬の一覧（なければ「変動なし」） */
  private changeSummary(finished: RaceResultRow[]): string {
    const changed = finished.filter((r) => r.rawPosition !== null && r.position !== null && r.rawPosition !== r.position);
    const penalized = finished.filter((r) => r.penaltySeconds > 0).length;
    if (changed.length === 0) {
      return `<div class="pen-summary">ペナルティによる着順の変動：<b>なし</b>${penalized ? `（${penalized}頭がタイム加算）` : ''}</div>`;
    }
    const items = changed
      .sort((a, b) => a.rawPosition! - b.rawPosition!)
      .map((r) => {
        const down = r.position! > r.rawPosition!;
        return `<span class="${down ? 'down' : 'up'}">${r.postNumber}番 ${esc(r.horseName)} ${r.rawPosition}着→<b>${r.position}着</b>${
          r.penaltySeconds > 0 ? `（+${r.penaltySeconds.toFixed(1)}s）` : ''
        }</span>`;
      })
      .join('');
    return `<div class="pen-summary">ペナルティによる着順の変動：${items}</div>`;
  }

  /** ペナルティの欄：ゴール後に加算した秒数と、科された内訳（接触・ムチ超過・STOP & GO 未消化・ピット消化） */
  private penaltyCell(r: RaceResultRow): string {
    const log = r.penaltyLog;
    const parts: string[] = [];
    if (log.contactCount > 0) parts.push(`接触×${log.contactCount} +${log.contact.toFixed(1)}`);
    if (log.whipCount > 0) parts.push(`ムチ超過×${log.whipCount} +${log.whip.toFixed(1)}`);
    if (log.stopGoCount > 0) parts.push(`S&amp;G未消化 +${log.stopGo.toFixed(1)}`);
    const lines = parts.length ? [parts.join(' / ')] : [];
    if (r.penaltyServed > 0) lines.push(`ピット消化 ${r.penaltyServed.toFixed(1)}s※`);
    const added = r.penaltySeconds > 0 ? `<b>+${r.penaltySeconds.toFixed(1)}s</b>` : '—';
    return `${added}${lines.length ? `<br><small>${lines.join('<br>')}</small>` : ''}`;
  }

  private row(r: RaceResultRow, fieldSize: number, topTime: number | null, rawTop: number | null, p: RacePoints | null): string {
    const team = CONSTRUCTORS.find((c) => c.id === r.constructorId)!;
    const bracket = bracketColor(r.postNumber, fieldSize);
    // 着順の横に、ペナルティなしの着順からの変動（▼ 下がった / ▲ 上がった）
    let move = '';
    if (r.status === 'FINISHED' && r.rawPosition !== null && r.position !== null && r.rawPosition !== r.position) {
      const d = r.position - r.rawPosition;
      move = d > 0 ? `<span class="move down" title="ペナルティで ${d} つ後退">▼${d}</span>` : `<span class="move up" title="他馬のペナルティで ${-d} つ繰り上がり">▲${-d}</span>`;
    }
    const pos = r.status === 'DNF' ? '<span class="dnf">DNF</span>' : r.status === 'RUNNING' ? `(${r.position})` : `${r.position}${move}`;
    const gapOf = (t: number | null, top: number | null) => (t === null || top === null ? '—' : t === top ? '—' : `+${(t - top).toFixed(2)}`);
    const dnf = 'DNF<br><small>落馬・PIT RETURN</small>';
    const rawTime = r.rawTime === null ? '—' : `${fmtTime(r.rawTime)}${r.rawPosition !== null ? `<br><small>（${r.rawPosition}着）</small>` : ''}`;
    const fl = r.fastestLap === null ? '—' : `${fmtTime(r.fastestLap)} <small>(${r.fastestLapNumber}周)</small>`;
    const cls = [r.position === 1 && r.status === 'FINISHED' ? 'winner' : '', r.status === 'DNF' ? 'retired' : ''].join(' ');
    const hasPen = r.penaltySeconds > 0 || r.penaltyServed > 0 || r.penaltyLog.contactCount + r.penaltyLog.whipCount + r.penaltyLog.stopGoCount > 0;
    return `<tr class="${cls}">
      <td class="pos">${pos}</td>
      <td><span class="bk" style="background:${bracket.bg};color:${bracket.fg}">${bracketOf(r.postNumber, fieldSize)}</span></td>
      <td class="num">${r.postNumber}</td>
      <td class="l"><b>${esc(r.horseName)}</b><br><small>${esc(r.jockeyName)}</small></td>
      <td class="l"><span class="team" style="background:${hex(team.color)}"></span>${esc(team.name)}</td>
      <td class="t raw">${r.status === 'DNF' ? dnf : rawTime}</td>
      <td class="t raw">${r.status === 'DNF' ? '—' : gapOf(r.rawTime, rawTop)}</td>
      <td class="t pen-cell ${r.penaltySeconds > 0 ? 'pen' : ''}">${hasPen ? this.penaltyCell(r) : '—'}</td>
      <td class="t fin">${r.status === 'DNF' ? 'DNF' : fmtTime(r.time)}</td>
      <td class="t fin">${r.status === 'DNF' ? '—' : gapOf(r.time, topTime)}</td>
      <td class="t">${r.odds.toFixed(1)}<br><small>${r.popularity}人気</small></td>
      <td class="t ${r.isFastestLap ? 'fastest' : ''}">${fl}</td>
      <td class="t">${r.overtakes}</td>
      <td class="t">${r.pitStops}</td>
      <td class="t pts">${p && p.total > 0 ? `<b>${p.total}</b>${p.fastestLap || p.mostOvertakes ? `<br><small>${pointsBreakdown(p)}</small>` : ''}` : '—'}</td>
    </tr>`;
  }
}

