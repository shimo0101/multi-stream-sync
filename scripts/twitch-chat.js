/**
 * Twitch IRC over WebSocket クライアント。
 * justinfan 匿名接続で公開チャンネルのチャットを受信する（API キー不要）。
 *
 * プロトコル:
 *   NICK justinfan{5桁乱数}
 *   JOIN #channelname
 *   PRIVMSG ← チャットメッセージ
 *   PING/PONG ← キープアライブ（4分ごとに送信）
 */

// スタンプ連打のコメントが行を長く占有しないよう、1コメントに表示する画像の数を制限する
const MAX_EMOTES_PER_COMMENT = 10;

export class TwitchChatClient {
  #ws = null;
  #channel = null;
  #pingTimer = null;
  #onMessage;
  #onError;
  #onStatusChange;

  constructor({ onMessage = () => {}, onError = () => {}, onStatusChange = () => {} }) {
    this.#onMessage = onMessage;
    this.#onError = onError;
    this.#onStatusChange = onStatusChange;
  }

  /**
   * 指定チャンネルの IRC に接続する。
   * @param {string} channel - チャンネル名（# なし）
   */
  connect(channel) {
    this.disconnect();
    this.#channel = channel.toLowerCase();
    this.#onStatusChange('connecting');

    this.#ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');

    this.#ws.onopen = () => {
      const nick = `justinfan${Math.floor(Math.random() * 80000) + 10000}`;
      this.#send('CAP REQ :twitch.tv/tags');
      this.#send('PASS SCHMOOPIIE');
      this.#send(`NICK ${nick}`);
      this.#send(`JOIN #${this.#channel}`);
      // Twitch は PING 無応答が続くと切断するため 4 分ごとに PING を送信
      this.#pingTimer = setInterval(() => this.#send('PING :tmi.twitch.tv'), 4 * 60 * 1000);
    };

    this.#ws.onmessage = (e) => {
      for (const line of e.data.split('\r\n')) {
        this.#handleLine(line.trim());
      }
    };

    this.#ws.onerror = () => {
      this.#onError('WebSocket 接続エラー');
      this.#cleanup('idle');
    };

    this.#ws.onclose = (e) => {
      // コード 1000（正常終了）はユーザー操作によるもの = 通知不要
      if (e.code !== 1000) {
        this.#onError(`接続が切断されました（code: ${e.code}）`);
      }
      this.#cleanup('idle');
    };
  }

  disconnect() {
    if (!this.#ws) return;
    // onclose で 'idle' が呼ばれないよう先に null 化
    const ws = this.#ws;
    this.#ws = null;
    ws.onclose = null;
    ws.close(1000);
    this.#cleanup('idle');
  }

  isConnected() {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  // ---- private ----

  #send(msg) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(msg);
  }

  #handleLine(line) {
    if (!line) return;

    // サーバー PING に即 PONG
    if (line.startsWith('PING')) {
      this.#send(line.replace('PING', 'PONG'));
      return;
    }

    // 376 = End of MOTD（JOIN が完了した後に来る）→ live 状態に遷移
    if (/ 376 /.test(line) || / 001 /.test(line)) {
      this.#onStatusChange('live');
      return;
    }

    // タグ付き PRIVMSG（CAP REQ twitch.tv/tags 取得後）
    // @badge-info=...;badges=broadcaster/1,moderator/1,subscriber/0;... :nick!... PRIVMSG #ch :text
    const tagged = line.match(/^@(\S+) :\w+!\w+@\S+ PRIVMSG #\S+ :(.+)$/);
    if (tagged) {
      const [, tagStr, rawText] = tagged;
      const tags        = Object.fromEntries(tagStr.split(';').map(t => t.split('=')));
      const badges      = tags.badges ?? '';
      const isOwner     = badges.includes('broadcaster');
      const isModerator = badges.includes('moderator');
      const isMember    = badges.includes('subscriber') || badges.includes('founder');
      // /me のコメントは "\x01ACTION 本文\x01" で届き、emotes の位置は本文の先頭から数える
      const body        = rawText.replace(/^\x01ACTION (.*)\x01$/, '$1');
      const { text, stamps } = TwitchChatClient.#extractEmotes(body, tags.emotes ?? '');
      if (!text && !stamps.length) return;
      this.#onMessage({ text, stamps, isOwner, isModerator, isMember });
      return;
    }

    // タグなし PRIVMSG（フォールバック）
    const plain = line.match(/^:\w+!\w+@\S+ PRIVMSG #\S+ :(.+)$/);
    if (plain) {
      this.#onMessage({ text: plain[1], stamps: [], isOwner: false, isModerator: false, isMember: false });
    }
  }

  // emotes タグ（例: "25:0-4/354:6-10,15-19"）を使い、本文からスタンプ部分を取り除いて画像情報に変換する
  static #extractEmotes(text, emoteStr) {
    const chars  = [...text]; // 位置は Unicode コードポイント単位で届く
    const ranges = [];
    for (const part of emoteStr.split('/')) {
      const [id, positions] = part.split(':');
      if (!id || !positions) continue;
      for (const range of positions.split(',')) {
        const [start, end] = range.split('-').map(Number);
        if (Number.isInteger(start) && Number.isInteger(end)) ranges.push({ id, start, end });
      }
    }
    if (!ranges.length) return { text, stamps: [] };

    ranges.sort((a, b) => a.start - b.start);
    const stamps = ranges.slice(0, MAX_EMOTES_PER_COMMENT).map(({ id, start, end }) => ({
      url:          `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/static/dark/2.0`,
      fallbackText: chars.slice(start, end + 1).join(''),
    }));

    for (const { start, end } of ranges.reverse()) chars.splice(start, end - start + 1); // 末尾から削除して位置のずれを防ぐ
    return { text: chars.join('').replace(/\s{2,}/g, ' ').trim(), stamps };
  }

  #cleanup(status) {
    clearInterval(this.#pingTimer);
    this.#pingTimer = null;
    this.#channel = null;
    this.#onStatusChange(status);
  }
}
