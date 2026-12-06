import { signedYen, yen, type Bankroll, type Bet } from '../betting/bank';
import type { OddsMatrix } from '../betting/odds';
import { bracketColor } from '../data/brackets';
import { constructorOf } from '../data/roster';
import type { RaceHorse } from '../race/RaceHorse';
import { APT_KINDS, formInfo, goingInfo, rankOfScore, type AptKind, type Going } from '../data/aptitude';
import { computeForecast, MARK_INFO, markBadge, TIPSTERS, type Forecast, type HorseForecast } from '../betting/forecast';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
const pickLabel = (pick: number | 'DNF', n: number) => (pick === 'DNF' ? 'DNF' : pick === n ? `${pick}着（最下位）` : `${pick}着`);

/** 今日の馬場（コースの路面・馬場状態）。パドックで「今日効く適性」を強調する */
export interface BetGround {
  surface: 'turf' | 'dirt';
  going: Going;
}

/** 今日の馬場で効く適性（ダートならダート、芝の良馬場ならスピード芝、湿っていれば道悪も） */
export function activeAptitudes(g: BetGround): AptKind[] {
  const w = goingInfo(g.going).wet;
  if (g.surface === 'dirt') return w > 0.5 ? ['dirt', 'wet'] : ['dirt'];
  if (w === 0) return ['turf'];
  return w >= 0.5 ? ['wet'] : ['turf', 'wet'];
}

/** 体調・今日の馬場適性の小さな印（オッズ表の馬名の横・パドック） */
export function formBadge(h: RaceHorse): string {
  const f = formInfo(h.form);
  return `<span class="form-badge f${h.form + 2}" title="体調：${f.label}（${esc(h.formComment)}）">${f.mark}${f.label}</span>`;
}
export function todayRankBadge(h: RaceHorse): string {
  const r = rankOfScore(h.fit.score);
  return `<span class="apt-badge r${r}" title="今日の馬場への適性">${r}</span>`;
}

type BetTab = 'odds' | 'paddock' | 'forecast';

/** 金額ボタン（円） */
const STAKES = [10_000, 50_000, 100_000];

/**
 * レース前のベッティング（投票）画面。ブックメーカー式の「全頭 × 着順（1 着〜最下位）＋ DNF」のオッズ表。
 *  - セルをクリック → 金額を選んで「買い目に追加」（複数点買い。同じセルは金額を足す）
 *  - 自分が操作する馬の DNF は買えない（八百長防止）
 *  - 「ベット確定してレース開始」で合計を所持金から引いてスタート。「スキップして出走」は賭けずにスタート
 */
export class BettingScreen {
  private readonly el = document.getElementById('bet-screen')!;
  private readonly matrixEl = document.getElementById('bet-matrix')!;
  private readonly slipEl = document.getElementById('bet-slip')!;
  private readonly selEl = document.getElementById('bet-selection')!;
  private readonly confirmBtn = document.getElementById('bet-confirm') as HTMLButtonElement;
  private matrix: OddsMatrix | null = null;
  private player: RaceHorse | null = null;
  private bets: Bet[] = [];
  private selected: { row: number; col: number } | null = null;
  private stake = STAKES[0];
  /** 事前シミュレーション（試走）でオッズを計算している間は買えない */
  private pending = false;
  private pendingDone = -1;
  private readonly statusEl = document.getElementById('bet-status')!;
  private readonly paddockEl = document.getElementById('bet-paddock')!;
  private ground: BetGround = { surface: 'turf', going: 'ryo' };
  private tab: BetTab = 'odds';
  private readonly forecastEl = document.getElementById('bet-forecast')!;
  /** 競馬新聞風の予想印（オッズが変わるたびに付け直す） */
  private forecast: Forecast | null = null;

  onConfirm?: (bets: Bet[]) => void;
  onSkip?: () => void;

  constructor(private readonly bank: Bankroll) {
    this.confirmBtn.addEventListener('click', () => {
      const total = this.total();
      if (this.pending || total <= 0 || total > this.bank.balance) return;
      this.hide();
      this.onConfirm?.(this.bets.map((b) => ({ ...b })));
    });
    document.getElementById('bet-skip')!.addEventListener('click', () => {
      this.hide();
      this.onSkip?.();
    });
    document.getElementById('bet-refinance')!.addEventListener('click', () => {
      if (!confirm('所持金を ¥1,000,000 にリセット（再融資）しますか？')) return;
      this.bank.reset();
      this.renderSlip();
    });
    this.matrixEl.addEventListener('click', (e) => {
      const td = (e.target as HTMLElement).closest('td[data-row]') as HTMLElement | null;
      if (!td || td.classList.contains('locked') || this.pending) return;
      this.selected = { row: Number(td.dataset.row), col: Number(td.dataset.col) };
      this.matrixEl.querySelectorAll('td.sel').forEach((c) => c.classList.remove('sel'));
      td.classList.add('sel');
      this.renderSelection();
    });
    this.selEl.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
      if (!b) return;
      if (b.dataset.stake) {
        this.stake = Number(b.dataset.stake);
        this.renderSelection();
      } else if (b.id === 'bet-add') this.addSelected();
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-bet-tab]').forEach((b) =>
      b.addEventListener('click', () => this.setTab(b.dataset.betTab as BetTab)),
    );
    this.slipEl.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button[data-remove]') as HTMLButtonElement | null;
      if (!b) return;
      this.bets.splice(Number(b.dataset.remove), 1);
      this.renderSlip();
    });
  }

  get visible(): boolean {
    return this.el.classList.contains('show');
  }

  hide() {
    this.el.classList.remove('show');
    document.body.classList.remove('betting');
  }

  /** オッズ表 ⇔ パドック（各馬の当日の体調・馬場適性）⇔ 予想印 の切り替え。買い目リストはどれでもそのまま */
  private setTab(tab: BetTab) {
    this.tab = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-bet-tab]').forEach((b) => b.classList.toggle('active', b.dataset.betTab === tab));
    this.el.classList.toggle('paddock-tab', tab === 'paddock');
    this.el.classList.toggle('forecast-tab', tab === 'forecast');
    if (tab === 'paddock') this.renderPaddock();
    if (tab === 'forecast') this.renderForecast();
  }

  /** 予想印を付け直す（オッズ・人気が変わった時） */
  private refreshForecast() {
    this.forecast = this.matrix ? computeForecast(this.matrix, this.ground) : null;
  }

  private forecastOf(h: RaceHorse): HorseForecast | undefined {
    return this.forecast?.horses.find((f) => f.horse === h);
  }

  /** 競馬新聞風の予想：本紙の結論（印の付いた馬の短評）と、3 人の予想家の印・根拠の一覧 */
  private renderForecast() {
    const m = this.matrix;
    const fc = this.forecast;
    if (!m || !fc) return;
    const name = (f: HorseForecast) =>
      `<b>${esc(f.horse.entry.horse.name)}</b>${f.horse === this.player ? '<span class="you">YOU</span>' : ''}`;
    const picks = fc.picks
      .map(
        (f) => `<li><span class="np-mark big ${MARK_INFO[f.marks.main!].cls}">${f.marks.main}</span>
          <span class="pk-label">${MARK_INFO[f.marks.main!].label}</span>
          <span class="pk-no">${f.horse.postNumber}</span>${name(f)}
          <span class="pk-cmt">「${esc(f.comment)}」</span></li>`,
      )
      .join('');
    const tipHead = TIPSTERS.map((t) => `<th class="tip">${t.name}</th>`).join('');
    const rows = fc.horses
      .map((f) => {
        const h = f.horse;
        const team = constructorOf(h.entry);
        const badge = bracketColor(h.postNumber, m.n);
        const tips = TIPSTERS.map((t) => `<td class="tip">${markBadge(f, t.id)}</td>`).join('');
        const reasons = f.reasons.map((r) => `<span class="rs ${r.good ? 'good' : ''}">${esc(r.text)}</span>`).join('');
        return `<tr class="${h === this.player ? 'me' : ''} ${f.marks.main ? 'marked' : ''}">
          <td class="no"><span class="post-badge" style="background:${badge.bg};color:${badge.fg}">${h.postNumber}</span></td>
          ${tips}
          <th class="hz"><span class="sw" style="background:${hex(team.color)}"></span>${name(f)}
            <small>${esc(team.name)}・${h.style.label}</small></th>
          <td class="odds">${h.odds.toFixed(1)}<small>${h.popularity}人気</small></td>
          <td class="cmt">${esc(f.comment)}</td>
          <td class="rsn">${reasons}</td>
        </tr>`;
      })
      .join('');
    this.forecastEl.innerHTML = `<div class="np-paper">
      <div class="np-head"><b>本紙の結論</b><span>${this.ground.surface === 'dirt' ? 'ダート' : '芝'}・${goingInfo(this.ground.going).label}馬場${this.pending ? '（オッズ算出中・暫定）' : ''}</span></div>
      <ul class="np-picks">${picks}</ul>
      <table><thead><tr><th>馬番</th>${tipHead}<th class="hz">馬名</th><th>単勝</th><th class="cmt">短評</th><th class="rsn">根拠</th></tr></thead>
        <tbody>${rows}</tbody></table>
      <div class="np-note">印：◎本命 ○対抗 ▲単穴 △連下 ☆穴・注目。基礎能力・今日の馬場適性・パドックの体調・オッズ（人気）を総合して毎レース自動で付けています。
        本紙は総合評価、データ班は能力と人気重視、パドック班は体調と馬場適性重視。予想は参考です（レースの結果には影響しません）。</div>
    </div>`;
  }

  /**
   * @param player シンプルレースで自分が操作する馬（その馬の DNF は買えない）。観戦モードは null
   * @param ground 今日のコースの路面と馬場状態（パドックで効く適性を強調する）
   */
  show(matrix: OddsMatrix, player: RaceHorse | null, title: string, ground?: BetGround) {
    this.matrix = matrix;
    this.player = player;
    if (ground) this.ground = ground;
    document.getElementById('bet-ground')!.innerHTML =
      `今日の馬場：<b>${this.ground.surface === 'dirt' ? 'ダート' : '芝'}・${goingInfo(this.ground.going).label}</b>　効く適性：${activeAptitudes(this.ground)
        .map((k) => APT_KINDS.find((x) => x.id === k)!.label)
        .join('・')}`;
    this.refreshForecast();
    this.setTab('odds');
    this.bets = [];
    this.selected = null;
    this.pending = false;
    this.pendingDone = -1;
    this.statusEl.innerHTML = '';
    this.matrixEl.classList.remove('pending');
    document.getElementById('bet-title')!.textContent = title;
    this.renderMatrix();
    this.renderSelection();
    this.renderSlip();
    this.el.classList.add('show');
    document.body.classList.add('betting');
  }

  /** 事前シミュレーション中：進み具合を出して、オッズ表のクリックと確定を止める */
  setPending(done: number, target: number) {
    if (this.pending && this.pendingDone === done) return;
    this.pendingDone = done;
    this.pending = true;
    this.matrixEl.classList.add('pending');
    const pct = Math.min(100, Math.round((done / target) * 100));
    this.statusEl.innerHTML = `<span class="spin"></span>オッズ算出中… 事前シミュレーション（実際のレース処理で試走）${done} / ${target} 回
      <span class="bar"><i style="width:${pct}%"></i></span>`;
    this.renderSlip();
  }

  /** 事前シミュレーションの結果を混ぜたオッズで表を描き直して、買えるようにする */
  updateOdds(matrix: OddsMatrix) {
    this.matrix = matrix;
    this.pending = false;
    this.selected = null;
    this.refreshForecast();
    this.matrixEl.classList.remove('pending');
    this.statusEl.innerHTML = `<span class="ok">オッズ確定</span>：能力評価 ＋ 事前シミュレーション ${matrix.trials} 回の着順から算出`;
    this.renderMatrix();
    this.renderSelection();
    this.renderSlip();
    if (this.tab === 'paddock') this.renderPaddock();
    if (this.tab === 'forecast') this.renderForecast();
  }

  /**
   * パドック：各馬の当日の体調（気配コメント）と馬場適性。今日の馬場で効く適性を強調し、
   * 人気薄（6 番人気以下）で今日の適性が A 以上・体調が好調以上の馬には「穴」の印
   */
  private renderPaddock() {
    const m = this.matrix;
    if (!m) return;
    const active = activeAptitudes(this.ground);
    const rows = m.horses
      .map((h) => {
        const team = constructorOf(h.entry);
        const badge = bracketColor(h.postNumber, m.n);
        const apt = h.entry.horse.aptitude;
        const today = rankOfScore(h.fit.score);
        const dark = h.popularity >= 6 && (today === 'S' || today === 'A') && h.form >= 1;
        const cells = APT_KINDS.map((k) => `<td class="apt ${active.includes(k.id) ? 'on' : ''}"><span class="apt-badge r${apt[k.id]}">${apt[k.id]}</span></td>`).join('');
        return `<tr class="${h === this.player ? 'me' : ''}">
          <td class="mk">${markBadge(this.forecastOf(h))}</td>
          <th class="hz"><span class="post-badge" style="background:${badge.bg};color:${badge.fg}">${h.postNumber}</span>
            <span class="sw" style="background:${hex(team.color)}"></span><b>${esc(h.entry.horse.name)}</b>${h === this.player ? '<span class="you">YOU</span>' : ''}
            <small>${esc(team.name)}（調整力${team.conditioning}）・${h.style.label}</small></th>
          <td class="form">${formBadge(h)}</td>
          <td class="cmt">${esc(h.formComment)}</td>
          ${cells}
          <td>${todayRankBadge(h)}</td>
          <td class="odds">${h.odds.toFixed(1)}<small>${h.popularity}人気</small></td>
          <td>${dark ? '<span class="dark-horse" title="人気薄だが今日の馬場が得意で体調も良い">穴</span>' : ''}</td>
        </tr>`;
      })
      .join('');
    const aptHead = APT_KINDS.map((k) => `<th class="${active.includes(k.id) ? 'on' : ''}">${k.label}</th>`).join('');
    this.paddockEl.innerHTML = `<table><thead><tr><th title="本紙の予想印">印</th><th class="hz">馬</th><th>体調</th><th class="cmt">パドック気配</th>${aptHead}<th>今日の<br>適性</th><th>単勝</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="paddock-note">体調は毎レース変わり、最高速・加速・スタミナの効率にわずかに影響します（絶好調 ◎ 〜 不調 ×）。所属コンストラクターの調整力が高いほど好調で揃いやすく、低いほど不調・バラつきが出やすくなります。馬場適性は S（得意）〜 D（苦手）、色付きの列が今日の馬場で効く適性です。
        オッズにも体調と適性を織り込んでいます。<span class="dark-horse">穴</span>＝人気薄でも今日の馬場が得意で体調の良い馬。</div>`;
  }

  private total(): number {
    return this.bets.reduce((a, b) => a + b.stake, 0);
  }

  private renderMatrix() {
    const m = this.matrix!;
    const n = m.n;
    const head = Array.from({ length: n }, (_, k) => `<th>${k + 1 === n ? `${n}着<br><small>最下位</small>` : `${k + 1}着`}</th>`).join('');
    const rows = m.horses
      .map((h, i) => {
        const team = constructorOf(h.entry);
        const badge = bracketColor(h.postNumber, n);
        const you = h === this.player ? '<span class="you">YOU</span>' : '';
        const cells = m.odds[i]
          .map((o, k) => {
            const locked = k === n && h === this.player;
            const heat = o < 3 ? 'h3' : o < 6 ? 'h2' : o < 12 ? 'h1' : '';
            return `<td data-row="${i}" data-col="${k}" class="${heat}${locked ? ' locked' : ''}${k === n ? ' dnf' : ''}" title="${locked ? '自分の馬の DNF は買えません' : ''}">${locked ? '—' : o.toFixed(1)}</td>`;
          })
          .join('');
        return `<tr><th class="hz">${markBadge(this.forecastOf(h))}<span class="post-badge" style="background:${badge.bg};color:${badge.fg}">${h.postNumber}</span>
          <span class="sw" style="background:${hex(team.color)}"></span><b>${esc(h.entry.horse.name)}</b>${you}
          <small>${esc(team.name)}・${h.style.label} ${formBadge(h)}${todayRankBadge(h)}</small></th>${cells}</tr>`;
      })
      .join('');
    this.matrixEl.innerHTML = `<table><thead><tr><th class="hz">印・馬（枠・馬番・コンスト・脚質）</th>${head}<th class="dnf">DNF</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  private renderSelection() {
    const m = this.matrix!;
    const stakeBtns = STAKES.map((s) => `<button data-stake="${s}" class="${s === this.stake ? 'active' : ''}">${s / 10000}万円</button>`).join('');
    if (!this.selected) {
      this.selEl.innerHTML = `<div class="hint">オッズ表のセル（馬 × 着順）をクリックして選んでください</div>`;
      return;
    }
    const h = m.horses[this.selected.row];
    const pick = this.selected.col === m.n ? 'DNF' : this.selected.col + 1;
    const odds = m.odds[this.selected.row][this.selected.col];
    this.selEl.innerHTML = `
      <div class="cur"><b>${h.postNumber}番 ${esc(h.entry.horse.name)}</b> が <b>${pickLabel(pick, m.n)}</b> ＠ <b class="o">${odds.toFixed(1)}</b> 倍</div>
      <div class="stakes">${stakeBtns}<input id="bet-custom" type="number" min="100" step="100" placeholder="任意の金額" value="${STAKES.includes(this.stake) ? '' : this.stake}"><span>円</span></div>
      <div class="add-row"><span>払戻予定 ${yen(Math.floor(this.stake * odds))}</span><button id="bet-add">買い目に追加</button></div>`;
    const custom = this.selEl.querySelector('#bet-custom') as HTMLInputElement;
    custom.addEventListener('input', () => {
      const v = Math.floor(Number(custom.value));
      if (v > 0) {
        this.stake = v;
        this.selEl.querySelectorAll('[data-stake]').forEach((b) => b.classList.remove('active'));
        (this.selEl.querySelector('.add-row span') as HTMLElement).textContent = `払戻予定 ${yen(Math.floor(this.stake * odds))}`;
      }
    });
  }

  private addSelected() {
    const m = this.matrix;
    if (!m || !this.selected || this.stake <= 0) return;
    const h = m.horses[this.selected.row];
    const pick: number | 'DNF' = this.selected.col === m.n ? 'DNF' : this.selected.col + 1;
    if (pick === 'DNF' && h === this.player) return;
    const odds = m.odds[this.selected.row][this.selected.col];
    const same = this.bets.find((b) => b.entryId === h.entry.id && b.pick === pick);
    if (same) same.stake += this.stake;
    else
      this.bets.push({ entryId: h.entry.id, horseName: h.entry.horse.name, postNumber: h.postNumber, pick, odds, stake: this.stake, own: h === this.player });
    this.renderSlip();
  }

  private renderSlip() {
    const n = this.matrix?.n ?? 0;
    const total = this.total();
    const bal = this.bank.balance;
    document.querySelectorAll('.bank-balance').forEach((e) => (e.textContent = yen(bal)));
    const rows = this.bets
      .map(
        (b, i) => `<tr><td>${b.postNumber}番 ${esc(b.horseName)}</td><td>${pickLabel(b.pick, n)}</td><td>${b.odds.toFixed(1)}</td>
          <td>${yen(b.stake)}</td><td><button data-remove="${i}" title="削除">×</button></td></tr>`,
      )
      .join('');
    const over = total > bal;
    this.slipEl.innerHTML = `
      <div class="slip-head">買い目リスト（${this.bets.length}点）</div>
      ${this.bets.length ? `<table><thead><tr><th>馬</th><th>予想</th><th>オッズ</th><th>賭け金</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="hint">まだ買い目がありません</div>'}
      <div class="slip-total">合計 <b>${yen(total)}</b> ・ 残り <b class="${over ? 'neg' : ''}">${signedYen(bal - total).replace('+', '')}</b></div>
      ${over ? '<div class="neg">所持金が足りません</div>' : ''}
      <div class="hint">レースを途中でやめると賭け金は戻りません</div>`;
    this.confirmBtn.disabled = this.pending || total <= 0 || over;
  }
}
