import { PLAYABLE_COURSES } from '../course/courses';

/**
 * 遊び方ガイド（チュートリアル / ヘルプのモーダル）。
 *  - はじめてホームを開いた時に自動で出す（ブラウザに既読を保存し、閉じたら次回からは出さない）
 *  - エディット画面の「遊び方ガイド」ボタンから、いつでも何度でも開き直せる
 * 内容は 4 つのタブ：操作方法 / ピット / コースと馬場適性 / 賭け方・予想
 */
type GuideTab = 'controls' | 'pit' | 'courses' | 'betting';

const SEEN_KEY = 'formula-derby-howto-seen';

const TABS: { id: GuideTab; label: string }[] = [
  { id: 'controls', label: '① 操作方法' },
  { id: 'pit', label: '② ピット' },
  { id: 'courses', label: '③ コースと馬場適性' },
  { id: 'betting', label: '④ 賭け方・予想' },
];

/** コースごとのひとこと（コース選択の並び順） */
const COURSE_NOTES: Record<string, string> = {
  'kyoto-outer': '右回りの芝。淀の坂を上り下りする 3〜4 コーナーと約 400m の直線。内馬場の池と弁天島',
  interlagos: '左回り。セナの S 字の下りと切り返し、最後は急な登り坂からホームストレートへ',
  monaco: '右回りの市街地。広いホームストレート以外は道幅が狭く、ヘアピン・トンネル・シケインが続く',
  tokyo: '左回りの広いコース。だらだら坂のある約 500m の長い直線、3 コーナーの大ケヤキ',
  spa: '右回り。アルデンヌの森の中、オー・ルージュの急な登りとケメルの長い直線。高低差が大きい',
  kawasaki: '左回りのダート・ナイター。スパイラルカーブの超小回りと約 300m の直線',
  iwakura:
    '特別コース（オリジナル）。京都・宝が池の公道と山道。同志社の構内のクランク、紅葉の山道のジグザグ、狐坂の急坂とトンネル。道幅が場所で変わるテクニカルなコース',
};

const kbd = (k: string) => `<kbd>${k}</kbd>`;

function tabHtml(tab: GuideTab): string {
  switch (tab) {
    case 'controls':
      return `
        <h3>ホームの 4 つのモード</h3>
        <ul>
          <li><b>シンプルレース</b>：自分の馬に騎乗して 1 戦を走ります。</li>
          <li><b>観戦モード</b>：全頭 AI のレースを観戦。レース前のブックメーカーで勝負できます。</li>
          <li><b>シリーズ戦</b>：全 ${PLAYABLE_COURSES.length} コースを順に転戦するチャンピオンシップ（F1 方式のポイント制）。</li>
          <li><b>練習走行</b>：1 周だけのフリー走行。ライン取りやピットインの練習に。コースごとの自己ベストが記録されます。</li>
        </ul>
        <h3>騎乗中（シンプルレース・シリーズ戦・練習走行）</h3>
        <p>走るのは自動です。ペース・進路・ムチ・ピットを指示して馬を導きます。</p>
        <table class="howto-keys">
          <tr><td>${kbd('W')} / ${kbd('↑')}　${kbd('S')} / ${kbd('↓')}</td><td>ペースを上げる / 下げる（速いほどスタミナを使う）</td></tr>
          <tr><td>${kbd('A')} ${kbd('D')} / ${kbd('←')} ${kbd('→')}</td><td>進路（内・外）。ラチ（柵）にぶつかると落馬です</td></tr>
          <tr><td>${kbd('Space')}</td><td>ムチ：グッと伸びる。1 周 4 回まで（5 回目から +0.5 秒のペナルティ）</td></tr>
          <tr><td>${kbd('P')} / ${kbd('T')}</td><td>ピット要求 / 次に履く蹄鉄を選ぶ</td></tr>
          <tr><td>${kbd('C')} / ${kbd('R')}</td><td>視点（後方・騎手目線）/ リスタート</td></tr>
        </table>
        <p class="howto-tip">スマホ・タブレットでは画面ボタンで操作できます（エディット → 全般 →「操作方法」で切り替え）。</p>
        <h3>観戦中</h3>
        <table class="howto-keys">
          <tr><td>${kbd('←')} ${kbd('→')} / 順位表をクリック</td><td>注目する馬を切り替え</td></tr>
          <tr><td>${kbd('C')} / 視点ボタン</td><td>追従・騎手・中継俯瞰・スタンド・ビジョン・鳥瞰</td></tr>
          <tr><td>${kbd('1')}〜${kbd('4')} / ${kbd('R')}</td><td>再生速度（1〜4 倍速）/ 再レース</td></tr>
        </table>
        <h3>コース下見（エディット →「コース下見」）</h3>
        <p>ドラッグで回転・右ドラッグで移動・ホイールでズーム。${kbd('5')} / ${kbd('6')} で馬の目線でコースを 1 周します。</p>`;
    case 'pit':
      return `
        <h3>蹄鉄 ＝ F1 のタイヤ</h3>
        <ul>
          <li><b class="shoe soft">ソフト</b>：いちばん速いが摩耗が早い（良馬場の芝向き）。</li>
          <li><b class="shoe hard">ハード</b>：少し遅いが長持ち。ダートではいちばん合います。</li>
          <li><b class="shoe rain">レイン</b>：雨・重馬場（道悪）で速さを保てる蹄鉄。</li>
        </ul>
        <p>蹄鉄は周回ごとに摩耗し、摩耗しきると最高速度が最大 10% 落ちます。</p>
        <h3>ピットインのしかた</h3>
        <ol>
          <li>${kbd('P')} でピットを要求（${kbd('T')} で次に履く蹄鉄を選んでおく）。</li>
          <li>次にピット入口を通るとピットレーンへ。レーン内は制限速度 50km/h で自動走行します。</li>
          <li>自分のボックスで蹄鉄を交換し、コースへ戻ります。</li>
        </ol>
        <h3>ピットの効果と戦略</h3>
        <ul>
          <li><b>スタミナが 30 回復</b>します。レース中にスタミナが回復するのはピットインの時だけ。</li>
          <li>作業時間はコンストラクターの<b>ピットクルーの腕</b>と騎手の戦略値で変わります（エディットで変更可）。</li>
          <li>接触やムチの使いすぎで科されたペナルティは、ピットで消化できます。</li>
          <li>周回数の目安：5 周はスプリント、10 周は 1 ストップ、20 周は 1〜2 ストップの作戦。いつ入るか・何を履くかが勝負の分かれ目です。</li>
        </ul>`;
    case 'courses': {
      const list = PLAYABLE_COURSES.map(
        (c) => `<li><b>${c.shortName}</b>（${c.direction === 'right' ? '右回り' : '左回り'}${c.surface === 'dirt' ? '・ダート' : '・芝'}${c.night ? '・ナイター' : ''}）：${COURSE_NOTES[c.id] ?? c.description}</li>`,
      ).join('');
      return `
        <h3>馬場の種類</h3>
        <ul>
          <li><b>芝（良）</b>：乾いた高速馬場。<b>スピード芝</b>適性が効きます。</li>
          <li><b>道悪（稍重・重・不良）</b>：雨で渋った芝。<b>道悪</b>適性の高い馬は速さとスタミナを保てます。</li>
          <li><b>ダート</b>：砂のコース（川崎）。<b>ダート</b>適性が効き、芝より全体に遅く力が要ります。</li>
        </ul>
        <p>適性は S（得意）〜 D（苦手）で、B が標準。その日の馬場で効く適性は、パドックで色付きの列になります。馬場状態はレース設定で選ぶか、天候から自動で抽選されます。</p>
        <h3>遊べる ${PLAYABLE_COURSES.length} コース</h3>
        <ul class="howto-courses">${list}</ul>
        <p class="howto-tip">「？？」のコースは準備中（COMING SOON）です。上り坂ではパワーのある馬ほど失速が小さく、狭い区間やコーナーでは減速して進路取りが大切になります。</p>`;
    }
    case 'betting':
      return `
        <h3>パドック（体調）</h3>
        <p>レース前に各馬の<b>体調</b>（絶好調 ◎ ・好調 ○ ・普通 △ ・やや不調 ▽ ・不調 ×）と気配コメント、馬場適性を確認できます。体調は毎レース変わり、最高速度・加速・スタミナに影響します。
          所属コンストラクターの<b>調整力</b>が高い厩舎ほど好調な馬が揃いやすく、低いと不調やバラつきが出やすくなります。</p>
        <h3>競馬新聞の予想印</h3>
        <p>本紙の予想印は <b>◎ 本命</b>・<b>○ 対抗</b>・<b>▲ 単穴</b>・<b>△ 連下</b>・<b>☆ 穴</b>。短評と根拠（能力・体調・適性・人気）も添えてあります。印と人気がずれた馬は狙い目かも。</p>
        <h3>賭け方とオッズ</h3>
        <ol>
          <li>「馬 × 着順」の表から、当たると思う<b>馬と着順のマス</b>を選んで賭け金を決め、買い目に追加します（何点でも買えます）。</li>
          <li>オッズは能力評価と事前シミュレーションの着順から計算され、体調・適性も織り込まれています。</li>
          <li>予想した着順が的中すると <b>賭け金 × オッズ</b> の払い戻し。結果画面に収支レポートが出ます。</li>
        </ol>
        <p class="howto-tip">所持金は ¥1,000,000 から。足りなくなったらホームの「資金リセット（再融資）」で戻せます。</p>`;
  }
}

export class HowToPlay {
  private readonly el: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private tab: GuideTab = 'controls';
  /** 閉じた時（既読の保存は自動） */
  onClose?: () => void;

  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'howto-screen';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', '遊び方ガイド');
    this.el.innerHTML = `
      <div class="howto-box">
        <div class="howto-head"><b>HOW TO PLAY</b><span>遊び方ガイド</span><button class="howto-x" title="閉じる" aria-label="閉じる">×</button></div>
        <div class="howto-tabs">${TABS.map((t) => `<button data-howto-tab="${t.id}">${t.label}</button>`).join('')}</div>
        <div class="howto-body"></div>
        <div class="howto-foot">
          <button class="howto-prev">◀ 前へ</button>
          <span class="howto-page"></span>
          <button class="howto-next">次へ ▶</button>
          <button class="howto-close">はじめる / 閉じる</button>
        </div>
      </div>`;
    document.body.appendChild(this.el);
    this.body = this.el.querySelector('.howto-body')!;
    this.el.querySelectorAll<HTMLButtonElement>('[data-howto-tab]').forEach((b) =>
      b.addEventListener('click', () => this.select(b.dataset.howtoTab as GuideTab)),
    );
    const step = (d: number) => {
      const i = TABS.findIndex((t) => t.id === this.tab);
      this.select(TABS[Math.min(TABS.length - 1, Math.max(0, i + d))].id);
    };
    this.el.querySelector('.howto-prev')!.addEventListener('click', () => step(-1));
    this.el.querySelector('.howto-next')!.addEventListener('click', () => step(1));
    this.el.querySelector('.howto-close')!.addEventListener('click', () => this.hide());
    this.el.querySelector('.howto-x')!.addEventListener('click', () => this.hide());
    // 外側（暗い所）をクリックしても閉じる
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.hide();
    });
    // Esc で閉じる（ほかの画面のキー操作に渡さない）
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.visible) return;
        if (e.key === 'Escape') this.hide();
        e.stopPropagation();
      },
      true,
    );
  }

  get visible(): boolean {
    return this.el.classList.contains('show');
  }

  /** ガイドを開く（tab を指定するとそのタブから） */
  show(tab: GuideTab = 'controls') {
    this.select(tab);
    this.el.classList.add('show');
  }

  hide() {
    if (!this.visible) return;
    this.el.classList.remove('show');
    HowToPlay.markSeen();
    this.onClose?.();
  }

  /** はじめて（まだガイドを閉じたことがない）なら開く */
  showIfFirstVisit() {
    if (!HowToPlay.seen()) this.show();
  }

  static seen(): boolean {
    try {
      return localStorage.getItem(SEEN_KEY) === '1';
    } catch {
      return true; // 保存できない環境では毎回出さない
    }
  }

  static markSeen() {
    try {
      localStorage.setItem(SEEN_KEY, '1');
    } catch {
      // 保存できなくても閉じる
    }
  }

  private select(tab: GuideTab) {
    this.tab = tab;
    const i = TABS.findIndex((t) => t.id === tab);
    this.el.querySelectorAll<HTMLButtonElement>('[data-howto-tab]').forEach((b) => b.classList.toggle('active', b.dataset.howtoTab === tab));
    this.body.innerHTML = tabHtml(tab);
    this.body.scrollTop = 0;
    this.el.querySelector('.howto-page')!.textContent = `${i + 1} / ${TABS.length}`;
    (this.el.querySelector('.howto-prev') as HTMLButtonElement).disabled = i === 0;
    (this.el.querySelector('.howto-next') as HTMLButtonElement).disabled = i === TABS.length - 1;
  }
}
