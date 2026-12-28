import { YouTubePlayer }              from '../scripts/youtube-player.js?v=1';
import { TwitchPlayer }               from '../scripts/twitch-player.js?v=2';
import { CommentOverlay }             from '../scripts/comment-overlay.js?v=47';
import { YouTubeChatClient }          from '../scripts/youtube-chat.js?v=1';
import { TwitchChatClient }           from '../scripts/twitch-chat.js?v=2';
import { loadSettings, saveSettings } from '../scripts/storage.js?v=2';
import { createCloudSync }            from '../scripts/cloud-sync.js?v=2';
import {
  loadStampDictionary, registerStamps, applyKnownStamps,
  exportStampDictionary, importStampDictionaryFile, STAMP_DICT_KEY, STAMP_DICT_MAX_CHANNELS,
} from '../scripts/stamp-dictionary.js?v=2';
import { extractYouTubeIdFromFilename, parseLiveChatJsonl } from '../scripts/live-chat-parser.js?v=1';
import {
  canRememberChatFolder, restoreChatFolder, pickChatFolder,
  setChatFolderFiles, chatFolderName, findChatFile,
} from '../scripts/chat-folder.js?v=1';

// ===== グローバル状態 =====

const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS     = !isAndroid && (
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1
    && /Safari\//.test(navigator.userAgent)
    && !/Chrome\//.test(navigator.userAgent)
    && !/Firefox\//.test(navigator.userAgent))
);
let settings = {};
let panels   = [];      // PanelController[]
let syncRefIdx = 0;     // 同期基準パネルのインデックス

// ===== レイアウト定義 =====

const LAYOUT_OPTIONS = {
  1: [{ id: 'lp1',   label: '全画面' }],
  2: [
    { id: 'lp2-h', label: '横並び' },
    { id: 'lp2-v', label: '縦並び' },
  ],
  3: [
    { id: 'lp3-h', label: '横3列' },
    { id: 'lp3-v', label: '縦3段' },
    { id: 'lp3-l', label: '左大＋右2段' },
    { id: 'lp3-r', label: '左2段＋右大' },
  ],
  4: [
    { id: 'lp4-g', label: '2×2' },
    { id: 'lp4-h', label: '横4列' },
    { id: 'lp4-v', label: '縦4段' },
  ],
};

let currentLayout = 'lp2-h';

// ===== パネル表示順 =====

let visualOrder  = [];   // visualOrder[i] = CSS order value for panel i
let dragPanelIdx = null; // ドラッグ中のパネルインデックス

function applyVisualOrder() {
  for (let i = 0; i < panels.length; i++) {
    const el = document.getElementById(`panel-${i}`);
    if (el) el.style.order = visualOrder[i] ?? i;
  }
}

function swapPanelVisualOrder(idxA, idxB) {
  [visualOrder[idxA], visualOrder[idxB]] = [visualOrder[idxB], visualOrder[idxA]];
  applyVisualOrder();
  refreshSyncRefSelector(); // 視覚位置が変わったので P1/P2 ラベルを更新
  saveSettings({ visualOrder: visualOrder.slice() });
}

// ===== パネル HTML テンプレート =====

function createPanelHTML(idx) {
  return `
    <section class="panel" id="panel-${idx}" aria-label="プレイヤー ${idx + 1}">
      <div class="panel-config" id="panel-config-${idx}">
        <div class="config-row">
          <button class="btn--drag-handle" title="ドラッグして並び替え">⠿</button>
          <div class="platform-switch" data-panel="${idx}">
            <button class="plat-btn plat-btn--yt active" data-platform="youtube">YouTube</button>
            <button class="plat-btn plat-btn--tw"        data-platform="twitch">Twitch</button>
          </div>
          <input type="text" id="url-${idx}" class="input input--url"
                 placeholder="URL を入力（自動判別）" autocomplete="off">
          <button id="btn-load-${idx}" class="btn btn--load">読込</button>
          <button id="btn-collapse-${idx}" class="btn--collapse" title="ツールバーを折りたたむ">▲</button>
        </div>
        <div class="config-row">
          <label class="config-label" for="start-${idx}">配信開始</label>
          <input type="text" id="start-${idx}" class="input input--time"
                 placeholder="HH:MM:SS" inputmode="numeric">
          <button id="btn-fetch-${idx}" class="btn btn--fetch"
                  title="YouTube APIから自動取得">⬇ 自動</button>
          <div class="finetune-group" aria-label="開始時刻の微調整">
            <button class="btn btn--ft" data-panel="${idx}" data-delta="-5">−5s</button>
            <button class="btn btn--ft" data-panel="${idx}" data-delta="-1">−1s</button>
            <button class="btn btn--ft" data-panel="${idx}" data-delta="1">+1s</button>
            <button class="btn btn--ft" data-panel="${idx}" data-delta="5">+5s</button>
          </div>
        </div>
        <div class="config-row">
          <button id="btn-chat-${idx}" class="btn btn--chat" disabled>チャット開始</button>
          <span id="chat-hint-${idx}" class="hint"></span>
          <button id="btn-comments-${idx}" class="btn btn--comments" disabled>💬 コメント</button>
          <button id="btn-chat-replay-${idx}" class="btn btn--secondary"
                  title="yt-dlpで取得したlive_chat.jsonを読み込み、アーカイブ再生に同期してチャットを再現する（ファイル名から動画を自動読み込み）">📄 チャット読込</button>
          <input type="file" id="chat-replay-file-${idx}" accept=".json,application/json" hidden>
          <button id="btn-chat-create-${idx}" class="btn btn--secondary"
                  title="チャットファイルを作るために、この動画のURLを渡す（Android: 共有画面でSealを選ぶ / PC: URLをコピーしてget-live-chatを実行）">📥 チャット作成</button>
        </div>
        <div class="config-row zap-bar" id="zap-bar-${idx}" hidden>
          <button id="btn-zap-prev-${idx}" class="btn btn--secondary" title="前の動画へ（Shift + 画面の位置の数字キー 1〜4）">◀ 前へ</button>
          <span id="zap-pos-${idx}" class="zap-pos"></span>
          <button id="btn-zap-next-${idx}" class="btn btn--secondary" title="次の動画へ（画面の位置の数字キー 1〜4）">次へ ▶</button>
          <button id="btn-zap-pick-${idx}" class="btn btn--secondary zap-extra" title="一覧から選ぶ">📋 一覧</button>
          <button id="btn-zap-refresh-${idx}" class="btn btn--secondary zap-extra" title="プレイリストを再取得">🔄</button>
          <button id="btn-zap-exit-${idx}" class="btn btn--secondary zap-extra" title="リスト読み込みモードを終了">✕</button>
        </div>
        <div class="config-row zap-pick-row" id="zap-pick-row-${idx}" hidden>
          <select id="zap-pick-select-${idx}" class="zap-pick-select"></select>
          <button id="btn-zap-thumb-${idx}" class="btn btn--secondary" title="サムネイル付きの一覧を開く（画像を読み込みます）">🖼</button>
        </div>
        <div class="comments-panel" id="comments-panel-${idx}" hidden>
          <div class="comments-panel-header">
            <span class="comments-panel-title">💬 コメント</span>
            <button id="btn-comments-close-${idx}" class="btn-comments-close" title="コメントを閉じる">✕</button>
          </div>
          <div class="comments-list" id="comments-list-${idx}"></div>
          <div class="comments-status" id="comments-status-${idx}"></div>
          <button id="btn-comments-more-${idx}" class="btn btn--secondary" hidden>もっと読み込む</button>
        </div>
      </div>
      <div class="player-wrap">
        <div id="player-${idx}" class="player-target"></div>
        <canvas id="canvas-${idx}" class="comment-layer" aria-hidden="true"></canvas>
        <div id="player-shield-${idx}" class="player-shield" hidden></div>
        <button id="btn-screen-${idx}" class="btn--screen-mode" title="画面を縮小（音声のみ再生に近づける）">👁</button>
        <button id="btn-mute-${idx}" class="btn--mute" title="ミュート">🔊</button>
        ${!isIOS ? `<button id="btn-mute-quick-${idx}" class="btn--mute-quick" title="ミュート">🔊</button>` : ''}
        <div class="volume-bar" id="vol-bar-${idx}" hidden>
          <input type="range" class="volume-range" id="vol-range-${idx}"
                 min="0" max="100" step="1" value="100">
          <span class="volume-label" id="vol-label-${idx}">100%</span>
        </div>
        <button id="btn-nudge-${idx}" class="btn--nudge" title="再生位置を補正（同期のズレをその場で直す）">⏱</button>
        <div class="nudge-bar" id="nudge-bar-${idx}" hidden>
          <button class="btn--nudge-adj" data-panel="${idx}" data-delta="-30">−30s</button>
          <button class="btn--nudge-adj" data-panel="${idx}" data-delta="-5">−5s</button>
          <button class="btn--nudge-adj" data-panel="${idx}" data-delta="-1">−1s</button>
          <button class="btn--nudge-adj" data-panel="${idx}" data-delta="1">+1s</button>
          <button class="btn--nudge-adj" data-panel="${idx}" data-delta="5">+5s</button>
          <button class="btn--nudge-adj" data-panel="${idx}" data-delta="30">+30s</button>
        </div>
      </div>
    </section>`;
}

// ===== PanelController =====

class PanelController {
  constructor(idx) {
    this.idx           = idx;
    this.platform      = null;
    this.loadedId      = null;
    this.resumeKey     = null; // レジューム再生用キー（'youtube:videoId' / 'twitch:VOD id'。ライブは対象外でnull）
    this.startTimeSecs = null;
    this.commentsNextToken = null; // YouTubeコメント: 次ページトークン
    this.commentsLoaded    = false;
    this.chatReplayItems  = []; // yt-dlpのlive_chat.jsonから読み込んだ{offsetMs, author, text, color, avatarUrl}の配列（offsetMs昇順）
    this.chatReplayIdx    = 0;  // 次に表示すべき chatReplayItems のインデックス
    this.chatReplayTimers = []; // 表示ずらし用の保留中setTimeout ID
    this.liveChatChannelId = null; // ライブチャット表示中の動画の投稿チャンネルID（スタンプ辞書の照合に使用）
    this.playlistId     = null; // リスト読み込みモード中のプレイリストID（YouTubeのみ対応）
    this.playlistVideos = [];   // [{videoId, title}]（再生順）。ザッピングの前へ/次へで参照する
    this.playOnReady    = false; // 読み込みが終わり次第、再生を始めるか（ザッピングでの切り替え時のみtrue）
    this.loadSeq        = 0;     // 読み込みの通し番号。素早く切り替えたとき、古い読み込みを捨てるために使う
    this.screenMode     = 'normal'; // 'normal' | 'shrink' | 'hidden'（画面を縮小/非表示にして音声のみ再生する機能）
    this.overlay       = new CommentOverlay(document.getElementById(`canvas-${idx}`));

    this._ytPlayer = null;
    this._twPlayer = null;
    this._ytChat   = null;
    this._twChat   = null;
    this.isMuted   = isIOS;
  }

  setMuted(muted) {
    if (isIOS && !muted) {
      panels.forEach((p, i) => { if (i !== this.idx) p.setMuted(true); });
    }
    this.isMuted = muted;
    // iOS: 既存の🔊ボタン自体がミュートボタン。PC/Android: 隣に新設したミュート専用ボタン側を更新
    // （既存の🔊ボタンは音量スライダー開閉トグルのまま変更しない）
    const btn = document.getElementById(isIOS ? `btn-mute-${this.idx}` : `btn-mute-quick-${this.idx}`);
    if (btn) {
      btn.textContent = muted ? '🔇' : '🔊';
      btn.classList.toggle('is-muted', muted);
      btn.title = muted ? 'ミュート解除' : 'ミュート';
    }
    this.player?.setMuted(muted);
  }

  setVolume(vol) {
    this.player?.setVolume(vol);
  }

  get player() { return this.platform === 'youtube' ? this._ytPlayer : this._twPlayer; }
  get chat()   { return this.platform === 'youtube' ? this._ytChat   : this._twChat; }

  setPlatform(platform) {
    if (this.platform === platform) return;

    this._ytChat?.isRunning()   && this._ytChat.stop();
    this._twChat?.isConnected() && this._twChat.disconnect();

    this.platform  = platform;
    this.loadedId  = null;
    this.resumeKey = null;

    document.getElementById(`player-${this.idx}`).innerHTML = '';

    const chatBtn = document.getElementById(`btn-chat-${this.idx}`);
    chatBtn.disabled    = true;
    chatBtn.textContent = 'チャット開始';
    chatBtn.classList.remove('is-live');

    document.getElementById(`btn-fetch-${this.idx}`).hidden = (platform !== 'youtube');

    document.getElementById(`chat-hint-${this.idx}`).textContent =
      platform === 'twitch' ? '匿名接続 · API Key 不要' : '';

    // コメント欄はYouTubeのみ対応（TwitchはVODコメントの公式APIが無いため非対応）
    document.getElementById(`btn-comments-${this.idx}`).hidden = (platform !== 'youtube');
    this.resetComments();

    // チャットJSON読込（yt-dlp連携）もYouTubeのみ対応
    document.getElementById(`btn-chat-replay-${this.idx}`).hidden = (platform !== 'youtube');
    document.getElementById(`btn-chat-create-${this.idx}`).hidden = (platform !== 'youtube');
    this.resetChatReplay();
    this.liveChatChannelId = null;

    // リスト読み込みモード（ザッピング）もYouTubeのみ対応。プラットフォーム切替時は必ず解除する
    document.getElementById(`zap-bar-${this.idx}`).hidden = true;
    document.getElementById(`zap-pick-row-${this.idx}`).hidden = true;
    if (zapSheetIdx === this.idx) closeZapSheet();
    if (this.playlistId) {
      this.playlistId     = null;
      this.playlistVideos = [];
      saveSettings({ [`p${this.idx}PlaylistId`]: '' });
    }

    document.querySelectorAll(`[data-panel="${this.idx}"] .plat-btn`).forEach(b =>
      b.classList.toggle('active', b.dataset.platform === platform)
    );
  }

  getOrCreatePlayer() {
    if (this.platform === 'youtube') {
      if (!this._ytPlayer) {
        this._ytPlayer = new YouTubePlayer(`player-${this.idx}`, {
          onReady: () => {
            setStatus(`P${this.idx + 1} YouTube 準備完了`, 'ok');
            document.getElementById(`btn-chat-${this.idx}`).disabled = false;
            this.startIfRequested();
          },
          relayUrl: settings.ytRelayUrl || '',
        });
      }
      return this._ytPlayer;
    } else {
      if (!this._twPlayer) {
        this._twPlayer = new TwitchPlayer(`player-${this.idx}`, {
          onReady: () => {
            setStatus(`P${this.idx + 1} Twitch 準備完了`, 'ok');
            if (this.loadedId) document.getElementById(`btn-chat-${this.idx}`).disabled = false;
            this.startIfRequested();
          },
          parent:   settings.twParent   || 'localhost',
          relayUrl: settings.twRelayUrl || '',
        });
      }
      return this._twPlayer;
    }
  }

  // ザッピングで切り替えた動画を、押し直さなくても再生する。
  // プレイヤーは切り替えのたびに作り直されるため、スライダーで変えた音量もここで引き継ぐ
  startIfRequested() {
    if (!this.playOnReady) return;
    this.playOnReady = false;
    const vol = Number(document.getElementById(`vol-range-${this.idx}`).value);
    if (!isIOS && vol !== 100) this.setVolume(vol);
    this.player?.play();
  }

  getOrCreateChat() {
    if (this.platform === 'youtube') {
      if (!this._ytChat) {
        this._ytChat = new YouTubeChatClient({
          apiKey:         settings.ytApiKey || '',
          onMessage:      ({ text, isOwner, isModerator, isMember, avatarUrl }) => {
            const color = isOwner     ? 'rgba(250,204,21,0.92)'
                        : isModerator ? 'rgba(96,165,250,0.92)'
                        : isMember    ? 'rgba(110,231,183,0.92)'
                        : 'rgba(255,255,255,0.82)';
            // アーカイブ解析で記録済みのスタンプがあれば、テキスト中の:shortcut:を画像に置き換える
            const { text: displayText, stamps } = applyKnownStamps(text, this.liveChatChannelId);
            this.overlay.addComment(displayText, { color, avatarUrl: avatarUrl ?? null, stamps });
          },
          onError:        (msg) => setStatus(`P${this.idx + 1} YouTube チャットエラー: ${msg}`, 'error'),
          onStatusChange: (s)   => updateChatBtn(this.idx, s, 'YouTube'),
        });
      }
      return this._ytChat;
    } else {
      if (!this._twChat) {
        this._twChat = new TwitchChatClient({
          onMessage:      ({ text, stamps, isOwner, isModerator, isMember }) => {
            const color = isOwner     ? 'rgba(250,204,21,0.92)'
                        : isModerator ? 'rgba(96,165,250,0.92)'
                        : isMember    ? 'rgba(110,231,183,0.92)'
                        : 'rgba(255,255,255,0.82)';
            this.overlay.addComment(text, { color, stamps });
          },
          onError:        (msg) => setStatus(`P${this.idx + 1} Twitch チャットエラー: ${msg}`, 'error'),
          onStatusChange: (s)   => updateChatBtn(this.idx, s, 'Twitch'),
        });
      }
      return this._twChat;
    }
  }

  async load(rawUrl, { autoChat = true, autoPlay = false } = {}) {
    const seq = ++this.loadSeq;
    this.playOnReady = false;
    const detected = detectPlatform(rawUrl);
    if (detected && detected !== this.platform) {
      this.setPlatform(detected);
      saveSettings({ [`p${this.idx}Platform`]: detected });
    }

    const player = this.getOrCreatePlayer();

    if (this.platform === 'youtube') {
      const videoId = parseYouTubeId(rawUrl);
      if (!videoId) { setStatus('YouTube: 有効なURLまたは動画IDを入力してください', 'error'); return; }
      this._ytChat?.isRunning() && this._ytChat.stop();
      document.getElementById(`btn-chat-${this.idx}`).disabled = true;
      this.loadedId  = videoId;
      const resumeKey = `youtube:${videoId}`;
      this.resetComments();
      document.getElementById(`btn-comments-${this.idx}`).disabled = false;
      this.resetChatReplay();
      this.liveChatChannelId = null; // 動画が変わったので古いチャンネルIDは無効化（ライブチャット開始時に再解決する）
      // 設定から復元したリスト読み込みモード（ページ再読み込み直後など）は、動画一覧をまだ持っていないので遅延取得する
      if (this.playlistId && !this.playlistVideos.length) this.hydratePlaylistZapBar();
      const savedPos = await cbResolveResumePosition('youtube', videoId, getPlaybackPosition(resumeKey));
      if (seq !== this.loadSeq) return; // 待っている間に別の動画へ切り替えられた
      this.resumeKey = resumeKey; // 待っている間は前の動画が再生中なので、その位置を新しい動画のものとして保存しないよう直前に切り替える
      this.playOnReady = autoPlay;
      player.load(videoId, { muted: this.isMuted, startSeconds: savedPos || 0 });
      setStatus(savedPos
        ? `P${this.idx + 1} YouTube: "${videoId}" を読み込み中…（前回の続き ${formatHMS(savedPos)}〜）`
        : `P${this.idx + 1} YouTube: "${videoId}" を読み込み中…`);
      if (autoChat) this.loadChatFromFolder(videoId);
    } else {
      const parsed = parseTwitchInput(rawUrl);
      if (!parsed) { setStatus('Twitch: 有効なチャンネル名またはVOD URLを入力してください', 'error'); return; }
      if (!settings.twRelayUrl) {
        document.getElementById(`player-${this.idx}`).innerHTML =
          '<p style="color:#9ca3af;padding:16px;font-size:13px">▲ ⚙ 共通設定から Twitch relay URL を設定してください</p>';
        setStatus('Twitch: relay URL が未設定です', 'error');
        return;
      }
      this._twChat?.isConnected() && this._twChat.disconnect();
      document.getElementById(`btn-chat-${this.idx}`).disabled = true;
      this.loadedId  = parsed.type === 'channel' ? parsed.id : null;
      // レジューム対象はVOD（録画）のみ。ライブチャンネルには resumeKey を設定しない
      const resumeKey = parsed.type === 'video' ? `twitch:${parsed.id}` : null;
      const savedPos = await cbResolveResumePosition('twitch', parsed.id, getPlaybackPosition(resumeKey));
      if (seq !== this.loadSeq) return; // 待っている間に別の動画へ切り替えられた
      this.resumeKey = resumeKey; // 待っている間は前の動画が再生中なので、その位置を新しい動画のものとして保存しないよう直前に切り替える
      this.playOnReady = autoPlay;
      player.load(parsed.id, parsed.type, {
        muted: this.isMuted, startSeconds: savedPos || 0, blockLinks: !!settings.twBlockLinks,
      });
      setStatus(savedPos
        ? `P${this.idx + 1} Twitch: "${parsed.id}" を読み込み中…（前回の続き ${formatHMS(savedPos)}〜）`
        : `P${this.idx + 1} Twitch: "${parsed.id}" を読み込み中…`);
    }
  }

  adjustStartTime(deltaSecs) {
    if (this.startTimeSecs == null) {
      setStatus(`P${this.idx + 1} の配信開始時刻を先に設定してください`, 'error');
      return;
    }
    const newSecs = Math.max(0, this.startTimeSecs + deltaSecs);
    this.startTimeSecs = newSecs;
    const hms = formatHMS(newSecs);
    document.getElementById(`start-${this.idx}`).value = hms;
    saveSettings({ [`p${this.idx}Start`]: hms });
  }

  // 再生中に徐々にズレていく同期を、配信開始時刻を経由せずその場で直接補正する
  nudgePlayback(deltaSecs) {
    if (!this.player?.isReady?.()) {
      setStatus(`P${this.idx + 1} が未準備です`, 'error');
      return;
    }
    const current = this.player.getCurrentTime?.();
    if (current == null) {
      setStatus(`P${this.idx + 1} の再生位置を取得できませんでした`, 'error');
      return;
    }
    const target = Math.max(0, current + deltaSecs);
    this.player.seekTo(target);
    setStatus(`P${this.idx + 1} を ${deltaSecs > 0 ? '+' : ''}${deltaSecs}s 補正しました（${formatHMS(target)}〜）`, 'ok');
  }

  // コメント欄をまっさらな状態に戻す（動画切り替え・プラットフォーム切り替え時）
  resetComments() {
    this.commentsNextToken = null;
    this.commentsLoaded    = false;
    document.getElementById(`comments-panel-${this.idx}`).hidden = true;
    document.getElementById(`comments-list-${this.idx}`).innerHTML = '';
    document.getElementById(`comments-status-${this.idx}`).textContent = '';
    document.getElementById(`btn-comments-more-${this.idx}`).hidden = true;
    document.getElementById(`btn-comments-${this.idx}`).disabled = true;
    document.getElementById(`btn-comments-${this.idx}`).classList.remove('is-active');
  }

  // YouTube動画の通常コメントを読み込む（reset=falseで次ページを追加読み込み）
  async loadComments(reset = true) {
    if (this.platform !== 'youtube' || !this.loadedId) return;
    if (!settings.ytApiKey) {
      document.getElementById(`comments-status-${this.idx}`).textContent =
        'YouTube API Key が未設定です（⚙ 共通設定）';
      return;
    }

    const listEl   = document.getElementById(`comments-list-${this.idx}`);
    const statusEl = document.getElementById(`comments-status-${this.idx}`);
    const moreBtn  = document.getElementById(`btn-comments-more-${this.idx}`);

    if (reset) {
      listEl.innerHTML = '';
      this.commentsNextToken = null;
    }
    statusEl.textContent = '読み込み中…';
    moreBtn.hidden = true;

    try {
      const data = await fetchYouTubeComments(this.loadedId, settings.ytApiKey, this.commentsNextToken);
      this.commentsNextToken = data.nextPageToken || null;
      this.commentsLoaded    = true;
      renderComments(listEl, data.items ?? [], this.idx);
      statusEl.textContent = (reset && !(data.items ?? []).length) ? 'コメントはまだありません' : '';
      moreBtn.hidden = !this.commentsNextToken;
    } catch (err) {
      statusEl.textContent = `コメントの取得に失敗しました: ${err.message}`;
    }
  }

  // チャットJSON読込（yt-dlp連携）の状態をまっさらに戻す
  resetChatReplay() {
    this.clearChatReplayTimers();
    this.chatReplayItems = [];
    this.chatReplayIdx   = 0;
    document.getElementById(`chat-replay-file-${this.idx}`).value   = '';
  }

  clearChatReplayTimers() {
    for (const id of this.chatReplayTimers) clearTimeout(id);
    this.chatReplayTimers = [];
  }

  // yt-dlp --write-subs --sub-langs live_chat で取得した .live_chat.json (JSON Lines) を読み込む。
  // yt-dlpのデフォルト出力テンプレートはファイル名に "[動画ID]" を含むため、
  // 未読み込み/別動画の場合はファイル名から動画IDを判別して自動的に動画も読み込む
  async loadChatReplayFile(file) {
    const videoId = extractYouTubeIdFromFilename(file.name);
    if (videoId && videoId !== this.loadedId) {
      document.getElementById(`url-${this.idx}`).value = videoId;
      await this.load(videoId, { autoChat: false });
    } else if (!videoId && !this.loadedId) {
      setStatus(`P${this.idx + 1}: ファイル名から動画IDを判別できませんでした。先に動画URLを読み込んでください`, 'error');
      return;
    }

    const targetId = this.loadedId;
    let text;
    try {
      text = await file.text();
    } catch (err) {
      setStatus(`P${this.idx + 1}: ファイルの読み込みに失敗しました: ${err.message}`, 'error');
      return;
    }
    if (this.loadedId !== targetId) return; // 読んでいる間に別の動画へ切り替わった

    const items = parseLiveChatJsonl(text);
    if (!items.length) {
      setStatus(`P${this.idx + 1}: チャットデータが見つかりませんでした（ファイル形式を確認してください）`, 'error');
      return;
    }

    this.clearChatReplayTimers();
    this.chatReplayItems = items;
    this.chatReplayIdx   = 0;
    setStatus(`P${this.idx + 1}: ${items.length}件のチャットを読み込みました`, 'ok');

    // お気に入り登録済みチャンネルの配信であれば、見つかったスタンプを辞書に記録し
    // 次回以降のライブチャットでも画像表示できるようにする
    const channelId = await resolveChannelIdForVideo(this.loadedId);
    if (channelId && cbFavorites.youtube.some(ch => ch.channelId === channelId)) {
      const allStamps = items.flatMap(it => it.stamps ?? []);
      registerStamps(channelId, allStamps);
      cbRenderStampDictList();
      cloudSync?.schedule();
    }
  }

  // 指定済みのフォルダにこの動画のチャットファイルがあれば読み込む。読み込みを始めたらtrueを返す
  async loadChatFromFolder(videoId, { ask = false } = {}) {
    const before = this.loadedId;
    let file = null;
    try {
      file = await findChatFile(videoId, { ask });
    } catch (err) {
      setStatus(`P${this.idx + 1}: チャットフォルダを読めませんでした: ${err.message}`, 'error');
    }
    if (!file || this.loadedId !== before) return false;
    this.loadChatReplayFile(file);
    return true;
  }

  // プレイリストをこのパネルで開き、リスト読み込みモードに入る。
  // loadFirst=falseなら先頭の動画を読み込まず、今の動画を残したまま一覧だけを使えるようにする
  enterPlaylistMode(playlistId, videos, { loadFirst = true } = {}) {
    this.playlistId     = playlistId;
    this.playlistVideos = videos;
    document.getElementById(`zap-bar-${this.idx}`).hidden = false;
    if (loadFirst) this.load(videos[0].videoId);
    this.updateZapPosLabel();
    this.renderZapPickList();
  }

  // 設定から復元したリスト読み込みモード（ページ再読み込み直後）は動画一覧をまだ持っていないため、遅延取得する
  async hydratePlaylistZapBar() {
    try {
      const videos = await cbFetchPlaylistVideos(this.playlistId);
      if (!videos.length) return;
      this.playlistVideos = videos;
      document.getElementById(`zap-bar-${this.idx}`).hidden = false;
      this.updateZapPosLabel();
      this.renderZapPickList();
    } catch {}
  }

  updateZapPosLabel() {
    const label = document.getElementById(`zap-pos-${this.idx}`);
    if (!label) return;
    if (!this.playlistVideos.length) { label.textContent = ''; return; }
    const idx = this.playlistVideos.findIndex(v => v.videoId === this.loadedId);
    label.textContent = `${idx >= 0 ? idx + 1 : '?'}/${this.playlistVideos.length}`;
  }

  // 前へ(-1)/次へ(+1)。現在の動画がリストに無ければ先頭扱いにする（末端でのラップアラウンドあり）
  zapPlaylist(delta) {
    const len = this.playlistVideos.length;
    if (!len) return;
    const curIdx = this.playlistVideos.findIndex(v => v.videoId === this.loadedId);
    const idx    = curIdx === -1 ? 0 : (curIdx + delta + len) % len;
    this.jumpToPlaylistVideo(this.playlistVideos[idx].videoId);
  }

  // 一覧（ドロップダウン／サムネイル一覧）から直接選んだ動画へジャンプする
  pickPlaylistVideo(videoId) {
    if (!this.playlistVideos.some(v => v.videoId === videoId)) return;
    this.jumpToPlaylistVideo(videoId);
  }

  jumpToPlaylistVideo(videoId) {
    document.getElementById(`url-${this.idx}`).value = videoId;
    this.load(videoId, { autoPlay: true });
    saveSettings({ [`p${this.idx}Url`]: videoId });
    this.updateZapPosLabel();
    this.renderZapPickList();
  }

  // 一覧選択ドロップダウン（番号+タイトルのみ、サムネイルは読み込まない軽量版）を再構築する。
  // サムネイル一覧がこのパネル用に開いている場合はそちらも合わせて再構築する
  renderZapPickList() {
    const select = document.getElementById(`zap-pick-select-${this.idx}`);
    if (!select) return;
    select.innerHTML = this.playlistVideos.map((v, i) =>
      `<option value="${escHtml(v.videoId)}">${i + 1}. ${escHtml(v.title)}</option>`
    ).join('');
    if (this.loadedId) select.value = this.loadedId;

    if (zapSheetIdx === this.idx) this.renderZapThumbList();
  }

  // サムネイル付き一覧（🖼ボタンで開いたときだけ構築＝画像はここで初めて読み込まれる）
  renderZapThumbList() {
    document.getElementById('zap-sheet-title').textContent = zapListName(this.playlistId);
    document.getElementById('zap-sheet-sub').textContent   = `P${this.idx + 1} で再生 · ${this.playlistVideos.length} 本`;
    document.getElementById('zap-sheet-list').innerHTML = this.playlistVideos.map((v, i) => {
      const current = v.videoId === this.loadedId;
      // このダッシュボードで見た分の再生状況（長さの分からない配信中・配信予定は対象外）
      const pos     = v.secs ? getPlaybackPosition(`youtube:${v.videoId}`) : null;
      const watched = !!pos && isWatched(pos, v.secs);
      const percent = watched ? 100 : pos ? Math.min(100, pos / v.secs * 100) : 0;
      return `
      <li>
        <button class="zap-item${current ? ' is-current' : ''}${watched ? ' is-watched' : ''}" data-video-id="${escHtml(v.videoId)}"${current ? ' aria-current="true"' : ''}>
          <span class="zap-item-no">${current ? '▶' : i + 1}</span>
          <span class="zap-item-thumb">
            ${v.thumbnailUrl ? `<img src="${escHtml(v.thumbnailUrl)}" alt="" loading="lazy">` : ''}
            ${v.badge ? `<span class="zap-item-badge${v.isLive ? ' is-live' : ''}">${escHtml(v.badge)}</span>` : ''}
            ${watched ? '<span class="zap-item-watched">視聴済み</span>' : ''}
            ${percent ? `<span class="zap-item-progress"><span style="width:${percent.toFixed(1)}%"></span></span>` : ''}
          </span>
          <span class="zap-item-text">
            <span class="zap-item-title">${escHtml(v.title)}</span>
            <span class="zap-item-channel">${escHtml(v.channel)}</span>
            <span class="zap-item-meta">${escHtml(v.meta)}</span>
          </span>
        </button>
      </li>`;
    }).join('');
  }

  // プレイリストの動画一覧を再取得する（YouTube側で中身を編集した場合に反映させるため）
  async refreshPlaylist() {
    if (!this.playlistId) return;
    setStatus(`P${this.idx + 1}: プレイリストを再取得中…`);
    try {
      const videos = await cbFetchPlaylistVideos(this.playlistId);
      if (!videos.length) { setStatus(`P${this.idx + 1}: プレイリストに動画が見つかりませんでした`, 'error'); return; }
      this.playlistVideos = videos;
      this.updateZapPosLabel();
      this.renderZapPickList();
      setStatus(`P${this.idx + 1}: プレイリストを更新しました（${videos.length}件）`, 'ok');
    } catch (err) {
      setStatus(`P${this.idx + 1}: プレイリストの再取得に失敗しました: ${err.message}`, 'error');
    }
  }

  // リスト読み込みモードを終了する（✕ボタン。現在再生中の動画自体はそのまま）
  exitPlaylistMode() {
    this.playlistId     = null;
    this.playlistVideos = [];
    document.getElementById(`zap-bar-${this.idx}`).hidden = true;
    document.getElementById(`zap-pick-row-${this.idx}`).hidden = true;
    if (zapSheetIdx === this.idx) closeZapSheet();
    saveSettings({ [`p${this.idx}PlaylistId`]: '' });
  }

  // 現在の再生位置に応じて、表示すべきチャットリプレイ項目をオーバーレイに追加する
  tickChatReplay() {
    if (!this.chatReplayItems.length) return;
    const t = this.player?.getCurrentTime?.();
    if (t == null) return;
    const nowMs = t * 1000;

    // 現在時刻までに表示されているべき件数を求める（巻き戻りにも対応するため毎回計算し直す）
    let correctIdx = 0;
    while (correctIdx < this.chatReplayItems.length && this.chatReplayItems[correctIdx].offsetMs <= nowMs) correctIdx++;

    if (correctIdx < this.chatReplayIdx) {
      // 巻き戻された（シークで過去に戻った）: 未来分は取り消し、無言でポインタだけ戻す
      this.clearChatReplayTimers();
      this.chatReplayIdx = correctIdx;
      return;
    }
    if (correctIdx === this.chatReplayIdx) return;

    // 新たに追いついた分を表示。間隔が空きすぎている場合は最大4秒までのずらし表示にする
    // （ライブチャットのバースト表示解消と同じ考え方）
    const newItems = this.chatReplayItems.slice(this.chatReplayIdx, correctIdx);
    this.chatReplayIdx = correctIdx;

    let cumulativeDelay = 0;
    newItems.forEach((item, i) => {
      const gap = i === 0 ? 0 : Math.min(4000, Math.max(0, item.offsetMs - newItems[i - 1].offsetMs));
      cumulativeDelay += gap;
      const timerId = setTimeout(() => {
        // 既存のライブチャット表示と同様、ユーザー名は表示せず本文のみを流す
        this.overlay.addComment(item.text, { color: item.color, avatarUrl: item.avatarUrl, stamps: item.stamps });
      }, cumulativeDelay);
      this.chatReplayTimers.push(timerId);
    });
  }

  destroy() {
    this._ytChat?.isRunning()   && this._ytChat.stop();
    this._twChat?.isConnected() && this._twChat.disconnect();
  }
}

// ===== パネル追加 / 削除 =====

function addPanel() {
  if (panels.length >= 4) { setStatus('パネルは最大4つまでです', 'error'); return; }
  const idx = panels.length;
  document.getElementById('stage').insertAdjacentHTML('beforeend', createPanelHTML(idx));

  const p = new PanelController(idx);
  panels.push(p);

  const defaultPlat = (idx === 1) ? 'twitch' : 'youtube';
  p.setPlatform(defaultPlat);

  bindPanelEvents(idx);

  // 新パネルを視覚的に末尾に配置
  const maxOrd = visualOrder.length > 0 ? Math.max(...visualOrder) : -1;
  visualOrder.push(maxOrd + 1);
  applyVisualOrder();

  refreshLayoutSelector();
  refreshSyncRefSelector();
  applyLayout(bestLayoutForCount(panels.length));
  saveSettings({ panelCount: panels.length, visualOrder: visualOrder.slice() });
}

function removePanel() {
  if (panels.length <= 1) { setStatus('パネルは最低1つ必要です', 'error'); return; }
  const idx = panels.length - 1;
  panels.pop().destroy();
  document.getElementById(`panel-${idx}`)?.remove();

  visualOrder.splice(idx, 1);
  applyVisualOrder();

  if (syncRefIdx >= panels.length) {
    syncRefIdx = panels.length - 1;
    saveSettings({ syncRefIdx });
  }

  refreshLayoutSelector();
  refreshSyncRefSelector();
  applyLayout(bestLayoutForCount(panels.length));
  saveSettings({ panelCount: panels.length, visualOrder: visualOrder.slice() });
}

// 枚数変更時にレイアウトが無効になった場合の既定値
function bestLayoutForCount(n) {
  const options = LAYOUT_OPTIONS[n] ?? [];
  const valid   = options.map(o => o.id);
  return valid.includes(currentLayout) ? currentLayout : (options[0]?.id ?? 'lp2-h');
}

// ===== レイアウト =====

function refreshLayoutSelector() {
  const sel     = document.getElementById('sel-layout');
  const options = LAYOUT_OPTIONS[panels.length] ?? [];
  sel.innerHTML = options.map(o =>
    `<option value="${o.id}"${o.id === currentLayout ? ' selected' : ''}>${o.label}</option>`
  ).join('');
}

function applyLayout(layoutId) {
  const stage = document.getElementById('stage');
  stage.className = `stage ${layoutId}`;
  currentLayout = layoutId;
  document.getElementById('sel-layout').value = layoutId;
  saveSettings({ layout: layoutId });
  refreshStageTemplate();
}

// ===== 画面の縮小/非表示（音声のみ再生） =====
// 👁 通常 → 🔈 縮小表示 → 🙈 非表示（他パネルへスペースを譲る） → 👁 通常 … の3状態トグル。
// 非表示を選んでも動画の再生自体は止まらない（display:none後もgetCurrentTime()が進み続けることを実機確認済み）。

function cycleScreenMode(idx) {
  const order = { normal: 'shrink', shrink: 'hidden', hidden: 'normal' };
  panels[idx].screenMode = order[panels[idx].screenMode] ?? 'normal';
  applyScreenMode(idx);
}

function applyScreenMode(idx) {
  const panel = document.getElementById(`panel-${idx}`);
  const mode  = panels[idx].screenMode;
  panel.classList.toggle('is-screen-shrink', mode === 'shrink');
  panel.classList.toggle('is-screen-hidden', mode === 'hidden');

  const btn = document.getElementById(`btn-screen-${idx}`);
  if (btn) {
    // 🔈等の音量系アイコンは隣接する🔊/🔇ミュートボタンと紛らわしいため使わない
    btn.textContent = mode === 'hidden' ? '🙈' : mode === 'shrink' ? '🔽' : '👁';
    btn.title = mode === 'hidden' ? '非表示中（音声のみ再生）。クリックで元に戻す'
              : mode === 'shrink' ? '縮小表示中（音声メイン）。クリックで非表示にする'
              : '画面を縮小（音声のみ再生に近づける）';
  }
  refreshStageTemplate();
}

// 非表示(hidden)のパネルが1つでもあれば、見た目の並び順(visualOrder)に沿って横1列の
// グリッドへ一時的に切り替える。非表示パネルは36px幅の帯として残し(復元ボタンを兼ねる)、
// それ以外のパネルが残りのスペースを均等に分け合う。
// lp3-l/lp3-rなど非対称レイアウトのnth-child配置は、この間だけ一時的に解除される。
// 非表示が1つも無ければ元のレイアウトCSSクラスにすべて任せる(通常時の見た目は変更なし)。
function refreshStageTemplate() {
  const stage = document.getElementById('stage');
  const anyHidden = panels.some(p => p.screenMode === 'hidden');

  if (!anyHidden) {
    stage.style.gridTemplateColumns = '';
    stage.style.gridTemplateRows    = '';
    panels.forEach((_, i) => {
      const el = document.getElementById(`panel-${i}`);
      if (el) { el.style.gridColumn = ''; el.style.gridRow = ''; }
    });
    return;
  }

  const byVisual = [...panels.keys()].sort((a, b) => (visualOrder[a] ?? a) - (visualOrder[b] ?? b));
  stage.style.gridTemplateColumns = byVisual
    .map(i => panels[i].screenMode === 'hidden' ? '36px' : '1fr')
    .join(' ');
  stage.style.gridTemplateRows = '1fr';
  panels.forEach((_, i) => {
    const el = document.getElementById(`panel-${i}`);
    if (el) { el.style.gridColumn = 'auto'; el.style.gridRow = 'auto'; }
  });
}

// ===== 同期基準セレクター =====

function refreshSyncRefSelector() {
  const sel = document.getElementById('sel-sync-ref');
  // 視覚位置順（小 → 大）に並べた内部インデックス列
  const byVisual = [...panels.keys()].sort((a, b) => (visualOrder[a] ?? a) - (visualOrder[b] ?? b));
  // 選択肢を視覚位置順で表示し、value には内部インデックスを保持
  sel.innerHTML = byVisual.map((internalIdx, visualPos) =>
    `<option value="${internalIdx}"${internalIdx === syncRefIdx ? ' selected' : ''}>P${visualPos + 1} 基準</option>`
  ).join('');
}

// ===== イベント バインド（パネル生成後に呼ぶ） =====

function bindPanelEvents(idx) {
  // 画面の縮小/非表示トグル（音声のみ再生）
  document.getElementById(`btn-screen-${idx}`).addEventListener('click', () => cycleScreenMode(idx));

  // プラットフォームスイッチ
  document.querySelectorAll(`[data-panel="${idx}"] .plat-btn`).forEach(btn => {
    btn.addEventListener('click', () => {
      panels[idx].setPlatform(btn.dataset.platform);
      saveSettings({ [`p${idx}Platform`]: btn.dataset.platform });
    });
  });

  // URL 入力プレビュー
  document.getElementById(`url-${idx}`).addEventListener('input', (e) => {
    const detected = detectPlatform(e.target.value.trim());
    if (detected) {
      document.querySelectorAll(`[data-panel="${idx}"] .plat-btn`).forEach(b =>
        b.classList.toggle('active', b.dataset.platform === detected)
      );
    }
  });

  // 読込ボタン
  document.getElementById(`btn-load-${idx}`).addEventListener('click', () => {
    const raw = document.getElementById(`url-${idx}`).value.trim();
    if (!raw) return;
    panels[idx].load(raw);
    saveSettings({ [`p${idx}Url`]: raw });
  });

  // 配信開始時刻
  document.getElementById(`start-${idx}`).addEventListener('change', (e) => {
    const secs = parseHMS(e.target.value);
    const ok   = secs !== null;
    e.target.classList.toggle('invalid', !ok && e.target.value !== '');
    if (ok) {
      panels[idx].startTimeSecs = secs;
      saveSettings({ [`p${idx}Start`]: e.target.value.trim() });
    }
  });

  // 自動取得ボタン
  document.getElementById(`btn-fetch-${idx}`).addEventListener('click', async () => {
    const panel = panels[idx];
    if (panel.platform !== 'youtube' || !panel.loadedId) {
      setStatus('先に YouTube 動画を読み込んでください', 'error'); return;
    }
    const apiKey = document.getElementById('yt-api-key').value.trim();
    if (!apiKey) {
      setStatus('⚙ 共通設定に YouTube API Key を入力してください', 'error'); return;
    }
    setStatus('配信開始時刻を取得中…');
    try {
      const result = await fetchYouTubeStartTime(panel.loadedId, apiKey);
      if (!result.time) {
        setStatus('配信開始時刻を取得できませんでした（ライブ配信・アーカイブ動画のみ対応）', 'error'); return;
      }
      const hms   = result.time;
      const label = result.type === 'scheduled' ? '配信予定時刻' : '配信開始時刻';
      document.getElementById(`start-${idx}`).value = hms;
      panels[idx].startTimeSecs = parseHMS(hms);
      saveSettings({ [`p${idx}Start`]: hms });
      setStatus(`${label}を取得: ${hms}（元データ UTC: ${result.raw}）`, 'ok');
    } catch (err) {
      setStatus(`取得エラー: ${err.message}`, 'error');
    }
  });

  // 微調整ボタン
  document.querySelectorAll(`.btn--ft[data-panel="${idx}"]`).forEach(btn => {
    btn.addEventListener('click', () => panels[idx].adjustStartTime(Number(btn.dataset.delta)));
  });

  // 音量スライダー・再生位置補正バーは排他表示（同時に開かない）にし、
  // どちらか片方でも開いていればシールドで iframe タッチを吸収する
  function updatePlayerOverlayShield() {
    const volBar   = document.getElementById(`vol-bar-${idx}`);
    const nudgeBar = document.getElementById(`nudge-bar-${idx}`);
    document.getElementById(`player-shield-${idx}`).hidden = volBar.hidden && nudgeBar.hidden;
  }

  // iOS: ミュートトグル / PC・Android: 音量スライダートグル
  const _muteBtn = document.getElementById(`btn-mute-${idx}`);
  if (isIOS) {
    _muteBtn.addEventListener('click', () => {
      panels[idx].setMuted(!panels[idx].isMuted);
    });
  } else {
    _muteBtn.textContent = '🔊';
    _muteBtn.title = '音量調整';
    // 隣に新設したミュート専用ボタン（既存の🔊ボタンとは独立。音量スライダーは開閉しない）
    document.getElementById(`btn-mute-quick-${idx}`).addEventListener('click', () => {
      panels[idx].setMuted(!panels[idx].isMuted);
    });
    _muteBtn.addEventListener('click', () => {
      const volBar   = document.getElementById(`vol-bar-${idx}`);
      const nudgeBar = document.getElementById(`nudge-bar-${idx}`);
      const opening  = volBar.hidden;
      if (opening) {
        nudgeBar.hidden = true;
        document.getElementById(`btn-nudge-${idx}`).classList.remove('is-nudge-open');
      }
      volBar.hidden = !opening;
      _muteBtn.classList.toggle('is-vol-open', !volBar.hidden);
      updatePlayerOverlayShield();
    });
  }

  // 再生位置の補正トグル（同期ズレをその場で直す）
  const _nudgeBtn = document.getElementById(`btn-nudge-${idx}`);
  _nudgeBtn.addEventListener('click', () => {
    const nudgeBar = document.getElementById(`nudge-bar-${idx}`);
    const volBar   = document.getElementById(`vol-bar-${idx}`);
    const opening  = nudgeBar.hidden;
    if (opening && !isIOS) {
      volBar.hidden = true;
      _muteBtn.classList.remove('is-vol-open');
    }
    nudgeBar.hidden = !opening;
    _nudgeBtn.classList.toggle('is-nudge-open', !nudgeBar.hidden);
    updatePlayerOverlayShield();
  });

  document.querySelectorAll(`.btn--nudge-adj[data-panel="${idx}"]`).forEach(btn => {
    btn.addEventListener('click', () => panels[idx].nudgePlayback(Number(btn.dataset.delta)));
  });

  // 折りたたみボタン
  document.getElementById(`btn-collapse-${idx}`).addEventListener('click', () => {
    const config    = document.getElementById(`panel-config-${idx}`);
    const btn       = document.getElementById(`btn-collapse-${idx}`);
    const collapsed = config.classList.toggle('is-collapsed');
    btn.textContent = collapsed ? '▼' : '▲';
    btn.title = collapsed ? 'ツールバーを展開' : 'ツールバーを折りたたむ';
  });

  // iOS: 初期ミュート状態をボタン UI に反映
  if (isIOS) panels[idx].setMuted(true);

  // PC・Android: 音量スライダーのイベント登録（表示はトグルボタンで制御）
  if (!isIOS) {
    document.getElementById(`vol-range-${idx}`).addEventListener('input', e => {
      const vol = Number(e.target.value);
      document.getElementById(`vol-label-${idx}`).textContent = vol + '%';
      panels[idx].setVolume(vol);
      if (vol > 0 && panels[idx].isMuted) panels[idx].setMuted(false);
    });
  }

  // モバイル（幅 640px 以下）ではデフォルトでツールバーを折りたたむ
  if (window.matchMedia('(max-width: 640px)').matches) {
    document.getElementById(`panel-config-${idx}`).classList.add('is-collapsed');
    document.getElementById(`btn-collapse-${idx}`).textContent = '▼';
    document.getElementById(`btn-collapse-${idx}`).title = 'ツールバーを展開';
  }

  // ドラッグ並び替え
  setupPanelDrag(idx);

  // チャットボタン
  document.getElementById(`btn-chat-${idx}`).addEventListener('click', () => {
    const panel = panels[idx];
    const chat  = panel.getOrCreateChat();
    if (panel.platform === 'youtube') {
      if (chat.isRunning()) { chat.stop(); return; }
      if (!panel.loadedId) { setStatus('先に YouTube 動画を読み込んでください', 'error'); return; }
      chat.updateApiKey(document.getElementById('yt-api-key').value.trim());
      // スタンプ辞書の照合用にチャンネルIDを解決する（非同期・チャット開始をブロックしない）
      resolveChannelIdForVideo(panel.loadedId).then(id => { panel.liveChatChannelId = id; });
      chat.start(panel.loadedId);
    } else {
      if (chat.isConnected()) { chat.disconnect(); return; }
      if (!panel.loadedId)   { setStatus('先に Twitch チャンネルを読み込んでください', 'error'); return; }
      chat.connect(panel.loadedId);
    }
  });

  // コメントボタン（YouTubeのみ）
  function setCommentsOpen(open) {
    document.getElementById(`comments-panel-${idx}`).hidden = !open;
    document.getElementById(`btn-comments-${idx}`).classList.toggle('is-active', open);
  }

  document.getElementById(`btn-comments-${idx}`).addEventListener('click', async () => {
    const opening = document.getElementById(`comments-panel-${idx}`).hidden;
    setCommentsOpen(opening);
    if (opening && !panels[idx].commentsLoaded) {
      await panels[idx].loadComments(true);
    }
  });

  document.getElementById(`btn-comments-close-${idx}`).addEventListener('click', () => {
    setCommentsOpen(false);
  });

  document.getElementById(`btn-comments-more-${idx}`).addEventListener('click', () => {
    panels[idx].loadComments(false);
  });

  // コメント本文中のタイムスタンプリンクのクリック（イベント委任）
  document.getElementById(`comments-list-${idx}`).addEventListener('click', (e) => {
    const link = e.target.closest('.comment-ts');
    if (!link) return;
    e.preventDefault();
    const pi   = Number(link.dataset.panel);
    const secs = Number(link.dataset.secs);
    panels[pi].player?.seekTo(secs);
    setStatus(`P${pi + 1} を ${formatHMS(secs)} にジャンプしました`, 'ok');
  });

  // チャットJSON読込（yt-dlp連携）ボタン → 指定フォルダにあればそれを使い、なければ隠しファイル入力をトリガー。
  // すでに読み込み済みなら、別のファイルを選び直せるようファイル選択を開く
  document.getElementById(`btn-chat-replay-${idx}`).addEventListener('click', async () => {
    const panel   = panels[idx];
    const videoId = targetVideoId(idx);
    const already = videoId === panel.loadedId && panel.chatReplayItems.length > 0;
    if (chatFolderName() && videoId && !already && await panel.loadChatFromFolder(videoId, { ask: true })) return;
    document.getElementById(`chat-replay-file-${idx}`).click();
  });
  document.getElementById(`chat-replay-file-${idx}`).addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) panels[idx].loadChatReplayFile(file);
  });

  document.getElementById(`btn-chat-create-${idx}`).addEventListener('click', () => sendUrlForChatFile(idx));

  // リスト読み込みモード（ザッピング）
  document.getElementById(`btn-zap-prev-${idx}`).addEventListener('click', () => panels[idx].zapPlaylist(-1));
  document.getElementById(`btn-zap-next-${idx}`).addEventListener('click', () => panels[idx].zapPlaylist(1));
  document.getElementById(`btn-zap-refresh-${idx}`).addEventListener('click', () => panels[idx].refreshPlaylist());
  document.getElementById(`btn-zap-exit-${idx}`).addEventListener('click', () => panels[idx].exitPlaylistMode());

  // 一覧から直接選ぶ（📋）: ドロップダウン行の開閉
  document.getElementById(`btn-zap-pick-${idx}`).addEventListener('click', () => {
    const row     = document.getElementById(`zap-pick-row-${idx}`);
    const opening = row.hidden;
    row.hidden = !opening;
    if (opening) panels[idx].renderZapPickList();
  });
  document.getElementById(`zap-pick-select-${idx}`).addEventListener('change', (e) => {
    panels[idx].pickPlaylistVideo(e.target.value);
  });

  // サムネイル付き一覧（🖼）: 押したときだけ画像を読み込む
  document.getElementById(`btn-zap-thumb-${idx}`).addEventListener('click', () => openZapSheet(idx));
}

// ===== サムネイル付き一覧（全パネル共通の1枚を使い回す） =====

let zapSheetIdx = null; // 一覧を開いているパネルのインデックス（閉じているときはnull）
const zapSheet = document.getElementById('zap-sheet');

function openZapSheet(idx) {
  zapSheetIdx = idx;
  panels[idx].renderZapThumbList();
  if (!zapSheet.open) zapSheet.showModal();
  document.getElementById('zap-sheet-list').scrollTop = 0;
  zapSheet.querySelector('.is-current')?.scrollIntoView({ block: 'center' });
}

function closeZapSheet() { zapSheet.close(); }

function zapListName(playlistId) {
  if (!isNewUploadsId(playlistId)) {
    return cbFavorites.playlists.find(p => p.playlistId === playlistId)?.name || '再生リスト';
  }
  const groupId = playlistId.slice(NEW_UPLOADS_PREFIX.length);
  const group   = groupId === 'none' ? '未分類' : cbGroups.youtube.find(g => g.id === groupId)?.name;
  return group ? `新着動画（${group}）` : '新着動画';
}

zapSheet.addEventListener('close', () => { zapSheetIdx = null; });
document.getElementById('zap-sheet-close').addEventListener('click', closeZapSheet);
zapSheet.addEventListener('click', (e) => {
  if (e.target === zapSheet) { closeZapSheet(); return; } // 一覧の外側（背景）を押した
  const item = e.target.closest('.zap-item');
  if (!item) return;
  const panel = panels[zapSheetIdx];
  closeZapSheet();
  panel.pickPlaylistVideo(item.dataset.videoId);
});

// ===== ドラッグ並び替え =====

function setupPanelDrag(idx) {
  const panelEl = document.getElementById(`panel-${idx}`);
  const handle  = panelEl.querySelector('.btn--drag-handle');

  // ハンドルを押したときだけパネルをドラッグ可能にする
  handle.addEventListener('mousedown', () => {
    panelEl.setAttribute('draggable', 'true');
  });

  panelEl.addEventListener('dragstart', (e) => {
    dragPanelIdx = idx;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(idx)); // Firefox 対応
    // setTimeoutで描画後にクラス適用（Ghost imageが透明にならないよう）
    setTimeout(() => panelEl.classList.add('is-dragging'), 0);
  });

  panelEl.addEventListener('dragend', () => {
    dragPanelIdx = null;
    panelEl.setAttribute('draggable', 'false');
    panelEl.classList.remove('is-dragging');
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('is-drag-over'));
  });

  panelEl.addEventListener('dragover', (e) => {
    if (dragPanelIdx === null || dragPanelIdx === idx) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!panelEl.classList.contains('is-drag-over')) {
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('is-drag-over'));
      panelEl.classList.add('is-drag-over');
    }
  });

  panelEl.addEventListener('dragleave', (e) => {
    if (!panelEl.contains(e.relatedTarget)) {
      panelEl.classList.remove('is-drag-over');
    }
  });

  panelEl.addEventListener('drop', (e) => {
    e.preventDefault();
    panelEl.classList.remove('is-drag-over');
    if (dragPanelIdx !== null && dragPanelIdx !== idx) {
      swapPanelVisualOrder(dragPanelIdx, idx);
    }
  });
}

// ===== ユーティリティ =====

function setStatus(msg, type = 'info') {
  const el = document.getElementById('status-msg');
  el.textContent = msg;
  el.style.color = type === 'error' ? '#f87171'
                 : type === 'ok'    ? '#4ade80'
                 : '#9ca3af';
}

function setValue(id, val) {
  const el = document.getElementById(id);
  if (el && val) el.value = val;
}

function updateChatBtn(panelIdx, status, platformName) {
  const btn = document.getElementById(`btn-chat-${panelIdx}`);
  if (status === 'live') {
    btn.textContent = 'チャット停止';
    btn.classList.add('is-live');
    setStatus(`P${panelIdx + 1} ${platformName} チャット受信中`, 'ok');
  } else if (status === 'connecting') {
    btn.textContent = '接続中…';
    btn.classList.remove('is-live');
  } else {
    btn.textContent = 'チャット開始';
    btn.classList.remove('is-live');
  }
}

function detectPlatform(raw) {
  try {
    const url = new URL(raw);
    if (url.hostname.endsWith('youtu.be') || url.hostname.includes('youtube.com')) return 'youtube';
    if (url.hostname.includes('twitch.tv')) return 'twitch';
  } catch {}
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return 'youtube';
  if (/^[A-Za-z0-9_]{1,25}$/.test(raw)) return 'twitch';
  return null;
}

function parseYouTubeId(raw) {
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  try {
    const url = new URL(raw);
    if (url.hostname.endsWith('youtu.be'))
      return url.pathname.slice(1).split('/')[0] || null;
    if (url.hostname.includes('youtube.com'))
      return url.searchParams.get('v')
        || url.pathname.match(/\/(live|shorts|embed)\/([A-Za-z0-9_-]{11})/)?.[2]
        || null;
  } catch {}
  return null;
}

// これから見ようとしている動画のID。読み込む前の動画でも使えるよう、URL欄を優先する。
// リスト読み込みモードではURL欄がプレイリストのURLのことがあるため、再生中の動画を使う
function targetVideoId(idx) {
  const panel   = panels[idx];
  const typedId = parseYouTubeId(document.getElementById(`url-${idx}`).value.trim());
  return (!panel.playlistId && typedId) || panel.loadedId || typedId;
}

// チャットファイルを作るアプリ（Android: Seal / PC: get-live-chat）へ動画のURLを渡す
async function sendUrlForChatFile(idx) {
  const label   = `P${idx + 1}`;
  const videoId = targetVideoId(idx);
  if (!videoId) {
    setStatus(`${label}: 先にYouTubeの動画URLを入力してください`, 'error');
    return;
  }
  const url = `https://www.youtube.com/watch?v=${videoId}`;

  // 「PC版サイト」表示ではUAからAndroidと分からないため、主な操作がタッチかどうかでも判定する
  const isPhone = isAndroid || matchMedia('(pointer: coarse)').matches;
  let reason = '';
  if (isPhone) {
    try {
      await navigator.share({ url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return; // 共有画面を閉じただけ
      reason = `（共有画面を開けませんでした: ${err.name}）`;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    setStatus(`${label}: 動画のURLをコピーしました。${isPhone ? `Sealに貼り付けてください${reason}` : 'get-live-chat を実行してください'}`, 'ok');
  } catch {
    setStatus(`${label}: URLをコピーできませんでした: ${url}`, 'error');
  }
}

function parseTwitchInput(raw) {
  try {
    const url = new URL(raw);
    if (url.hostname.includes('twitch.tv')) {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'videos') return { id: parts[1], type: 'video' };
      if (parts[0])              return { id: parts[0], type: 'channel' };
    }
  } catch {}
  if (/^[A-Za-z0-9_]{1,25}$/.test(raw)) return { id: raw, type: 'channel' };
  return null;
}

function formatHMS(totalSecs) {
  const t = Math.floor(Math.abs(totalSecs));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
}

// ISO日時 → "3か月前" のような相対表記
function formatTimeAgo(iso) {
  const secs = (Date.now() - Date.parse(iso)) / 1000;
  if (!(secs >= 0)) return '';
  const units = [['年', 31536000], ['か月', 2592000], ['週間', 604800], ['日', 86400], ['時間', 3600], ['分', 60]];
  const unit  = units.find(([, len]) => secs >= len);
  return unit ? `${Math.floor(secs / unit[1])}${unit[0]}前` : 'たった今';
}

function parseHMS(str) {
  if (!str?.trim()) return null;
  const parts = str.trim().split(':').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n) || n < 0)) return null;
  const [h, m, s] = parts;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

// ===== 再生位置の引き継ぎ（レジューム再生） =====

const PLAYBACK_POS_KEY = 'mss-playback-positions';
const PLAYBACK_POS_MAX = 1000; // 保存件数の上限（超えたら古い順に削除）
const PLAYBACK_POS_MIN = 15;  // これ未満の再生位置は保存しない（最初からとほぼ同じため）
const PLAYBACK_POLL_MS = 5000;

function loadPlaybackPositions() {
  try { return JSON.parse(localStorage.getItem(PLAYBACK_POS_KEY) || '{}'); } catch { return {}; }
}

function getPlaybackPosition(key) {
  if (!key) return null;
  const pos = loadPlaybackPositions()[key]?.pos;
  return (typeof pos === 'number' && pos > 0) ? pos : null;
}

function savePlaybackPosition(key, pos) {
  if (!key || pos < PLAYBACK_POS_MIN) return;
  try {
    const all = loadPlaybackPositions();
    all[key] = { pos, at: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > PLAYBACK_POS_MAX) {
      keys.sort((a, b) => all[a].at - all[b].at);
      for (const k of keys.slice(0, keys.length - PLAYBACK_POS_MAX)) delete all[k];
    }
    localStorage.setItem(PLAYBACK_POS_KEY, JSON.stringify(all));
  } catch {}
}

// 見終わったとみなすか。残りが長さの5%未満（最短5秒・最長30秒）なら、エンディング中とみて視聴済みにする。
// 視聴済みの動画は続きからではなく最初から再生する
function isWatched(pos, duration) {
  return duration - pos < Math.min(30, Math.max(5, duration * 0.05));
}

// "PT1H2M3S" → 3723（YouTubeのISO8601動画長）
function isoDurationToSeconds(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

// "1h2m3s" → 3723（TwitchのVOD長。時間・分が無い場合もある）
function twitchDurationToSeconds(str) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(str || '');
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

async function cbFetchYouTubeDuration(videoId) {
  const apiKey = settings.ytApiKey;
  if (!apiKey) return null;
  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'contentDetails');
    url.searchParams.set('id', videoId);
    url.searchParams.set('key', apiKey);
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return isoDurationToSeconds(data.items?.[0]?.contentDetails?.duration);
  } catch { return null; }
}

async function cbFetchTwitchVodDuration(videoId) {
  const token    = localStorage.getItem('mss-tw-token');
  const clientId = settings.twClientId;
  if (!token || !clientId) return null;
  try {
    const data = await cbTwitchFetch(`https://api.twitch.tv/helix/videos?id=${encodeURIComponent(videoId)}`, token, clientId);
    return twitchDurationToSeconds(data.data?.[0]?.duration);
  } catch { return null; }
}

// 保存済み再生位置が動画の終盤（isWatched）なら見終わった扱いにしてレジュームさせない。
// 動画の長さが取得できない場合は安全側に倒してそのままレジュームする
async function cbResolveResumePosition(platform, id, savedPos) {
  if (!savedPos) return 0;
  const duration = platform === 'youtube'
    ? await cbFetchYouTubeDuration(id)
    : await cbFetchTwitchVodDuration(id);
  if (duration != null && isWatched(savedPos, duration)) return 0;
  return savedPos;
}

// パネルで再生中の動画（resumeKey が設定されているもの＝ライブ以外）の再生位置を定期的に保存する
setInterval(() => {
  for (const p of panels) {
    if (!p.resumeKey) continue;
    const t = p.player?.getCurrentTime?.();
    if (typeof t === 'number' && t > 0) savePlaybackPosition(p.resumeKey, t);
  }
}, PLAYBACK_POLL_MS);

// チャットJSON読込（yt-dlp連携）: 再生位置に応じて表示すべきチャットを追加していく
setInterval(() => {
  for (const p of panels) p.tickChatReplay();
}, 1000);

// ===== YouTube 配信開始時刻の自動取得 =====

async function fetchYouTubeStartTime(videoId, apiKey) {
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('id', videoId);
  url.searchParams.set('part', 'liveStreamingDetails');
  url.searchParams.set('key', apiKey);

  const res = await fetch(url);
  if (res.status === 403) throw new Error('API キーが無効または権限不足です');
  if (!res.ok)            throw new Error(`HTTP ${res.status}`);

  const data = await res.json();
  const ld = data.items?.[0]?.liveStreamingDetails;
  if (!ld) return { time: null, type: 'none' };

  const startTime  = ld.actualStartTime ?? ld.scheduledStartTime ?? null;
  if (!startTime) return { time: null, type: 'none' };

  const isScheduled = !ld.actualStartTime && !!ld.scheduledStartTime;
  const d = new Date(startTime);
  if (isNaN(d.getTime())) return { time: null, type: 'none' };

  const hms = [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map(n => String(n).padStart(2, '0')).join(':');
  return { time: hms, type: isScheduled ? 'scheduled' : 'actual', raw: startTime };
}

// ===== 初期化 =====

async function init() {
  settings = await loadSettings();
  await restoreChatFolder();
  renderChatFolder();

  // GitHub Pages での relay URL 自動設定
  if (location.hostname.endsWith('github.io') && !settings.ytRelayUrl && !settings.twRelayUrl) {
    const parts    = location.pathname.split('/');
    const repoBase = location.origin + '/' + parts[1] + '/';
    settings.ytRelayUrl = repoBase + 'youtube-relay/relay.html';
    settings.twRelayUrl = repoBase + 'twitch-relay/relay.html';
    settings.twParent   = location.hostname;
    await saveSettings({
      ytRelayUrl: settings.ytRelayUrl,
      twRelayUrl: settings.twRelayUrl,
      twParent:   settings.twParent,
    });
  }

  // 共通設定フォームを復元
  setValue('yt-api-key',   settings.ytApiKey);
  setValue('yt-relay-url', settings.ytRelayUrl);
  setValue('tw-parent',    settings.twParent);
  setValue('tw-relay-url', settings.twRelayUrl);
  setValue('tw-client-id', settings.twClientId);
  applyForceDesktop(!!settings.forceDesktop);
  renderTwBlockLinks();
  // 横画面強制ロックはユーザー操作(クリック)なしでは取得できないため、ここではボタンの
  // 見た目だけ復元する（実際のロックは起動時には行わず、ユーザーに再度ボタンを押してもらう）
  document.getElementById('btn-force-landscape')?.classList.toggle('is-active', !!settings.forceLandscape);

  // 同期基準
  syncRefIdx = Math.min(settings.syncRefIdx ?? 0, (settings.panelCount ?? 2) - 1);

  // パネルを動的生成
  const count = Math.max(1, Math.min(4, settings.panelCount ?? 2));
  for (let i = 0; i < count; i++) {
    document.getElementById('stage').insertAdjacentHTML('beforeend', createPanelHTML(i));
    const p = new PanelController(i);
    panels.push(p);

    const platform = settings[`p${i}Platform`] || (i === 1 ? 'twitch' : 'youtube');
    p.setPlatform(platform);

    setValue(`url-${i}`,   settings[`p${i}Url`]);
    setValue(`start-${i}`, settings[`p${i}Start`]);

    const secs = parseHMS(settings[`p${i}Start`]);
    if (secs !== null) {
      p.startTimeSecs = secs;
    }

    // リスト読み込みモードの復元（動画一覧はまだ取得せず、実際に読込したタイミングで遅延取得する）
    if (settings[`p${i}PlaylistId`]) p.playlistId = settings[`p${i}PlaylistId`];

    bindPanelEvents(i);
  }

  // パネル表示順を復元
  const savedOrder = settings.visualOrder;
  if (Array.isArray(savedOrder) && savedOrder.length === panels.length) {
    visualOrder = savedOrder.slice();
  } else {
    visualOrder = Array.from({ length: panels.length }, (_, i) => i);
  }
  applyVisualOrder();

  // レイアウト
  currentLayout = settings.layout ?? 'lp2-h';
  refreshLayoutSelector();
  refreshSyncRefSelector();
  applyLayout(bestLayoutForCount(panels.length));

  // URL パラメーター経由のインポート（Android でリンクを開いたとき）
  // ※ パネル生成後に実行することで cbOpen() 内の P1〜P4 ボタンが正しく描画される
  const _importParam = new URLSearchParams(location.search).get('import-ch');
  if (_importParam) {
    const added = cbImport(_importParam);
    if (added > 0) {
      cbSetStatus(`${added} チャンネルを取り込みました`, 'ok');
      cbOpen();
    } else if (added === 0) {
      cbSetStatus('すべてのチャンネルは既に登録済みです', 'info');
    } else {
      cbSetStatus('チャンネルデータの読み込みに失敗しました', 'error');
    }
    history.replaceState(null, '', location.pathname);
  }
}

// ===== ヘッダーのイベント =====

// ＋ パネル追加
document.getElementById('btn-panel-add').addEventListener('click', addPanel);

// ↺ 並び順リセット
document.getElementById('btn-order-reset').addEventListener('click', () => {
  visualOrder = Array.from({ length: panels.length }, (_, i) => i);
  applyVisualOrder();
  refreshSyncRefSelector();
  saveSettings({ visualOrder: visualOrder.slice() });
  setStatus('パネルの並び順をリセットしました', 'ok');
});

// － パネル削除
document.getElementById('btn-panel-remove').addEventListener('click', removePanel);

// レイアウト選択
document.getElementById('sel-layout').addEventListener('change', (e) => {
  applyLayout(e.target.value);
});

// 同期基準選択
document.getElementById('sel-sync-ref').addEventListener('change', (e) => {
  syncRefIdx = Number(e.target.value);
  saveSettings({ syncRefIdx });
});

// シーク後、再生を再開するまでの待機時間。シークすると再バッファリングが入るため、
// 同期先だけでなく基準側も同じだけシーク→一時停止させて足並みを揃え、
// 双方の再バッファリングが落ち着いた頃合いで同時に再生を再開してラグによるズレを抑える
const SYNC_RESUME_DELAY_MS = 1200;

// 同期ボタン
document.getElementById('btn-sync').addEventListener('click', () => {
  const refPanel = panels[syncRefIdx];
  if (!refPanel.player?.isReady()) {
    setStatus(`P${syncRefIdx + 1} が未準備です（動画を読み込んで再生してください）`, 'error'); return;
  }
  if (refPanel.startTimeSecs == null) {
    setStatus(`P${syncRefIdx + 1} の配信開始時刻が未設定です`, 'error'); return;
  }
  const refPos = refPanel.player.getCurrentTime();
  if (refPos === null) {
    setStatus('再生位置を取得できませんでした（しばらく再生してから再試行してください）', 'error'); return;
  }

  const realTimeSecs = refPanel.startTimeSecs + refPos;
  const targets = [];
  const skipped = [];

  panels.forEach((p, i) => {
    if (i === syncRefIdx) return;
    if (!p.player?.isReady())      { skipped.push(`P${i+1}未準備`); return; }
    if (p.startTimeSecs == null)   { skipped.push(`P${i+1}時刻未設定`); return; }
    const targetPos = realTimeSecs - p.startTimeSecs;
    if (targetPos < 0)             { skipped.push(`P${i+1}時刻前`); return; }
    targets.push({ panel: p, targetPos });
  });

  const suffix = skipped.length ? `（スキップ: ${skipped.join(', ')}）` : '';
  if (targets.length === 0) {
    setStatus(`同期できるパネルがありませんでした ${suffix}`, 'error');
    return;
  }

  // 基準側もシークし直すことで、同期先と同じタイミングで再バッファリングを発生させる
  // （基準側だけ再生し続けると、その間に同期先が読み込みで遅れた分がそのままズレになる）
  refPanel.player.pause();
  refPanel.player.seekTo(refPos);
  targets.forEach(({ panel, targetPos }) => {
    panel.player.pause();
    panel.player.seekTo(targetPos);
  });

  setStatus(`P${syncRefIdx + 1} 基準で ${targets.length} パネルを同期中…`);

  setTimeout(() => {
    refPanel.player.play();
    targets.forEach(({ panel }) => panel.player.play());
    setStatus(`P${syncRefIdx + 1} 基準で ${targets.length} パネルを同期しました${suffix}`, 'ok');
  }, SYNC_RESUME_DELAY_MS);
});

// 全読込ボタン
document.getElementById('btn-load-all').addEventListener('click', () => {
  let loaded = 0;
  panels.forEach((p, i) => {
    const raw = document.getElementById(`url-${i}`).value.trim();
    if (!raw) return;
    p.load(raw);
    saveSettings({ [`p${i}Url`]: raw });
    loaded++;
  });
  if (loaded === 0) setStatus('読み込む URL がありません', 'error');
  else setStatus(`${loaded} パネルを読み込み中…`);
});

// 全再生ボタン
document.getElementById('btn-play-all').addEventListener('click', () => {
  let played = 0;
  panels.forEach(p => {
    if (!p.player?.isReady()) return;
    p.player.play();
    played++;
  });
  if (played === 0) setStatus('再生できるパネルがありません（動画を読み込んでください）', 'error');
  else setStatus(`${played} パネルを再生しました`);
});

// 全チャット開始ボタン
document.getElementById('btn-chat-all').addEventListener('click', () => {
  let started = 0;
  panels.forEach((p, i) => {
    const chat = p.getOrCreateChat();
    if (p.platform === 'youtube') {
      if (chat.isRunning() || !p.loadedId) return;
      chat.updateApiKey(document.getElementById('yt-api-key').value.trim());
      chat.start(p.loadedId);
      started++;
    } else {
      if (chat.isConnected() || !p.loadedId) return;
      chat.connect(p.loadedId);
      started++;
    }
  });
  if (started === 0) setStatus('チャットを開始できるパネルがありません（動画を先に読み込んでください）', 'error');
  else setStatus(`${started} パネルのチャットを開始しました`, 'ok');
});

// ⛶ 全画面トグル（アプリ UI + ブラウザ全画面を連動）
function setFullscreen(on) {
  document.body.classList.toggle('is-fullscreen', on);
  if (on) {
    cbClose();
    if (document.fullscreenEnabled && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } else {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }
}

document.getElementById('btn-fullscreen').addEventListener('click', () => {
  setFullscreen(!document.body.classList.contains('is-fullscreen'));
});

document.getElementById('btn-exit-fullscreen').addEventListener('click', () => {
  setFullscreen(false);
});

document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.key === 'f' || e.key === 'F') setFullscreen(!document.body.classList.contains('is-fullscreen'));
  if (e.key === 'Escape') setFullscreen(false);

  // 1〜4: その位置のパネルを次の動画へ / Shift+1〜4: 前の動画へ（リスト読み込みモード中のみ）
  const digit = /^Digit([1-4])$/.exec(e.code);
  if (digit && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const byVisual = [...panels.keys()].sort((a, b) => (visualOrder[a] ?? a) - (visualOrder[b] ?? b));
    panels[byVisual[digit[1] - 1]]?.zapPlaylist(e.shiftKey ? -1 : 1);
  }
});

// ⛶ ブラウザ全画面（アドレスバー非表示）
const btnNativeFs = document.getElementById('btn-native-fs');

if (!document.fullscreenEnabled) {
  // iOS Safari は requestFullscreen 非対応のため非表示
  btnNativeFs.hidden = true;
} else {
  btnNativeFs.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  });

  document.addEventListener('fullscreenchange', () => {
    btnNativeFs.classList.toggle('is-open', !!document.fullscreenElement);
    // ブラウザ側でフルスクリーンが解除されたとき（Android の戻るボタン等）UI も追従
    if (!document.fullscreenElement) {
      document.body.classList.remove('is-fullscreen');
    }
  });
}

// ⚙ 共通設定トグル
document.getElementById('btn-settings').addEventListener('click', () => {
  const el  = document.getElementById('global-settings');
  const btn = document.getElementById('btn-settings');
  el.hidden = !el.hidden;
  btn.classList.toggle('is-open', !el.hidden);
  if (!el.hidden) cloudSync?.prepare();
});

// 共通設定の変更を保存
document.getElementById('yt-api-key').addEventListener('change', (e) => {
  settings.ytApiKey = e.target.value.trim();
  saveSettings({ ytApiKey: settings.ytApiKey });
  panels.forEach(p => p._ytChat?.updateApiKey(settings.ytApiKey));
});

document.getElementById('yt-relay-url').addEventListener('change', (e) => {
  settings.ytRelayUrl = e.target.value.trim();
  saveSettings({ ytRelayUrl: settings.ytRelayUrl });
  panels.forEach(p => p._ytPlayer?.setRelayUrl(settings.ytRelayUrl));
});

document.getElementById('tw-parent').addEventListener('change', (e) => {
  settings.twParent = e.target.value.trim() || 'localhost';
  saveSettings({ twParent: settings.twParent });
  panels.forEach(p => p._twPlayer?.setParent(settings.twParent));
});

document.getElementById('tw-relay-url').addEventListener('change', (e) => {
  settings.twRelayUrl = e.target.value.trim();
  saveSettings({ twRelayUrl: settings.twRelayUrl });
  panels.forEach(p => p._twPlayer?.setRelayUrl(settings.twRelayUrl));
});

document.getElementById('tw-client-id').addEventListener('change', (e) => {
  settings.twClientId = e.target.value.trim();
  saveSettings({ twClientId: settings.twClientId });
});

// PC表示を強制: viewportの幅を固定し、実際の画面幅に関わらずCSSのモバイル用@mediaを発火させないようにする
// （XREAL等の外部ディスプレイにスマホ画面をそのままミラーリングしている場合、ブラウザからは
//  依然としてスマホの狭い解像度に見えるため、通常の判定では自動的にPC表示に切り替わらない。
//  モバイルブラウザの「デスクトップ用サイトをリクエスト」と同じ仕組み）
const FORCE_DESKTOP_VIEWPORT = 'width=1024, viewport-fit=cover';
const NORMAL_VIEWPORT        = 'width=device-width, initial-scale=1.0, viewport-fit=cover';

function applyForceDesktop(enabled) {
  document.querySelector('meta[name="viewport"]').setAttribute('content',
    enabled ? FORCE_DESKTOP_VIEWPORT : NORMAL_VIEWPORT);
  document.getElementById('btn-force-desktop').classList.toggle('is-active', enabled);
}

// Twitchの埋め込みプレイヤー内のリンクを開かない設定（読み込み時に反映されるため、読み込み直しが必要）
function renderTwBlockLinks() {
  document.getElementById('btn-tw-block-links').classList.toggle('is-active', !!settings.twBlockLinks);
}

document.getElementById('btn-tw-block-links').addEventListener('click', () => {
  settings.twBlockLinks = !settings.twBlockLinks;
  renderTwBlockLinks();
  saveSettings({ twBlockLinks: settings.twBlockLinks });
  setStatus(`Twitchのリンクを${settings.twBlockLinks ? '開かない' : '開く'}設定にしました。表示中のTwitchは「読込」を押し直すと反映されます`, 'ok');
});

document.getElementById('btn-force-desktop').addEventListener('click', () => {
  settings.forceDesktop = !settings.forceDesktop;
  applyForceDesktop(settings.forceDesktop);
  saveSettings({ forceDesktop: settings.forceDesktop });
});

// 横画面を強制: Screen Orientation API で画面回転を横向きに固定する。
// XREAL等の外部ディスプレイにスマホをミラーリングしている場合、スマホ本体は物理的に
// 回転しないため、全画面表示が縦のまま固定されてしまうことがある。この固定(lock)は
// Android Chromeでは全画面表示中でないと失敗するため、有効化時は併せて全画面表示も要求する。
const btnForceLandscape = document.getElementById('btn-force-landscape');

if (!screen.orientation?.lock) {
  // Screen Orientation API 非対応のブラウザ（iOS Safari等）では機能しないため非表示
  btnForceLandscape.hidden = true;
} else {
  // 実際にロックできた/できなかった結果をそのままsettings.forceLandscape・ボタンの見た目に反映する
  // （楽観的にONと表示してしまうと、失敗時にユーザーが「オンになっているのに横にならない」と誤認するため）
  async function applyForceLandscape(enabled) {
    if (!enabled) {
      settings.forceLandscape = false;
      btnForceLandscape.classList.remove('is-active');
      try { screen.orientation.unlock?.(); } catch {}
      return;
    }
    try {
      if (document.fullscreenEnabled && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
      await screen.orientation.lock('landscape');
      settings.forceLandscape = true;
      btnForceLandscape.classList.add('is-active');
    } catch {
      settings.forceLandscape = false;
      btnForceLandscape.classList.remove('is-active');
      setStatus('横画面の固定に失敗しました。全画面表示中に再度お試しください', 'error');
    }
  }

  btnForceLandscape.addEventListener('click', async () => {
    await applyForceLandscape(!settings.forceLandscape);
    saveSettings({ forceLandscape: settings.forceLandscape });
  });

  // 全画面表示が解除されるとロック自体がブラウザ側で自動解除されるため、ボタンの見た目も追従させる
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && settings.forceLandscape) {
      settings.forceLandscape = false;
      btnForceLandscape.classList.remove('is-active');
      saveSettings({ forceLandscape: false });
    }
  });
}

init().catch(console.error);

// ===== チャンネルブラウザ =====

const CB_STORAGE_KEY = 'multi-stream-sync-favorites';
let cloudSync = null; // PCとスマホの共有（ファイル末尾で用意する）

// お気に入りデータ（ライブ状態はメモリのみ、永続化しない）
let cbFavorites    = { youtube: [], twitch: [], playlists: [] };
let cbYtLiveSorted = false;
let cbTwLiveSorted = false;

// チャンネルのグループ分け（タブ）。プレイリストはグループ分け非対応
let cbGroups       = { youtube: [], twitch: [] };          // [{id, name}]
let cbActiveGroup  = { youtube: null, twitch: null };      // null=すべて, 'none'=未分類, それ以外=group.id

// 編集モード（並べ替え・削除・グループ移動ボタンは誤操作防止のため通常時は非表示にし、
// このモードのときだけ表示する）
let cbEditMode = { youtube: false, twitch: false, playlists: false };

function cbGroupOptionsHtml(platform, currentGroupId) {
  const opts = [`<option value=""${!currentGroupId ? ' selected' : ''}>未分類</option>`];
  for (const g of cbGroups[platform]) {
    opts.push(`<option value="${escHtml(g.id)}"${g.id === currentGroupId ? ' selected' : ''}>${escHtml(g.name)}</option>`);
  }
  return opts.join('');
}

function cbGenGroupId() {
  return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// 「更新: 2026/08/08」のような短い日付表記に変換（登録・アイコン更新時刻の表示用）
function cbFormatDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function cbLoad() {
  try {
    const stored = JSON.parse(localStorage.getItem(CB_STORAGE_KEY) || '{}');
    cbFavorites = {
      youtube:   (stored.youtube   ?? []).map(ch => ({ ...ch, groupId: ch.groupId ?? null, liveVideoId: null, liveTitle: null })),
      twitch:    (stored.twitch    ?? []).map(ch => ({ ...ch, groupId: ch.groupId ?? null, isLive: false, liveTitle: null })),
      playlists: (stored.playlists ?? []).map(pl => ({ ...pl })),
    };
    cbGroups = {
      youtube: stored.groupsYoutube ?? [],
      twitch:  stored.groupsTwitch  ?? [],
    };
  } catch {
    cbFavorites = { youtube: [], twitch: [], playlists: [] };
    cbGroups    = { youtube: [], twitch: [] };
  }
}

function cbSave() {
  try {
    const data = {
      youtube:   cbFavorites.youtube.map(({ channelId, name, thumbnailUrl, groupId, updatedAt }) => ({ channelId, name, thumbnailUrl, groupId, updatedAt })),
      twitch:    cbFavorites.twitch.map(({ username, thumbnailUrl, groupId, updatedAt }) => ({ username, thumbnailUrl, groupId, updatedAt })),
      playlists: cbFavorites.playlists.map(({ playlistId, name, thumbnailUrl, updatedAt }) => ({ playlistId, name, thumbnailUrl, updatedAt })),
      groupsYoutube: cbGroups.youtube,
      groupsTwitch:  cbGroups.twitch,
    };
    localStorage.setItem(CB_STORAGE_KEY, JSON.stringify(data));
    cloudSync?.schedule();
  } catch {}
}

// グループ絞り込み後のビュー（origIdx = cbFavorites[platform] 内の絶対インデックス）
function cbGetFilteredView(platform) {
  const list   = cbFavorites[platform];
  const active = cbActiveGroup[platform];
  const view   = list.map((ch, i) => ({ ...ch, origIdx: i }));
  if (active === 'none') return view.filter(ch => !ch.groupId);
  if (active)            return view.filter(ch => ch.groupId === active);
  return view;
}

// グループ絞り込み中でも「見た目で隣」の要素とスワップする（配列上は非連続でもよい）
function cbSwapWithFilteredNeighbor(platform, origIdx, direction) {
  const view = cbGetFilteredView(platform);
  const vi   = view.findIndex(ch => ch.origIdx === origIdx);
  if (vi === -1) return;
  const ni = vi + direction;
  if (ni < 0 || ni >= view.length) return;
  const otherOrigIdx = view[ni].origIdx;
  const arr = cbFavorites[platform];
  [arr[origIdx], arr[otherOrigIdx]] = [arr[otherOrigIdx], arr[origIdx]];
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

// ===== YouTube 動画コメント =====

function relativeTime(isoStr) {
  const diff = Math.floor((Date.now() - new Date(isoStr).getTime()) / 1000);
  if (diff < 60)      return `${diff}秒前`;
  if (diff < 3600)    return `${Math.floor(diff / 60)}分前`;
  if (diff < 86400)   return `${Math.floor(diff / 3600)}時間前`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}日前`;
  return `${Math.floor(diff / 2592000)}ヶ月前`;
}

// "1:23" / "1:02:03" → 秒数。形式が不正なら null
function parseTimestampToSeconds(str) {
  const parts = str.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

// コメント本文中の "1:23" のようなタイムスタンプをクリックでシークできるリンクに変換する
// （YouTube公式サイトが自動リンク化しているのと同じ表記をこちら側でも解釈するだけで、
//  APIから構造化されたタイムスタンプ情報が来るわけではない）
function linkifyTimestamps(text, panelIdx) {
  const escaped = escHtml(text);
  return escaped.replace(/\b(\d{1,2}(?::\d{2}){1,2})\b/g, (match) => {
    const secs = parseTimestampToSeconds(match);
    if (secs == null) return match;
    return `<a href="#" class="comment-ts" data-panel="${panelIdx}" data-secs="${secs}">${match}</a>`;
  });
}

async function fetchYouTubeComments(videoId, apiKey, pageToken) {
  const url = new URL('https://www.googleapis.com/youtube/v3/commentThreads');
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('videoId', videoId);
  url.searchParams.set('order', 'relevance');
  url.searchParams.set('maxResults', '20');
  url.searchParams.set('textFormat', 'plainText');
  url.searchParams.set('key', apiKey);
  if (pageToken) url.searchParams.set('pageToken', pageToken);

  const res = await fetch(url);
  if (res.status === 403) throw new Error('コメントが無効な動画か、APIキーが無効です');
  if (res.status === 404) throw new Error('動画が見つかりません');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function renderComments(listEl, items, panelIdx) {
  const html = items.map(item => {
    const sn = item.snippet.topLevelComment.snippet;
    const avatar = sn.authorProfileImageUrl
      ? `<img class="comment-avatar" src="${escHtml(sn.authorProfileImageUrl)}" alt="">`
      : `<div class="comment-avatar"></div>`;
    return `
      <div class="comment-item">
        ${avatar}
        <div class="comment-body">
          <div class="comment-author">${escHtml(sn.authorDisplayName)}</div>
          <div class="comment-text">${linkifyTimestamps(sn.textOriginal, panelIdx)}</div>
          <div class="comment-meta">👍 ${sn.likeCount} · ${relativeTime(sn.publishedAt)}</div>
        </div>
      </div>`;
  }).join('');
  listEl.insertAdjacentHTML('beforeend', html);
}

// ===== チャットフォルダの指定（探す処理は scripts/chat-folder.js） =====

function renderChatFolder() {
  const name = chatFolderName();
  const el   = document.getElementById('chat-folder-status');
  el.textContent = el.title =
    !name ? '未指定' : canRememberChatFolder ? `📁 ${name}` : `📁 ${name}（ページを開き直すまで有効）`;
}

// 指定した時点で表示中の動画にも、チャットファイルがあれば読み込む
function onChatFolderChosen() {
  renderChatFolder();
  setStatus(`チャットフォルダを「${chatFolderName()}」にしました`, 'ok');
  for (const panel of panels) {
    if (panel?.platform === 'youtube' && panel.loadedId && !panel.chatReplayItems.length) {
      panel.loadChatFromFolder(panel.loadedId);
    }
  }
}

document.getElementById('btn-chat-folder').addEventListener('click', async () => {
  if (!canRememberChatFolder) { document.getElementById('chat-folder-files').click(); return; }
  try {
    await pickChatFolder();
    onChatFolderChosen();
  } catch (err) {
    if (err.name !== 'AbortError') setStatus(`フォルダを指定できませんでした: ${err.message}`, 'error');
  }
});
document.getElementById('chat-folder-files').addEventListener('change', (e) => {
  if (!e.target.files.length) return;
  setChatFolderFiles(e.target.files);
  e.target.value = ''; // 同じフォルダを選び直したときも反応させる
  onChatFolderChosen();
});

// ===== スタンプ辞書の一覧表示（辞書本体は scripts/stamp-dictionary.js） =====

// スタンプ辞書のチャンネルごとの最終更新日を、共通設定パネルに一覧表示する
// 一覧自体は既定で折りたたみ（トグルボタンの件数表示のみで概況を把握できる）
function cbRenderStampDictList() {
  const el  = document.getElementById('stamp-dict-list');
  const btn = document.getElementById('btn-stamp-dict-toggle');
  if (!el) return;
  const dict = loadStampDictionary();
  const rows = Object.entries(dict).sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0));
  if (btn) {
    const arrow = el.hidden ? '▶' : '▼';
    btn.textContent = rows.length ? `${arrow} 一覧（${rows.length}件）` : `${arrow} 一覧`;
  }
  if (!rows.length) {
    el.innerHTML = '<li class="stamp-dict-empty">まだ登録されたスタンプはありません</li>';
    return;
  }
  el.innerHTML = rows.map(([channelId, entry]) => {
    const name  = cbFavorites.youtube.find(ch => ch.channelId === channelId)?.name ?? channelId;
    const count = Object.keys(entry.entries ?? {}).length;
    return `<li><span class="stamp-dict-name">${escHtml(name)}</span>` +
           `<span class="stamp-dict-meta">${count}件・更新: ${cbFormatDate(entry.at)}</span></li>`;
  }).join('');
}

// スタンプ辞書一覧の折りたたみ切り替え
document.getElementById('btn-stamp-dict-toggle').addEventListener('click', () => {
  const el = document.getElementById('stamp-dict-list');
  el.hidden = !el.hidden;
  cbRenderStampDictList();
});

// 動画IDから投稿チャンネルIDを解決する（セッション内キャッシュあり）
const _channelIdCache = new Map(); // videoId -> channelId|null
async function resolveChannelIdForVideo(videoId) {
  if (_channelIdCache.has(videoId)) return _channelIdCache.get(videoId);
  if (!settings.ytApiKey) return null;
  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('id', videoId);
    url.searchParams.set('key', settings.ytApiKey);
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const channelId = data.items?.[0]?.snippet?.channelId ?? null;
    _channelIdCache.set(videoId, channelId);
    return channelId;
  } catch {
    return null;
  }
}

// ===== チャンネル・プレイリスト情報の取得 =====

// YouTube: @ハンドル or チャンネルID → チャンネル情報を取得
async function cbResolveYouTubeChannel(input) {
  const apiKey = settings.ytApiKey;
  if (!apiKey) throw new Error('YouTube API Key が未設定です（⚙ 共通設定で入力してください）');

  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('key', apiKey);

  const clean = input.trim();
  if (clean.startsWith('@')) {
    url.searchParams.set('forHandle', clean.slice(1));
  } else if (/^UC[\w-]{22}$/.test(clean)) {
    url.searchParams.set('id', clean);
  } else {
    url.searchParams.set('forHandle', clean);
  }

  const res = await fetch(url);
  if (res.status === 403) throw new Error('API キーが無効です');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const data = await res.json();
  const item = data.items?.[0];
  if (!item) throw new Error('チャンネルが見つかりません');

  return {
    channelId:    item.id,
    name:         item.snippet.title,
    thumbnailUrl: item.snippet.thumbnails?.default?.url ?? null,
    liveVideoId:  null,
    liveTitle:    null,
  };
}

// プレイリストURL（?list=... / watch?v=...&list=...）またはベアIDからプレイリストIDを取り出す
function parsePlaylistId(raw) {
  const clean = raw.trim();
  try {
    const list = new URL(clean).searchParams.get('list');
    if (list) return list;
  } catch {}
  return /^[\w-]{10,64}$/.test(clean) ? clean : null;
}

// プレイリストのタイトル・サムネイルを取得する（限定公開でもIDが分かればAPIキーのみで取得可能）
async function cbResolvePlaylist(input) {
  const apiKey = settings.ytApiKey;
  if (!apiKey) throw new Error('YouTube API Key が未設定です（⚙ 共通設定で入力してください）');

  const playlistId = parsePlaylistId(input);
  if (!playlistId) throw new Error('有効なプレイリストのURLまたはIDを入力してください');

  const url = new URL('https://www.googleapis.com/youtube/v3/playlists');
  url.searchParams.set('part', 'snippet');
  url.searchParams.set('id', playlistId);
  url.searchParams.set('key', apiKey);

  const res = await fetch(url);
  if (res.status === 403) throw new Error('API キーが無効です');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const data = await res.json();
  const item = data.items?.[0];
  if (!item) throw new Error('プレイリストが見つかりません（限定公開の場合はIDを確認してください）');

  return {
    playlistId,
    name:         item.snippet.title,
    thumbnailUrl: item.snippet.thumbnails?.default?.url ?? null,
  };
}

// YouTube: ライブ配信中の動画を取得
function cbSleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// 配列を「同時実行数を制限しながら」処理する（1件ずつ全チャンネル分APIを叩く処理が
// 登録数の多さで一斉並行実行になり、YouTube側にレート制限(429)されるのを防ぐ）
async function cbRunLimited(items, limit, fn) {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function cbFetchJsonWithRetry(url, retriesLeft = 2) {
  const res = await fetch(url);
  if (res.status === 429 && retriesLeft > 0) {
    // レート制限。少し待って再試行する
    await cbSleep(800);
    return cbFetchJsonWithRetry(url, retriesLeft - 1);
  }
  if (!res.ok) return null;
  return res.json();
}

// チャンネルの直近アップロード（ライブ中の配信も含む）を数件取得する。[{videoId, publishedAt}]
// search.list（1回100ユニット・レート制限が厳しい）ではなく、
// playlistItems.list（1回1ユニット・レート制限が緩い）を使うことで
// 登録チャンネルが多くても429エラーやクォータ枯渇が起きにくくする
async function cbFetchRecentUploads(channelId, count = 3) {
  const apiKey = settings.ytApiKey;
  const uploadsId = 'UU' + channelId.slice(2);
  const url = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
  url.searchParams.set('part', 'contentDetails');
  url.searchParams.set('playlistId', uploadsId);
  url.searchParams.set('maxResults', String(count));
  url.searchParams.set('key', apiKey);

  try {
    const data = await cbFetchJsonWithRetry(url);
    return (data?.items ?? []).map(i => ({
      videoId:     i.contentDetails.videoId,
      publishedAt: i.contentDetails.videoPublishedAt,
    }));
  } catch {
    return [];
  }
}

// 複数動画IDのライブ状態をまとめて確認する（videos.list は id を最大50件まとめて指定でき、1回1ユニット）
async function cbFetchLiveStatusBatch(videoIds) {
  const apiKey = settings.ytApiKey;
  const result = {}; // videoId -> { isLive, title }
  for (let i = 0; i < videoIds.length; i += 50) {
    const chunk = videoIds.slice(i, i + 50);
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet,liveStreamingDetails');
    url.searchParams.set('id', chunk.join(','));
    url.searchParams.set('key', apiKey);
    try {
      const data = await cbFetchJsonWithRetry(url);
      for (const item of data?.items ?? []) {
        const live = item.liveStreamingDetails;
        // actualStartTime が無い（＝待機枠・配信予定でまだ始まっていない）場合はライブ扱いしない
        const isLive = !!(live && live.actualStartTime && !live.actualEndTime);
        result[item.id] = { isLive, title: item.snippet.title };
      }
    } catch {}
  }
  return result;
}

// 登録チャンネルの新着は、専用のIDを持つプレイリストとして扱い、ザッピングや一覧の仕組みをそのまま使う。
// 形式は '@new:' + グループID（'' = すべて / 'none' = 未分類）
const NEW_UPLOADS_PREFIX      = '@new:';
const NEW_UPLOADS_PER_CHANNEL = 5;
const isNewUploadsId = (id) => !!id && id.startsWith(NEW_UPLOADS_PREFIX);

// 登録チャンネルの最近の動画を新しい順に最大50件返す（消費は「チャンネル数 + 1」ユニット）
async function cbFetchNewUploads(groupId) {
  const channels = cbFavorites.youtube.filter(ch =>
    !groupId || (groupId === 'none' ? !ch.groupId : ch.groupId === groupId));
  const uploads = [];
  await cbRunLimited(channels, 5, async (ch) => {
    uploads.push(...await cbFetchRecentUploads(ch.channelId, NEW_UPLOADS_PER_CHANNEL));
  });
  uploads.sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  return cbFetchVideoDetails([...new Set(uploads.map(u => u.videoId))].slice(0, 50));
}

// 登録済みプレイリストの動画一覧を取得する（再生順、先頭50件まで・ページネーション無し）
async function cbFetchPlaylistVideos(playlistId) {
  const apiKey = settings.ytApiKey;
  if (!apiKey) throw new Error('YouTube API Key が未設定です（⚙ 共通設定で入力してください）');
  if (isNewUploadsId(playlistId)) return cbFetchNewUploads(playlistId.slice(NEW_UPLOADS_PREFIX.length));

  const plUrl = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
  plUrl.searchParams.set('part', 'contentDetails');
  plUrl.searchParams.set('playlistId', playlistId);
  plUrl.searchParams.set('maxResults', '50');
  plUrl.searchParams.set('key', apiKey);

  const plData   = await cbFetchJsonWithRetry(plUrl);
  return cbFetchVideoDetails((plData?.items ?? []).map(i => i.contentDetails.videoId));
}

// 動画IDの並び（最大50件）を、一覧表示に使う情報に変換する
async function cbFetchVideoDetails(videoIds) {
  if (!videoIds.length) return [];

  const vUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
  vUrl.searchParams.set('part', 'snippet,contentDetails,statistics'); // partを増やしても消費は1ユニットのまま
  vUrl.searchParams.set('id', videoIds.join(','));
  vUrl.searchParams.set('key', settings.ytApiKey);
  const vData        = await cbFetchJsonWithRetry(vUrl);
  // サムネイルは既に取得済みのsnippetに含まれているため追加のAPI呼び出しは発生しない。
  // 実際の画像読み込み（＝ネットワーク負荷）はサムネイル付き一覧を開いたときだけ発生する
  const itemById = new Map((vData?.items ?? []).map(v => [v.id, v]));

  // videos.list側の順序はplaylistItemsと一致しない場合があるため、再生順はvideoIds側を正とする
  return videoIds.map(id => {
    const item    = itemById.get(id);
    const snippet = item?.snippet;
    const isLive  = snippet?.liveBroadcastContent === 'live';
    const secs    = isoDurationToSeconds(item?.contentDetails?.duration);
    const views   = item?.statistics?.viewCount;
    return {
      videoId:      id,
      title:        snippet?.title ?? id,
      thumbnailUrl: snippet?.thumbnails?.medium?.url ?? snippet?.thumbnails?.default?.url ?? '',
      isLive,
      secs,
      badge: isLive ? 'ライブ'
           : snippet?.liveBroadcastContent === 'upcoming' ? '配信予定'
           : secs ? formatHMS(secs).replace(/^0(0:0?)?/, '') : '',
      channel: snippet?.channelTitle ?? '',
      meta: [
        Number(views) > 0 && `${Number(views).toLocaleString('ja', { notation: 'compact' })}回視聴`,
        formatTimeAgo(snippet?.publishedAt),
      ].filter(Boolean).join(' · '),
    };
  });
}

// パネル選択ボタンを生成（現在存在するパネル数に応じて）
function cbPanelButtons(openAttr, enabled) {
  return panels.map((_, pi) =>
    `<button class="cb-open-btn" ${openAttr}="${pi}" ${enabled ? '' : 'disabled'}>P${pi + 1}</button>`
  ).join('');
}

function cbRenderYtList() {
  cbRenderGroupBar('youtube');
  const list = document.getElementById('cb-yt-list');
  if (!cbFavorites.youtube.length) {
    list.innerHTML = '<li class="cb-empty">チャンネルを追加してください</li>';
    return;
  }
  const view = cbGetFilteredView('youtube');
  if (!view.length) {
    list.innerHTML = '<li class="cb-empty">このグループにチャンネルがありません</li>';
    return;
  }
  if (cbYtLiveSorted) view.sort((a, b) => (b.liveVideoId ? 1 : 0) - (a.liveVideoId ? 1 : 0));
  const last    = view.length - 1;
  const sortBar = cbYtLiveSorted
    ? `<li><div class="cb-sort-bar">ライブ順で表示中 <button class="btn-sort-reset" data-reset-yt-sort>↺ 元の順序</button></div></li>`
    : '';
  const newRow = cbEditMode.youtube ? '' : `
    <li class="cb-item">
      <div class="cb-row">
        <div class="cb-avatar-initial" style="background:#7c3aed">🆕</div>
        <div class="cb-info">
          <div class="cb-name">新着動画</div>
          <div class="cb-status">下の${view.length}チャンネルの最近の動画</div>
        </div>
        <div class="cb-actions">
          <div class="cb-panel-row">${cbPanelButtons('data-cb-yt-new', !cbNewUploadsBusy)}</div>
        </div>
      </div>
    </li>`;
  list.innerHTML = newRow + sortBar + view.map((ch, vi) => `
    <li class="cb-item${ch.liveVideoId ? ' is-live' : ''}${cbEditMode.youtube ? ' is-editing' : ''}">
      <div class="cb-row">
        ${ch.thumbnailUrl
          ? `<img class="cb-avatar" src="${escHtml(ch.thumbnailUrl)}" alt="">`
          : `<div class="cb-avatar-initial" style="background:#cc0000">${escHtml(ch.name[0] ?? '?')}</div>`
        }
        <div class="cb-info">
          <div class="cb-name">${escHtml(ch.name)}</div>
          <div class="cb-status">
            ${ch.liveVideoId
              ? `<span class="cb-live-badge">LIVE</span>${escHtml(ch.liveTitle ?? '')}`
              : '配信なし'}
          </div>
        </div>
        <div class="cb-actions">
          <div class="cb-panel-row">
            ${panels.map((_, pi) =>
              `<button class="cb-open-btn" data-cb-yt-open="${ch.origIdx}" data-panel="${pi}"
                       ${ch.liveVideoId ? '' : 'disabled'}>P${pi + 1}</button>`
            ).join('')}
          </div>
          ${cbEditMode.youtube ? `
          <select class="cb-group-select" data-cb-yt-group-move="${ch.origIdx}">
            ${cbGroupOptionsHtml('youtube', ch.groupId)}
          </select>
          ${!cbYtLiveSorted ? `
          <div class="cb-reorder-row">
            <button class="cb-reorder-btn" data-cb-yt-up="${ch.origIdx}" ${vi === 0    ? 'disabled' : ''}>↑</button>
            <button class="cb-reorder-btn" data-cb-yt-down="${ch.origIdx}" ${vi === last ? 'disabled' : ''}>↓</button>
          </div>` : ''}` : ''}
        </div>
      </div>
      ${ch.updatedAt ? `<div class="cb-updated">更新: ${cbFormatDate(ch.updatedAt)}</div>` : ''}
      ${cbEditMode.youtube ? `<button class="cb-del-btn cb-item-del" data-cb-yt-del="${ch.origIdx}">✕</button>` : ''}
    </li>
  `).join('');
}

function cbRenderTwList() {
  cbRenderGroupBar('twitch');
  const list = document.getElementById('cb-tw-list');
  if (!cbFavorites.twitch.length) {
    list.innerHTML = '<li class="cb-empty">チャンネルを追加してください</li>';
    return;
  }
  const view = cbGetFilteredView('twitch');
  if (!view.length) {
    list.innerHTML = '<li class="cb-empty">このグループにチャンネルがありません</li>';
    return;
  }
  if (cbTwLiveSorted) view.sort((a, b) => (b.isLive ? 1 : 0) - (a.isLive ? 1 : 0));
  const last    = view.length - 1;
  const sortBar = cbTwLiveSorted
    ? `<li><div class="cb-sort-bar">ライブ順で表示中 <button class="btn-sort-reset" data-reset-tw-sort>↺ 元の順序</button></div></li>`
    : '';
  list.innerHTML = sortBar + view.map((ch, vi) => `
    <li class="cb-item${ch.isLive ? ' is-live' : ''}${cbEditMode.twitch ? ' is-editing' : ''}">
      <div class="cb-row">
        ${ch.thumbnailUrl
          ? `<img class="cb-avatar" src="${escHtml(ch.thumbnailUrl)}" alt="">`
          : `<div class="cb-avatar-initial" style="background:#6441a5">${escHtml(ch.username[0].toUpperCase())}</div>`
        }
        <div class="cb-info">
          <div class="cb-name">${escHtml(ch.username)}</div>
          <div class="cb-status">
            ${ch.isLive
              ? `<span class="cb-live-badge">LIVE</span>${escHtml(ch.liveTitle ?? '')}`
              : 'Twitch'}
          </div>
        </div>
        <div class="cb-actions">
          <div class="cb-panel-row">
            ${panels.map((_, pi) =>
              `<button class="cb-open-btn" data-cb-tw-open="${ch.origIdx}" data-panel="${pi}">P${pi + 1}</button>`
            ).join('')}
          </div>
          ${cbEditMode.twitch ? `
          <select class="cb-group-select" data-cb-tw-group-move="${ch.origIdx}">
            ${cbGroupOptionsHtml('twitch', ch.groupId)}
          </select>
          ${!cbTwLiveSorted ? `
          <div class="cb-reorder-row">
            <button class="cb-reorder-btn" data-cb-tw-up="${ch.origIdx}" ${vi === 0    ? 'disabled' : ''}>↑</button>
            <button class="cb-reorder-btn" data-cb-tw-down="${ch.origIdx}" ${vi === last ? 'disabled' : ''}>↓</button>
          </div>` : ''}` : ''}
        </div>
      </div>
      ${ch.updatedAt ? `<div class="cb-updated">更新: ${cbFormatDate(ch.updatedAt)}</div>` : ''}
      ${cbEditMode.twitch ? `<button class="cb-del-btn cb-item-del" data-cb-tw-del="${ch.origIdx}">✕</button>` : ''}
    </li>
  `).join('');
}

// プレイリストはグループ分け非対応のため、cbGetFilteredView(platform)を'playlists'で呼んでも
// cbActiveGroup.playlists は未定義=falsyとなり、常に全件がそのまま返る
function cbRenderPlaylistList() {
  const list = document.getElementById('cb-pl-list');
  if (!cbFavorites.playlists.length) {
    list.innerHTML = '<li class="cb-empty">プレイリストを追加してください</li>';
    return;
  }
  const view = cbGetFilteredView('playlists');
  const last = view.length - 1;
  list.innerHTML = view.map((pl, vi) => `
    <li class="cb-item${cbEditMode.playlists ? ' is-editing' : ''}">
      <div class="cb-row">
        ${pl.thumbnailUrl
          ? `<img class="cb-avatar" src="${escHtml(pl.thumbnailUrl)}" alt="">`
          : `<div class="cb-avatar-initial" style="background:#7c3aed">${escHtml(pl.name[0] ?? '?')}</div>`
        }
        <div class="cb-info">
          <div class="cb-name">${escHtml(pl.name)}</div>
          <div class="cb-status">プレイリスト</div>
        </div>
        <div class="cb-actions">
          <div class="cb-panel-row">
            ${panels.map((_, pi) =>
              `<button class="cb-open-btn" data-cb-pl-open="${pl.origIdx}" data-panel="${pi}">P${pi + 1}</button>`
            ).join('')}
          </div>
          ${cbEditMode.playlists ? `
          <div class="cb-reorder-row">
            <button class="cb-reorder-btn" data-cb-pl-up="${pl.origIdx}" ${vi === 0    ? 'disabled' : ''}>↑</button>
            <button class="cb-reorder-btn" data-cb-pl-down="${pl.origIdx}" ${vi === last ? 'disabled' : ''}>↓</button>
          </div>` : ''}
        </div>
      </div>
      ${pl.updatedAt ? `<div class="cb-updated">更新: ${cbFormatDate(pl.updatedAt)}</div>` : ''}
      ${cbEditMode.playlists ? `<button class="cb-del-btn cb-item-del" data-cb-pl-del="${pl.origIdx}">✕</button>` : ''}
    </li>
  `).join('');
}

// ===== チャンネルのグループ分け（タブ） =====

function cbRenderGroupBar(platform) {
  const bar = document.getElementById(platform === 'youtube' ? 'cb-yt-group-bar' : 'cb-tw-group-bar');
  if (!bar) return;
  const active = cbActiveGroup[platform];
  const chip = (value, label) => `
    <button class="cb-group-chip${active === value ? ' is-active' : ''}"
            data-cb-group-filter data-platform="${platform}" data-group-value="${escHtml(value ?? '')}">
      ${escHtml(label)}
    </button>`;
  bar.innerHTML =
    chip(null, 'すべて') +
    chip('none', '未分類') +
    cbGroups[platform].map(g => chip(g.id, g.name)).join('') +
    `<button class="cb-group-chip cb-group-manage-toggle" data-cb-group-manage-toggle="${platform}">⚙</button>`;
}

function cbRenderGroupManage(platform) {
  const panel = document.getElementById(platform === 'youtube' ? 'cb-yt-group-manage' : 'cb-tw-group-manage');
  if (!panel) return;
  const groups = cbGroups[platform];
  const rows = groups.map((g, i) => `
    <div class="cb-group-manage-row">
      <input class="input cb-name" data-cb-group-rename="${platform}:${i}" value="${escHtml(g.name)}">
      <button class="cb-reorder-btn" data-cb-group-up="${platform}:${i}" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button class="cb-reorder-btn" data-cb-group-down="${platform}:${i}" ${i === groups.length - 1 ? 'disabled' : ''}>↓</button>
      <button class="cb-del-btn" data-cb-group-del="${platform}:${i}">✕</button>
    </div>`).join('');
  panel.innerHTML = rows + `
    <div class="cb-group-manage-row">
      <input class="input cb-name" id="cb-group-new-${platform}" placeholder="新しいグループ名">
      <button class="btn btn--secondary" data-cb-group-add="${platform}">＋ 追加</button>
    </div>`;
}

function cbRenderListFor(platform) {
  if (platform === 'youtube') cbRenderYtList(); else cbRenderTwList();
}

document.getElementById('channel-browser').addEventListener('click', (e) => {
  const filterBtn = e.target.closest('[data-cb-group-filter]');
  if (filterBtn) {
    const platform = filterBtn.dataset.platform;
    const value    = filterBtn.dataset.groupValue;
    cbActiveGroup[platform] = value === '' ? null : value;
    cbRenderListFor(platform);
    return;
  }

  const manageToggle = e.target.closest('[data-cb-group-manage-toggle]');
  if (manageToggle) {
    const platform = manageToggle.dataset.cbGroupManageToggle;
    const panel = document.getElementById(platform === 'youtube' ? 'cb-yt-group-manage' : 'cb-tw-group-manage');
    const opening = panel.hidden;
    panel.hidden = !opening;
    if (opening) cbRenderGroupManage(platform);
    return;
  }

  const addBtn = e.target.closest('[data-cb-group-add]');
  if (addBtn) {
    const platform = addBtn.dataset.cbGroupAdd;
    const input = document.getElementById(`cb-group-new-${platform}`);
    const name  = input.value.trim();
    if (!name) return;
    cbGroups[platform].push({ id: cbGenGroupId(), name });
    cbSave();
    cbRenderGroupManage(platform);
    cbRenderGroupBar(platform);
    return;
  }

  const upBtn = e.target.closest('[data-cb-group-up]');
  if (upBtn) {
    const [platform, idxStr] = upBtn.dataset.cbGroupUp.split(':');
    const i = Number(idxStr);
    if (i <= 0) return;
    [cbGroups[platform][i - 1], cbGroups[platform][i]] = [cbGroups[platform][i], cbGroups[platform][i - 1]];
    cbSave();
    cbRenderGroupManage(platform);
    cbRenderGroupBar(platform);
    return;
  }

  const downBtn = e.target.closest('[data-cb-group-down]');
  if (downBtn) {
    const [platform, idxStr] = downBtn.dataset.cbGroupDown.split(':');
    const i = Number(idxStr);
    if (i >= cbGroups[platform].length - 1) return;
    [cbGroups[platform][i], cbGroups[platform][i + 1]] = [cbGroups[platform][i + 1], cbGroups[platform][i]];
    cbSave();
    cbRenderGroupManage(platform);
    cbRenderGroupBar(platform);
    return;
  }

  const delBtn = e.target.closest('[data-cb-group-del]');
  if (delBtn) {
    const [platform, idxStr] = delBtn.dataset.cbGroupDel.split(':');
    const i = Number(idxStr);
    const removed = cbGroups[platform].splice(i, 1)[0];
    if (removed) {
      cbFavorites[platform].forEach(ch => { if (ch.groupId === removed.id) ch.groupId = null; });
      if (cbActiveGroup[platform] === removed.id) cbActiveGroup[platform] = null;
    }
    cbSave();
    cbRenderGroupManage(platform);
    cbRenderListFor(platform);
    return;
  }
});

document.getElementById('channel-browser').addEventListener('change', (e) => {
  const renameInput = e.target.closest('[data-cb-group-rename]');
  if (!renameInput) return;
  const [platform, idxStr] = renameInput.dataset.cbGroupRename.split(':');
  const name = renameInput.value.trim();
  if (!name) return;
  cbGroups[platform][Number(idxStr)].name = name;
  cbSave();
  cbRenderGroupBar(platform);
});

document.getElementById('channel-browser').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const m = /^cb-group-new-(youtube|twitch)$/.exec(e.target.id || '');
  if (!m) return;
  document.querySelector(`[data-cb-group-add="${m[1]}"]`).click();
});

function cbOpen() {
  cbRenderYtList();
  cbRenderTwList();
  cbRenderPlaylistList();
  document.getElementById('channel-browser').classList.add('is-open');
  document.getElementById('btn-browser').classList.add('is-open');
  document.getElementById('cb-backdrop').classList.add('is-open');
}

function cbClose() {
  document.getElementById('channel-browser').classList.remove('is-open');
  document.getElementById('btn-browser').classList.remove('is-open');
  document.getElementById('cb-backdrop').classList.remove('is-open');
}

// ブラウザ開閉
document.getElementById('btn-browser').addEventListener('click', () => {
  document.getElementById('channel-browser').classList.contains('is-open') ? cbClose() : cbOpen();
});
document.getElementById('cb-backdrop').addEventListener('click', cbClose);
document.getElementById('btn-cb-close').addEventListener('click', cbClose);

// タブ切り替え
document.querySelectorAll('.cb-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.cb-tab').forEach(t => t.classList.remove('cb-tab--active'));
    document.querySelectorAll('.cb-pane').forEach(p => p.classList.add('cb-pane--hidden'));
    tab.classList.add('cb-tab--active');
    document.getElementById(`cb-pane-${tab.dataset.cbTab}`).classList.remove('cb-pane--hidden');
  });
});

// YouTube: 追加（Enter / ボタン）
async function cbYtAdd() {
  const input = document.getElementById('cb-yt-input').value.trim();
  if (!input) return;

  const btn = document.getElementById('cb-yt-add');
  btn.disabled = true;
  btn.textContent = '検索中…';

  try {
    const ch = await cbResolveYouTubeChannel(input);
    if (!cbFavorites.youtube.some(c => c.channelId === ch.channelId)) {
      const active = cbActiveGroup.youtube;
      ch.groupId   = (active && active !== 'none') ? active : null;
      ch.updatedAt = Date.now();
      cbFavorites.youtube.push(ch);
      cbSave();
    }
    document.getElementById('cb-yt-input').value = '';
    cbRenderYtList();
    cbSetStatus(`YouTube "${ch.name}" を追加しました`, 'ok');
  } catch (err) {
    cbSetStatus(`追加エラー: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '追加';
  }
}

document.getElementById('cb-yt-add').addEventListener('click', cbYtAdd);
document.getElementById('cb-yt-input').addEventListener('keydown', e => { if (e.key === 'Enter') cbYtAdd(); });

// YouTube: ライブ確認
document.getElementById('cb-yt-refresh').addEventListener('click', async () => {
  if (!cbFavorites.youtube.length) { cbSetStatus('チャンネルを追加してください', 'error'); return; }
  if (!settings.ytApiKey) { cbSetStatus('YouTube API Key が未設定です（⚙ 共通設定）', 'error'); return; }

  const btn = document.getElementById('cb-yt-refresh');
  btn.disabled = true;
  btn.textContent = '確認中…';

  // 1) 各チャンネルの直近アップロードIDを取得（同時実行数5・playlistItems.listは軽量でレート制限が緩い）
  const recentIds = {}; // channelId -> [videoId, ...]
  await cbRunLimited(cbFavorites.youtube, 5, async (ch) => {
    recentIds[ch.channelId] = (await cbFetchRecentUploads(ch.channelId)).map(u => u.videoId);
  });

  // 2) 集めた動画IDをまとめてライブ判定（videos.list、50件ずつバッチ）
  const allIds     = [...new Set(Object.values(recentIds).flat())];
  const liveStatus = await cbFetchLiveStatusBatch(allIds);

  cbFavorites.youtube.forEach((ch, i) => {
    const liveId = (recentIds[ch.channelId] ?? []).find(id => liveStatus[id]?.isLive);
    cbFavorites.youtube[i].liveVideoId = liveId ?? null;
    cbFavorites.youtube[i].liveTitle   = liveId ? liveStatus[liveId].title : null;
  });

  cbYtLiveSorted = true;
  cbRenderYtList();
  btn.disabled = false;
  btn.textContent = 'ライブ確認';

  const liveCount = cbFavorites.youtube.filter(c => c.liveVideoId).length;
  cbSetStatus(`ライブ確認完了 — ${liveCount} チャンネルが配信中`, liveCount > 0 ? 'ok' : 'info');
});

// YouTube: アイコン一括更新（channels.list は id を最大50件までまとめて指定できるためチャンク処理）
async function cbFetchYouTubeThumbnails(channelIds) {
  const apiKey = settings.ytApiKey;
  const result = {};
  for (let i = 0; i < channelIds.length; i += 50) {
    const chunk = channelIds.slice(i, i + 50);
    const url = new URL('https://www.googleapis.com/youtube/v3/channels');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('id', chunk.join(','));
    url.searchParams.set('key', apiKey);
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      for (const item of data.items ?? []) {
        result[item.id] = item.snippet.thumbnails?.default?.url ?? null;
      }
    } catch {}
  }
  return result;
}

document.getElementById('cb-yt-refresh-icon').addEventListener('click', async () => {
  if (!cbFavorites.youtube.length) { cbSetStatus('チャンネルを追加してください', 'error'); return; }
  if (!settings.ytApiKey) { cbSetStatus('YouTube API Key が未設定です（⚙ 共通設定）', 'error'); return; }

  const btn = document.getElementById('cb-yt-refresh-icon');
  btn.disabled    = true;
  btn.textContent = '更新中…';

  const thumbs = await cbFetchYouTubeThumbnails(cbFavorites.youtube.map(ch => ch.channelId));
  cbFavorites.youtube.forEach((ch, i) => {
    if (thumbs[ch.channelId] !== undefined) {
      cbFavorites.youtube[i].thumbnailUrl = thumbs[ch.channelId];
      cbFavorites.youtube[i].updatedAt    = Date.now();
    }
  });

  cbSave();
  cbRenderYtList();
  btn.disabled    = false;
  btn.textContent = '🔄 アイコン更新';
  cbSetStatus('YouTube アイコンを更新しました', 'ok');
});

// YouTube: その他操作トグル（アイコン更新などを折りたたむ）
document.getElementById('cb-yt-more').addEventListener('click', () => {
  const sec = document.getElementById('cb-yt-secondary');
  const btn = document.getElementById('cb-yt-more');
  const opening = sec.hidden;
  sec.hidden = !opening;
  btn.textContent = opening ? '▲' : '▼';
});

// Twitch API 共通ヘルパー。401（トークン失効）を検知したらトークンを破棄し、
// 呼び出し元で判別できるよう 'TW_AUTH_EXPIRED' を投げる
async function cbTwitchFetch(url, token, clientId) {
  const res = await fetch(url, { headers: { 'Authorization': `Bearer ${token}`, 'Client-Id': clientId } });
  if (res.status === 401) {
    localStorage.removeItem('mss-tw-token');
    throw new Error('TW_AUTH_EXPIRED');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// 認証エラーかどうかに応じて分かりやすいメッセージを返す
function cbTwitchErrorMessage(err, fallback) {
  return err?.message === 'TW_AUTH_EXPIRED'
    ? 'Twitch 認証が切れました。picker（動画を探す）ページで再ログインしてください'
    : fallback;
}

// Twitch: 登録時にプロフィール画像を取得（token・clientId がなければ null）
async function cbFetchTwitchThumbnail(username) {
  const token    = localStorage.getItem('mss-tw-token');
  const clientId = settings.twClientId;
  if (!token || !clientId) return null;
  const data = await cbTwitchFetch(
    `https://api.twitch.tv/helix/users?login=${encodeURIComponent(username)}`, token, clientId
  );
  return data.data?.[0]?.profile_image_url ?? null;
}

// Twitch: 追加
async function cbTwAdd() {
  const username = document.getElementById('cb-tw-input').value.trim().toLowerCase();
  if (!username) return;
  if (!/^[a-z0-9_]{1,25}$/.test(username)) { cbSetStatus('無効なチャンネル名です', 'error'); return; }

  let authMsg = null;
  if (!cbFavorites.twitch.some(c => c.username === username)) {
    let thumbnailUrl = null;
    try {
      thumbnailUrl = await cbFetchTwitchThumbnail(username);
    } catch (err) {
      // サムネイル取得の失敗は致命的ではないため追加自体は続行する
      authMsg = cbTwitchErrorMessage(err, null);
    }
    const active  = cbActiveGroup.twitch;
    const groupId = (active && active !== 'none') ? active : null;
    cbFavorites.twitch.push({ username, thumbnailUrl, groupId, updatedAt: Date.now() });
    cbSave();
  }
  document.getElementById('cb-tw-input').value = '';
  cbRenderTwList();
  cbSetStatus(
    authMsg ? `Twitch "${username}" を追加しました（${authMsg}）` : `Twitch "${username}" を追加しました`,
    'ok'
  );
}

document.getElementById('cb-tw-add').addEventListener('click', cbTwAdd);
document.getElementById('cb-tw-input').addEventListener('keydown', e => { if (e.key === 'Enter') cbTwAdd(); });

// プレイリスト: 追加（Enter / ボタン）
async function cbPlaylistAdd() {
  const input = document.getElementById('cb-pl-input').value.trim();
  if (!input) return;

  const btn = document.getElementById('cb-pl-add');
  btn.disabled = true;
  btn.textContent = '検索中…';

  try {
    const pl = await cbResolvePlaylist(input);
    if (!cbFavorites.playlists.some(p => p.playlistId === pl.playlistId)) {
      pl.updatedAt = Date.now();
      cbFavorites.playlists.push(pl);
      cbSave();
    }
    document.getElementById('cb-pl-input').value = '';
    cbRenderPlaylistList();
    cbSetStatus(`プレイリスト "${pl.name}" を追加しました`, 'ok');
  } catch (err) {
    cbSetStatus(`追加エラー: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '追加';
  }
}

document.getElementById('cb-pl-add').addEventListener('click', cbPlaylistAdd);
document.getElementById('cb-pl-input').addEventListener('keydown', e => { if (e.key === 'Enter') cbPlaylistAdd(); });

// Twitch: ライブ確認
async function cbFetchTwitchLiveStreams() {
  const token    = localStorage.getItem('mss-tw-token');
  const clientId = settings.twClientId;
  if (!token || !clientId) return null;
  const query = cbFavorites.twitch
    .map(ch => `user_login=${encodeURIComponent(ch.username)}`).join('&');
  const data = await cbTwitchFetch(
    `https://api.twitch.tv/helix/streams?${query}&first=100`, token, clientId
  );
  return data.data ?? [];
}

document.getElementById('cb-tw-live').addEventListener('click', async () => {
  if (!cbFavorites.twitch.length) { cbSetStatus('チャンネルを追加してください', 'error'); return; }
  if (!settings.twClientId || !localStorage.getItem('mss-tw-token')) {
    cbSetStatus('Twitch Client ID と認証が必要です（動画ピッカーから認証してください）', 'error');
    return;
  }
  const btn = document.getElementById('cb-tw-live');
  btn.disabled = true;
  btn.textContent = '確認中…';

  let streams = null;
  try {
    streams = await cbFetchTwitchLiveStreams();
  } catch (err) {
    cbSetStatus(cbTwitchErrorMessage(err, 'ライブ確認に失敗しました'), 'error');
    btn.disabled    = false;
    btn.textContent = 'ライブ確認';
    return;
  }
  if (streams === null) {
    cbSetStatus('ライブ確認に失敗しました', 'error');
  } else {
    cbFavorites.twitch.forEach((_, i) => {
      cbFavorites.twitch[i].isLive    = false;
      cbFavorites.twitch[i].liveTitle = null;
    });
    for (const s of streams) {
      const idx = cbFavorites.twitch.findIndex(
        ch => ch.username.toLowerCase() === s.user_login.toLowerCase()
      );
      if (idx !== -1) {
        cbFavorites.twitch[idx].isLive    = true;
        cbFavorites.twitch[idx].liveTitle = s.title;
      }
    }
    cbTwLiveSorted = true;
    cbRenderTwList();
    cbSetStatus(
      `ライブ確認完了 — ${streams.length} チャンネルが配信中`,
      streams.length > 0 ? 'ok' : 'info'
    );
  }
  btn.disabled = false;
  btn.textContent = 'ライブ確認';
});

// Twitch: アイコン一括更新
document.getElementById('cb-tw-refresh').addEventListener('click', async () => {
  if (!cbFavorites.twitch.length) { cbSetStatus('チャンネルを追加してください', 'error'); return; }
  if (!settings.twClientId || !localStorage.getItem('mss-tw-token')) {
    cbSetStatus('Twitch Client ID と認証が必要です（動画ピッカーから認証してください）', 'error');
    return;
  }

  const btn = document.getElementById('cb-tw-refresh');
  btn.disabled    = true;
  btn.textContent = '更新中…';

  let authErr = null;
  await Promise.all(cbFavorites.twitch.map(async ({ username }) => {
    try {
      const url = await cbFetchTwitchThumbnail(username);
      const ch  = cbFavorites.twitch.find(c => c.username === username); // 待つ間に一覧が変わることがある
      if (url && ch) {
        ch.thumbnailUrl = url;
        ch.updatedAt    = Date.now();
      }
    } catch (err) {
      authErr = authErr ?? err;
    }
  }));

  cbSave();
  cbRenderTwList();
  btn.disabled    = false;
  btn.textContent = 'アイコン更新';
  cbSetStatus(
    authErr ? cbTwitchErrorMessage(authErr, 'アイコン更新に失敗しました') : 'Twitch アイコンを更新しました',
    authErr ? 'error' : 'ok'
  );
});

// YouTube リスト: 並び替え・削除・パネル展開（イベント委任）
document.getElementById('cb-yt-list').addEventListener('click', (e) => {
  if (e.target.closest('[data-reset-yt-sort]')) {
    cbYtLiveSorted = false; cbRenderYtList(); return;
  }

  const newPi = e.target.dataset.cbYtNew;
  if (newPi != null) { cbOpenNewUploads(Number(newPi)); return; }

  const upIdx = e.target.dataset.cbYtUp;
  if (upIdx != null) {
    cbSwapWithFilteredNeighbor('youtube', Number(upIdx), -1);
    cbSave(); cbRenderYtList(); return;
  }

  const downIdx = e.target.dataset.cbYtDown;
  if (downIdx != null) {
    cbSwapWithFilteredNeighbor('youtube', Number(downIdx), 1);
    cbSave(); cbRenderYtList(); return;
  }

  const delIdx = e.target.dataset.cbYtDel;
  if (delIdx != null) {
    cbYtLiveSorted = false;
    cbFavorites.youtube.splice(Number(delIdx), 1);
    cbSave();
    cbRenderYtList();
    return;
  }

  const openIdx  = e.target.dataset.cbYtOpen;
  const panelIdx = e.target.dataset.panel;
  if (openIdx != null && panelIdx != null) {
    const ch = cbFavorites.youtube[Number(openIdx)];
    if (!ch?.liveVideoId) return;
    const pi = Number(panelIdx);
    panels[pi].setPlatform('youtube');
    document.getElementById(`url-${pi}`).value = ch.liveVideoId;
    panels[pi].load(ch.liveVideoId);
    saveSettings({ [`p${pi}Platform`]: 'youtube', [`p${pi}Url`]: ch.liveVideoId });
    cbClose();
  }
});

// Twitch リスト: 並び替え・削除・パネル展開（イベント委任）
document.getElementById('cb-tw-list').addEventListener('click', (e) => {
  if (e.target.closest('[data-reset-tw-sort]')) {
    cbTwLiveSorted = false; cbRenderTwList(); return;
  }

  const upIdx = e.target.dataset.cbTwUp;
  if (upIdx != null) {
    cbSwapWithFilteredNeighbor('twitch', Number(upIdx), -1);
    cbSave(); cbRenderTwList(); return;
  }

  const downIdx = e.target.dataset.cbTwDown;
  if (downIdx != null) {
    cbSwapWithFilteredNeighbor('twitch', Number(downIdx), 1);
    cbSave(); cbRenderTwList(); return;
  }

  const delIdx = e.target.dataset.cbTwDel;
  if (delIdx != null) {
    cbTwLiveSorted = false;
    cbFavorites.twitch.splice(Number(delIdx), 1);
    cbSave();
    cbRenderTwList();
    return;
  }

  const openIdx  = e.target.dataset.cbTwOpen;
  const panelIdx = e.target.dataset.panel;
  if (openIdx != null && panelIdx != null) {
    const ch = cbFavorites.twitch[Number(openIdx)];
    if (!ch?.username) return;
    const pi = Number(panelIdx);
    panels[pi].setPlatform('twitch');
    document.getElementById(`url-${pi}`).value = ch.username;
    panels[pi].load(ch.username);
    saveSettings({ [`p${pi}Platform`]: 'twitch', [`p${pi}Url`]: ch.username });
    cbClose();
  }
});

// プレイリストリスト: 並び替え・削除・パネル展開（イベント委任）
document.getElementById('cb-pl-list').addEventListener('click', (e) => {
  const upIdx = e.target.dataset.cbPlUp;
  if (upIdx != null) {
    cbSwapWithFilteredNeighbor('playlists', Number(upIdx), -1);
    cbSave(); cbRenderPlaylistList(); return;
  }

  const downIdx = e.target.dataset.cbPlDown;
  if (downIdx != null) {
    cbSwapWithFilteredNeighbor('playlists', Number(downIdx), 1);
    cbSave(); cbRenderPlaylistList(); return;
  }

  const delIdx = e.target.dataset.cbPlDel;
  if (delIdx != null) {
    cbFavorites.playlists.splice(Number(delIdx), 1);
    cbSave();
    cbRenderPlaylistList();
    return;
  }

  const openIdx  = e.target.dataset.cbPlOpen;
  const panelIdx = e.target.dataset.panel;
  if (openIdx != null && panelIdx != null) {
    const pl = cbFavorites.playlists[Number(openIdx)];
    if (!pl) return;
    cbOpenPlaylistInPanel(pl, Number(panelIdx));
  }
});

// プレイリストをパネルに開く: 動画一覧を取得し、先頭動画を読み込んでリスト読み込みモードに入る
async function cbOpenPlaylistInPanel(pl, pi) {
  cbSetStatus(`プレイリスト "${pl.name}" を取得中…`);
  let videos;
  try {
    videos = await cbFetchPlaylistVideos(pl.playlistId);
  } catch (err) {
    cbSetStatus(`プレイリストの取得に失敗しました: ${err.message}`, 'error');
    return;
  }
  if (!videos.length) {
    cbSetStatus('プレイリストに動画が見つかりませんでした', 'error');
    return;
  }
  panels[pi].setPlatform('youtube');
  panels[pi].enterPlaylistMode(pl.playlistId, videos);
  saveSettings({ [`p${pi}Platform`]: 'youtube', [`p${pi}PlaylistId`]: pl.playlistId, [`p${pi}Url`]: videos[0].videoId });
  cbClose();
}

// 登録チャンネルの新着を取得し、指定パネル用の一覧画面を開く（選ぶまで動画は切り替えない）
let cbNewUploadsBusy = false;
async function cbOpenNewUploads(pi) {
  if (cbNewUploadsBusy) return;
  cbNewUploadsBusy = true;
  const listId = NEW_UPLOADS_PREFIX + (cbActiveGroup.youtube ?? '');
  cbRenderYtList();
  cbSetStatus('新着動画を取得中…');
  let videos = [];
  let error  = '新着動画を取得できませんでした（APIの上限か、通信エラーの可能性があります）';
  try {
    videos = await cbFetchPlaylistVideos(listId);
  } catch (err) {
    error = `新着動画の取得に失敗しました: ${err.message}`;
  }
  cbNewUploadsBusy = false;
  cbRenderYtList();
  if (!videos.length) { cbSetStatus(error, 'error'); return; }
  if (!panels[pi]) return; // 取得中にパネルが減らされた
  cbSetStatus(`新着動画 ${videos.length} 本を取得しました`, 'ok');
  panels[pi].setPlatform('youtube');
  panels[pi].enterPlaylistMode(listId, videos, { loadFirst: false });
  saveSettings({ [`p${pi}Platform`]: 'youtube', [`p${pi}PlaylistId`]: listId });
  cbClose();
  openZapSheet(pi);
}

// チャンネルのグループ移動（編集モード中のセレクトボックス）
document.getElementById('cb-yt-list').addEventListener('change', (e) => {
  const sel = e.target.closest('[data-cb-yt-group-move]');
  if (!sel) return;
  const i = Number(sel.dataset.cbYtGroupMove);
  cbFavorites.youtube[i].groupId = sel.value || null;
  cbSave();
  cbRenderYtList();
});

document.getElementById('cb-tw-list').addEventListener('change', (e) => {
  const sel = e.target.closest('[data-cb-tw-group-move]');
  if (!sel) return;
  const i = Number(sel.dataset.cbTwGroupMove);
  cbFavorites.twitch[i].groupId = sel.value || null;
  cbSave();
  cbRenderTwList();
});

// ===== チャンネルブラウザ内ステータス（モバイルで底部ステータスバーが隠れる対策） =====

let cbStatusTimer = null;
function cbSetStatus(msg, type = 'info') {
  setStatus(msg, type); // 底部ステータスバーも更新（デスクトップ用）
  const el = document.getElementById('cb-status-bar');
  if (!el) return;
  el.textContent    = msg;
  el.dataset.type   = type;
  el.hidden         = false;
  clearTimeout(cbStatusTimer);
  cbStatusTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

// YouTube: 動画ピッカーを新タブで開く
document.getElementById('cb-yt-picker').addEventListener('click', () => {
  const pickerUrl = new URL('../picker/index.html', location.href).href;
  window.open(pickerUrl, 'mss-picker');
});

// Twitch: チャンネルピッカーを新タブで開く
document.getElementById('cb-tw-picker').addEventListener('click', () => {
  const pickerUrl = new URL('../picker/index.html?tab=twitch', location.href).href;
  window.open(pickerUrl, 'mss-picker');
});

// Twitch: その他操作トグル（アイコン更新などを折りたたむ）
document.getElementById('cb-tw-more').addEventListener('click', () => {
  const sec = document.getElementById('cb-tw-secondary');
  const btn = document.getElementById('cb-tw-more');
  const opening = sec.hidden;
  sec.hidden = !opening;
  btn.textContent = opening ? '▲' : '▼';
});

// 編集モード切替（並べ替え・削除・グループ移動ボタンの誤操作防止）
document.getElementById('cb-yt-edit-toggle').addEventListener('click', () => {
  cbEditMode.youtube = !cbEditMode.youtube;
  document.getElementById('cb-yt-edit-toggle').classList.toggle('is-active', cbEditMode.youtube);
  document.getElementById('cb-yt-edit-toggle').textContent = cbEditMode.youtube ? '✓ 完了' : '✏ 編集';
  cbRenderYtList();
});

document.getElementById('cb-tw-edit-toggle').addEventListener('click', () => {
  cbEditMode.twitch = !cbEditMode.twitch;
  document.getElementById('cb-tw-edit-toggle').classList.toggle('is-active', cbEditMode.twitch);
  document.getElementById('cb-tw-edit-toggle').textContent = cbEditMode.twitch ? '✓ 完了' : '✏ 編集';
  cbRenderTwList();
});

document.getElementById('cb-pl-edit-toggle').addEventListener('click', () => {
  cbEditMode.playlists = !cbEditMode.playlists;
  document.getElementById('cb-pl-edit-toggle').classList.toggle('is-active', cbEditMode.playlists);
  document.getElementById('cb-pl-edit-toggle').textContent = cbEditMode.playlists ? '✓ 完了' : '✏ 編集';
  cbRenderPlaylistList();
});

// picker ページからの BroadcastChannel メッセージを受信
try {
  const pickerBC = new BroadcastChannel('mss-picker');
  pickerBC.addEventListener('message', (e) => {
    const { type, platform, videoId, panelIdx } = e.data || {};
    if (type !== 'mss-open-video' || !videoId) return;
    const pi = Number(panelIdx);
    if (!Number.isFinite(pi) || pi < 0 || pi >= panels.length) return;
    const plat = platform === 'youtube' ? 'youtube' : 'twitch';
    panels[pi].setPlatform(plat);
    document.getElementById(`url-${pi}`).value = videoId;
    panels[pi].load(videoId);
    saveSettings({ [`p${pi}Platform`]: plat, [`p${pi}Url`]: videoId });
    setStatus(`P${pi + 1} に動画を読み込みました（ピッカーから）`, 'ok');
  });
} catch {}

// 起動時にお気に入りをロード
cbLoad();

// 動画ピッカーなど別のタブで登録が変わったら読み直す。
// 古い一覧を持ったまま次に保存すると、別のタブで登録したチャンネルを消してしまうため
window.addEventListener('storage', (e) => {
  if (e.key !== CB_STORAGE_KEY) return;
  cbReload();
  cloudSync?.schedule();
});

// 保存されている登録を読み直して表示する
function cbReload() {
  const ytLive = new Map(cbFavorites.youtube.map(ch => [ch.channelId, ch]));
  const twLive = new Map(cbFavorites.twitch.map(ch => [ch.username, ch]));
  cbLoad();
  // ライブ確認の結果は保存していないので、読み直す前のものを引き継ぐ
  for (const ch of cbFavorites.youtube) {
    const { liveVideoId = null, liveTitle = null } = ytLive.get(ch.channelId) ?? {};
    Object.assign(ch, { liveVideoId, liveTitle });
  }
  for (const ch of cbFavorites.twitch) {
    const { isLive = false, liveTitle = null } = twLive.get(ch.username) ?? {};
    Object.assign(ch, { isLive, liveTitle });
  }
  for (const platform of ['youtube', 'twitch']) {
    const active = cbActiveGroup[platform];
    if (active && active !== 'none' && !cbGroups[platform].some(g => g.id === active)) cbActiveGroup[platform] = null;
    cbRenderGroupManage(platform);
  }
  cbRenderYtList();
  cbRenderTwList();
  cbRenderPlaylistList();
  cbFillNames();
}
cbRenderStampDictList();

// 共有で届いた登録はIDだけなので、名前と画像をYouTubeから取り直す
const cbNameTried = new Set(); // 削除済みなどで取れないIDを何度も問い合わせない
async function cbFillNames() {
  if (!settings.ytApiKey) return;
  let filled = false;
  for (const [list, idKey, api] of [['youtube', 'channelId', 'channels'], ['playlists', 'playlistId', 'playlists']]) {
    const ids = cbFavorites[list].filter(x => x.name === x[idKey] && !cbNameTried.has(x[idKey])).map(x => x[idKey]);
    ids.forEach(id => cbNameTried.add(id));
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const url = new URL(`https://www.googleapis.com/youtube/v3/${api}`);
      url.searchParams.set('part', 'snippet');
      url.searchParams.set('id', chunk.join(','));
      url.searchParams.set('maxResults', '50');
      url.searchParams.set('key', settings.ytApiKey);
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        for (const item of (await res.json()).items ?? []) {
          const target = cbFavorites[list].find(x => x[idKey] === item.id);
          if (!target) continue;
          target.name         = item.snippet.title;
          target.thumbnailUrl = item.snippet.thumbnails?.default?.url ?? null;
          target.updatedAt    = Date.now();
          filled = true;
        }
      } catch {
        chunk.forEach(id => cbNameTried.delete(id)); // 通信の失敗なら次の機会にやり直す
      }
    }
  }
  if (!filled) return;
  cbSave();
  cbRenderYtList();
  cbRenderPlaylistList();
}

// ===== PCとスマホの共有 =====

let syncError = null;
cloudSync = createCloudSync({
  favKey: CB_STORAGE_KEY,
  posKey: PLAYBACK_POS_KEY,
  posMax: PLAYBACK_POS_MAX,
  stampKey: STAMP_DICT_KEY,
  stampMax: STAMP_DICT_MAX_CHANNELS,
  onFavorites: cbReload,
  onStamps: cbRenderStampDictList,
  isEditing: () => !!document.activeElement?.closest?.('#channel-browser input, #channel-browser select'),
  onStatus({ user, busy, error, at }) {
    document.getElementById('btn-sync-login').hidden  = !!user;
    document.getElementById('btn-sync-now').hidden    = !user;
    document.getElementById('btn-sync-logout').hidden = !user;
    document.getElementById('btn-sync-now').disabled  = busy;
    const time = at && new Date(at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    document.getElementById('sync-status').textContent =
      error ? `⚠ ${error}`
      : !user ? 'ログインすると、登録・再生状況・スタンプ辞書を自動で共有します'
      : `${user.email} ・ ${busy ? '共有中…' : time ? `${time} に共有しました` : '準備中…'}`;
    if (busy) return;
    if (error && error !== syncError) setStatus(`共有: ${error}`, 'error');
    syncError = error;
  },
});

document.getElementById('btn-sync-login').addEventListener('click', () => cloudSync.login());
document.getElementById('btn-sync-now').addEventListener('click', () => cloudSync.sync());
document.getElementById('btn-sync-logout').addEventListener('click', () => cloudSync.logout());
cbFillNames();

// ===== チャンネル共有（PC → Android） =====

function cbExport() {
  const data = {
    yt: cbFavorites.youtube.map(ch => ({ i: ch.channelId, n: ch.name, g: ch.groupId || undefined })),
    tw: cbFavorites.twitch.map(ch => ({ u: ch.username, g: ch.groupId || undefined })),
    pl: cbFavorites.playlists.map(pl => ({ i: pl.playlistId, n: pl.name })),
    gy: cbGroups.youtube.map(g => ({ i: g.id, n: g.name })),
    gt: cbGroups.twitch.map(g => ({ i: g.id, n: g.name })),
  };
  const json = JSON.stringify(data);
  // URL-safe base64: +→- /→_ =省略。% エンコード不要になりアプリ経由でも壊れない
  const b64 = btoa(encodeURIComponent(json).replace(/%([0-9A-F]{2})/g,
    (_, p) => String.fromCharCode(parseInt(p, 16))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  return location.origin + location.pathname + '?import-ch=' + b64;
}

// 取り込みURLは誰でも作れるため、IDとして正しい形のものだけを受け付ける
const isSafeId = (id) => typeof id === 'string' && /^[\w-]{1,80}$/.test(id);
const importName = (name, id) => String(name || id).slice(0, 200);

function cbImport(b64raw) {
  try {
    // URL-safe(-/_)・標準(+/)どちらにも対応し、パディングを正規化してから atob
    const unpadded = b64raw.replace(/-/g, '+').replace(/_/g, '/').replace(/=/g, '');
    const b64 = unpadded + '='.repeat((4 - unpadded.length % 4) % 4);
    const json = decodeURIComponent(
      Array.from(atob(b64), c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    );
    const data = JSON.parse(json);

    // グループを先に取り込む（同じ id が無ければ追加。チャンネル側の groupId 参照を維持するため id はそのまま流用）
    for (const g of (data.gy || [])) {
      if (isSafeId(g.i) && !cbGroups.youtube.some(x => x.id === g.i)) cbGroups.youtube.push({ id: g.i, name: importName(g.n, g.i) });
    }
    for (const g of (data.gt || [])) {
      if (isSafeId(g.i) && !cbGroups.twitch.some(x => x.id === g.i)) cbGroups.twitch.push({ id: g.i, name: importName(g.n, g.i) });
    }

    let added = 0;
    for (const ch of (data.yt || [])) {
      if (isSafeId(ch.i) && !cbFavorites.youtube.some(c => c.channelId === ch.i)) {
        const groupId = ch.g && cbGroups.youtube.some(g => g.id === ch.g) ? ch.g : null;
        cbFavorites.youtube.push({ channelId: ch.i, name: importName(ch.n, ch.i), thumbnailUrl: null, groupId, liveVideoId: null, liveTitle: null });
        added++;
      }
    }
    for (const ch of (data.tw || [])) {
      if (isSafeId(ch.u) && !cbFavorites.twitch.some(c => c.username === ch.u)) {
        const groupId = ch.g && cbGroups.twitch.some(g => g.id === ch.g) ? ch.g : null;
        cbFavorites.twitch.push({ username: ch.u, groupId });
        added++;
      }
    }
    for (const pl of (data.pl || [])) {
      if (isSafeId(pl.i) && !cbFavorites.playlists.some(p => p.playlistId === pl.i)) {
        cbFavorites.playlists.push({ playlistId: pl.i, name: importName(pl.n, pl.i), thumbnailUrl: null });
        added++;
      }
    }
    if (added > 0) cbSave();
    return added;
  } catch { return -1; }
}

// スタンプ辞書の書き出し/読み込み（別端末への共有用）
document.getElementById('btn-stamp-dict-export').addEventListener('click', () => {
  exportStampDictionary();
  setStatus('スタンプ辞書を書き出しました', 'ok');
});
document.getElementById('btn-stamp-dict-import').addEventListener('click', () => {
  document.getElementById('stamp-dict-file').click();
});
document.getElementById('stamp-dict-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const { channelCount, entryCount, skippedCount } = await importStampDictionaryFile(file);
    cbRenderStampDictList();
    cloudSync?.schedule();
    const skipMsg = skippedCount ? `、${skippedCount}チャンネルはローカルの方が新しいためスキップ` : '';
    setStatus(`スタンプ辞書を読み込みました（${channelCount}チャンネル・${entryCount}件${skipMsg}）`, 'ok');
  } catch (err) {
    setStatus(`スタンプ辞書の読み込みに失敗しました: ${err.message}`, 'error');
  }
});

// 📤 共有ボタン
document.getElementById('btn-cb-share').addEventListener('click', () => {
  const panel = document.getElementById('cb-share-panel');
  const isHidden = panel.hidden;
  panel.hidden = !isHidden;
  if (!isHidden) return;
  const url = cbExport();
  document.getElementById('cb-share-url-text').textContent = url;
});

// コピーボタン
document.getElementById('btn-cb-copy').addEventListener('click', async () => {
  const url = document.getElementById('cb-share-url-text').textContent;
  try {
    await navigator.clipboard.writeText(url);
    cbSetStatus('URL をコピーしました', 'ok');
  } catch {
    cbSetStatus('コピーできませんでした（手動でコピーしてください）', 'error');
  }
});

