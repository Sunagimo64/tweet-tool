/**
 * Tweet Deleter Bookmarklet (for X / twitter.com)
 * -------------------------------------------------
 * 前提・注意事項:
 * - これは「自分のアカウント」で、自分がログインした状態のブラウザ上で
 *   実行することを前提にしたツールです。他人のアカウントの操作には使えません。
 * - 公式APIは使わず、画面上のボタンをスクリプトが代わりにクリックする方式です。
 *   そのため X 側の画面デザイン変更で動かなくなる可能性があります。
 * - 「Xの不正利用検知を欺く」ことを目的とした仕掛けは意図的に入れていません。
 *   処理間隔はサーバーに配慮した常識的な範囲に留めています。
 * - 完全に安全であることを保証するものではありません。自己責任でご利用ください。
 * - 「削除ボタンが見つからない」等のエラーが起きた場合、エラーの種類・発生ページの
 *   種別（プロフィール/リプライ一覧等）・スクリプトのバージョンのみを開発者に自動送信し、
 *   不具合の早期発見に使います。ツイート内容・アカウント名などは一切送信しません。
 *   （CONFIG.enableErrorReporting を false にすると無効化できます）
 *
 * 使い方:
 * 1. x.com にログインした状態で、自分のプロフィールページ
 *    （x.com/ユーザー名 または x.com/ユーザー名/with_replies）を開く
 * 2. このブックマークレットを実行する
 * 3. 右下に表示されるパネルの「開始」ボタンを押す
 * 4. 途中で止めたい場合は「停止」ボタンを押す
 */

(function () {
  'use strict';

  // すでに起動していたら二重起動を防ぐ
  if (window.__tweetDeleterRunning !== undefined) {
    const existingPanel = document.getElementById('td-panel');
    if (existingPanel) {
      existingPanel.style.display = 'block';
      return;
    }
  }

  // ---------- 設定 ----------
  const CONFIG = {
    minDelayMs: 2200,      // 1件処理した後の最小待機時間
    maxDelayMs: 4800,      // 1件処理した後の最大待機時間
    maxConsecutiveFails: 8, // これだけ連続で失敗したら自動停止
    scrollWaitMs: 1600,     // スクロール後、新しいツイートが読み込まれるのを待つ時間
    maxEmptyScrolls: 5,     // これだけ連続でスクロールしても新規ツイートが見つからなければ終了

    // ---- 壊れたときの通知（エラーレポート）設定 ----
    // 販売者側でエラー発生を検知するための仕組み。送信するのは「エラーの種類・
    // どのページで発生したか・スクリプトのバージョン」のみで、ツイート内容・
    // アカウント名・個人情報は一切送信しません。
    enableErrorReporting: true,
    // ▼ 販売者はここを、自分のDiscord Webhook URL等に書き換えてください ▼
    errorReportWebhookUrl: 'https://YOUR-WEBHOOK-URL',
    maxErrorReportsPerSession: 3, // 1回の実行あたり、通知を送る最大件数（スパム防止）
    scriptVersion: '1.1.0',
  };

  // 状態
  const state = {
    running: false,
    paused: false,
    deletedCount: 0,
    failCount: 0,
    emptyScrollCount: 0,
    stopRequested: false,
    reportedErrorTypes: new Set(), // 同じ種類のエラーを何度も通知しないための記録
    errorReportsSentCount: 0,
  };
  window.__tweetDeleterRunning = state;

  // ---------- ユーティリティ ----------
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const randomDelay = () =>
    CONFIG.minDelayMs + Math.random() * (CONFIG.maxDelayMs - CONFIG.minDelayMs);

  function log(message) {
    const logEl = document.getElementById('td-log');
    if (!logEl) return;
    const line = document.createElement('div');
    line.className = 'td-log-line';
    const time = new Date().toLocaleTimeString('ja-JP', { hour12: false });
    line.textContent = `[${time}] ${message}`;
    logEl.prepend(line);
    // ログが長くなりすぎないよう間引く
    while (logEl.childNodes.length > 40) {
      logEl.removeChild(logEl.lastChild);
    }
  }

  // テキストで要素を探す（言語設定が日本語/英語どちらでも動くように）
  function findByText(root, selector, textPatterns) {
    const elements = root.querySelectorAll(selector);
    for (const el of elements) {
      const text = (el.textContent || '').trim();
      if (textPatterns.some((pattern) => text.includes(pattern))) {
        return el;
      }
    }
    return null;
  }

  // ---------- エラー通知（壊れたことをすぐ検知するための仕組み） ----------

  // 現在のページの「種類」だけを大まかに判定する（ユーザー名などは含めない）
  function getPageTypeLabel() {
    const path = location.pathname;
    if (/\/with_replies\/?$/.test(path)) return 'with_replies';
    if (/\/likes\/?$/.test(path)) return 'likes';
    if (/^\/[^/]+\/?$/.test(path)) return 'profile';
    return 'other';
  }

  // エラーの種類ごとに、1セッションにつき1回だけ通知を送る（スパム防止）
  async function reportErrorOnce(errorType) {
    if (!CONFIG.enableErrorReporting) return;
    if (!CONFIG.errorReportWebhookUrl || CONFIG.errorReportWebhookUrl.includes('YOUR-WEBHOOK-URL')) return;
    if (state.reportedErrorTypes.has(errorType)) return;
    if (state.errorReportsSentCount >= CONFIG.maxErrorReportsPerSession) return;

    state.reportedErrorTypes.add(errorType);
    state.errorReportsSentCount++;

    // 送信する情報は「エラー種別・ページ種別・バージョン・日時」のみ。
    // ツイート本文・ユーザー名・アカウント情報は一切含めない。
    const payload = {
      content:
        `⚠️ Tweet Deleter エラー検知\n` +
        `種別: ${errorType}\n` +
        `ページ: ${getPageTypeLabel()}\n` +
        `バージョン: ${CONFIG.scriptVersion}\n` +
        `日時: ${new Date().toISOString()}`,
    };

    try {
      await fetch(CONFIG.errorReportWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      // 通知の失敗は削除処理自体には影響させない（黙って無視する）
    }
  }

  // ---------- 複数候補から要素を探す（DOM変更への耐性を高める） ----------

  // aria-label のテキストで探す（部分一致・複数言語対応）
  function findByAriaLabel(root, selector, textPatterns) {
    const elements = root.querySelectorAll(selector);
    for (const el of elements) {
      const label = el.getAttribute('aria-label') || '';
      if (textPatterns.some((pattern) => label.includes(pattern))) {
        return el;
      }
    }
    return null;
  }

  // 「もっと見る(...)」ボタンを、複数の手がかりで探す。
  // 上から順に「変わりにくい手がかり」→「変わりやすい手がかり」の順に試す。
  function findMoreButton(article) {
    // 1. data-testid（現時点でXが使っている目印。最初に変わる可能性がある）
    let btn = article.querySelector('[data-testid="caret"]');
    if (btn) return btn;

    // 2. aria-haspopup属性（「押すとメニューが開く」という意味のARIA属性。
    //    見た目のデザイン変更の影響を受けにくい）
    btn = article.querySelector('button[aria-haspopup="menu"], button[aria-haspopup="true"]');
    if (btn) return btn;

    // 3. aria-label のテキスト（日本語/英語）
    btn = findByAriaLabel(article, 'button', ['その他', 'More', 'more']);
    if (btn) return btn;

    // 4. 位置的な手がかり：アイコンのみでテキストを持たないボタンの中から探す
    const candidates = article.querySelectorAll('button');
    for (const b of candidates) {
      const hasSvg = !!b.querySelector('svg');
      const hasText = (b.textContent || '').trim().length > 0;
      if (hasSvg && !hasText) {
        return b;
      }
    }

    return null;
  }

  // 確認ダイアログの「削除」ボタンを、複数の手がかりで探す
  function findConfirmButton() {
    let btn = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (btn) return btn;

    btn = findByText(document, 'button', ['削除', 'Delete']);
    if (btn) return btn;

    // 位置的な手がかり：ダイアログ内の最後のボタン
    // （X含む多くのUIでは「キャンセル」→「削除」の順に並ぶことが多い）
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]');
    if (dialog) {
      const buttons = dialog.querySelectorAll('button');
      if (buttons.length > 0) return buttons[buttons.length - 1];
    }

    return null;
  }

  // ---------- 削除処理の本体 ----------

  // 未処理のツイート（記事要素）を1つ探す
  function findNextTweetArticle() {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      if (!article.dataset.tdProcessed && !article.dataset.tdProcessing) {
        return article;
      }
    }
    return null;
  }

  async function deleteOneTweet(article) {
    article.dataset.tdProcessing = '1';
    article.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(300);

    // 「もっと見る」(...)ボタンを探してクリック
    const moreButton = findMoreButton(article);
    if (!moreButton) {
      await reportErrorOnce('more_button_not_found');
      throw new Error('メニューボタンが見つかりませんでした（リポスト等の可能性）');
    }

    moreButton.click();
    await sleep(500);

    // メニュー内の「削除」項目を探す
    const menu = document.querySelector('[role="menu"]');
    if (!menu) {
      await reportErrorOnce('menu_not_opened');
      throw new Error('メニューが開きませんでした');
    }

    const deleteItem = findByText(menu, '[role="menuitem"]', ['削除', 'Delete']);
    if (!deleteItem) {
      // 自分のツイートでない（削除権限がない）場合はメニューを閉じて終了
      document.body.click();
      // これは「壊れた」わけではなく正常なケース（他人の投稿など）なので通知はしない
      throw new Error('削除メニューが見つかりません（自分の投稿でない可能性）');
    }

    deleteItem.click();
    await sleep(600);

    // 確認ダイアログの「削除」ボタン
    const confirmButton = findConfirmButton();
    if (!confirmButton) {
      await reportErrorOnce('confirm_button_not_found');
      throw new Error('確認ダイアログが見つかりませんでした');
    }

    confirmButton.click();
    await sleep(700);

    article.dataset.tdProcessed = '1';
    delete article.dataset.tdProcessing;
  }

  async function scrollForMore() {
    window.scrollBy(0, window.innerHeight * 1.5);
    await sleep(CONFIG.scrollWaitMs);
  }

  async function mainLoop() {
    while (state.running && !state.stopRequested) {
      if (state.paused) {
        await sleep(500);
        continue;
      }

      const article = findNextTweetArticle();

      if (!article) {
        state.emptyScrollCount++;
        log(
          `新しい投稿が見つかりません。スクロールします… (${state.emptyScrollCount}/${CONFIG.maxEmptyScrolls})`
        );
        await scrollForMore();
        if (state.emptyScrollCount >= CONFIG.maxEmptyScrolls) {
          log('これ以上投稿が見つからないため終了します。お疲れ様でした。');
          stop();
        }
        continue;
      }

      state.emptyScrollCount = 0;

      try {
        await deleteOneTweet(article);
        state.deletedCount++;
        state.failCount = 0;
        updateCounter();
        log(`削除しました（累計 ${state.deletedCount} 件）`);
      } catch (err) {
        article.dataset.tdProcessed = '1'; // 失敗したものは再試行せずスキップ
        state.failCount++;
        log(`スキップ: ${err.message}`);
        if (state.failCount >= CONFIG.maxConsecutiveFails) {
          await reportErrorOnce('consecutive_failures_autostop');
          log('連続で失敗したため安全のため停止します。ページを再読み込みして再開してください。');
          stop();
          break;
        }
      }

      const delay = randomDelay();
      await sleep(delay);
    }
  }

  function start() {
    if (state.running) return;
    state.running = true;
    state.paused = false;
    state.stopRequested = false;
    state.failCount = 0;
    state.emptyScrollCount = 0;
    log('開始しました。');
    updateButtons();
    mainLoop();
  }

  function pause() {
    state.paused = !state.paused;
    log(state.paused ? '一時停止しました。' : '再開しました。');
    updateButtons();
  }

  function stop() {
    state.running = false;
    state.paused = false;
    state.stopRequested = true;
    log('停止しました。');
    updateButtons();
  }

  // ---------- UIパネル ----------
  function updateCounter() {
    const counterEl = document.getElementById('td-counter');
    if (counterEl) counterEl.textContent = `削除数: ${state.deletedCount}`;
  }

  function updateButtons() {
    const startBtn = document.getElementById('td-start');
    const pauseBtn = document.getElementById('td-pause');
    const stopBtn = document.getElementById('td-stop');
    if (!startBtn) return;
    startBtn.disabled = state.running;
    pauseBtn.disabled = !state.running;
    stopBtn.disabled = !state.running;
    pauseBtn.textContent = state.paused ? '再開' : '一時停止';
  }

  function buildPanel() {
    const existing = document.getElementById('td-panel');
    if (existing) existing.remove();

    const panel = document.createElement('div');
    panel.id = 'td-panel';
    panel.innerHTML = `
      <style>
        #td-panel {
          position: fixed;
          bottom: 16px;
          right: 16px;
          width: 280px;
          max-width: calc(100vw - 32px);
          background: #17191d;
          color: #e8e8e8;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 13px;
          border-radius: 12px;
          box-shadow: 0 8px 24px rgba(0,0,0,0.4);
          z-index: 999999;
          overflow: hidden;
          border: 1px solid #2c2f36;
        }
        #td-panel-header {
          padding: 10px 12px;
          background: #1f2228;
          font-weight: 600;
          display: flex;
          justify-content: space-between;
          align-items: center;
          cursor: move;
        }
        #td-panel-body { padding: 10px 12px; }
        #td-counter { margin-bottom: 8px; font-size: 12px; color: #9fa4ad; }
        .td-buttons { display: flex; gap: 6px; margin-bottom: 8px; }
        .td-buttons button {
          flex: 1;
          padding: 7px 4px;
          border: none;
          border-radius: 6px;
          font-size: 12px;
          cursor: pointer;
          color: #fff;
        }
        #td-start { background: #2e7d5b; }
        #td-pause { background: #b7791f; }
        #td-stop { background: #b74040; }
        .td-buttons button:disabled { opacity: 0.4; cursor: not-allowed; }
        #td-log {
          max-height: 130px;
          overflow-y: auto;
          background: #0f1013;
          border-radius: 6px;
          padding: 6px;
          font-family: monospace;
          font-size: 11px;
          color: #8fbf9f;
        }
        .td-log-line { padding: 1px 0; word-break: break-all; }
        #td-close {
          cursor: pointer;
          color: #9fa4ad;
          background: none;
          border: none;
          font-size: 14px;
        }
      </style>
      <div id="td-panel-header">
        <span>ツイート削除ツール</span>
        <button id="td-close">✕</button>
      </div>
      <div id="td-panel-body">
        <div id="td-counter">削除数: 0</div>
        <div class="td-buttons">
          <button id="td-start">開始</button>
          <button id="td-pause" disabled>一時停止</button>
          <button id="td-stop" disabled>停止</button>
        </div>
        <div id="td-log"></div>
      </div>
    `;
    document.body.appendChild(panel);

    document.getElementById('td-start').addEventListener('click', start);
    document.getElementById('td-pause').addEventListener('click', pause);
    document.getElementById('td-stop').addEventListener('click', stop);
    document.getElementById('td-close').addEventListener('click', () => {
      stop();
      panel.style.display = 'none';
    });

    // ドラッグで移動できるように（PC向け。スマホはタップのみでOK）
    const header = document.getElementById('td-panel-header');
    let dragging = false, offsetX = 0, offsetY = 0;
    header.addEventListener('mousedown', (e) => {
      dragging = true;
      offsetX = e.clientX - panel.getBoundingClientRect().left;
      offsetY = e.clientY - panel.getBoundingClientRect().top;
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.left = `${e.clientX - offsetX}px`;
      panel.style.top = `${e.clientY - offsetY}px`;
    });
    document.addEventListener('mouseup', () => { dragging = false; });

    log('準備完了。「開始」を押すと、このページ内の投稿の削除を始めます。');
  }

  // ---------- 起動時チェック ----------
  if (!location.hostname.includes('x.com') && !location.hostname.includes('twitter.com')) {
    alert('このツールは x.com（旧twitter.com）のページで実行してください。');
    return;
  }

  buildPanel();
})();
