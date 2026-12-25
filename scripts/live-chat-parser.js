/**
 * yt-dlpで取得したアーカイブのライブチャット（.live_chat.json）を解析する。
 */

// yt-dlpのデフォルト出力テンプレート（%(title)s [%(id)s].%(ext)s）では
// ファイル名に "[動画ID]" が含まれるため、そこから動画IDを取り出す。
// 複数の "[...]" があり得るので、動画ID(11文字)のパターンに一致する最後の候補を採用する
export function extractYouTubeIdFromFilename(name) {
  const matches = [...(name ?? '').matchAll(/\[([A-Za-z0-9_-]{11})\]/g)];
  return matches.length ? matches[matches.length - 1][1] : null;
}

// message.runs（テキスト・絵文字/スタンプが混在する配列）からテキストとスタンプ画像情報を抽出する。
// 投稿者（配信チャンネル）ごとに固有のスタンプ画像URLはrun自体に含まれているため、
// 手動でチャンネルごとに登録する必要はない。画像URLが取れない絵文字はテキストにフォールバックする
function extractLiveChatMessage(runs) {
  let text = '';
  const stamps = [];
  for (const r of runs ?? []) {
    if (typeof r.text === 'string') {
      text += r.text;
      continue;
    }
    if (r.emoji) {
      const url       = r.emoji.image?.thumbnails?.[0]?.url ?? null;
      const shortcuts  = r.emoji.shortcuts ?? [];
      const shortcut   = shortcuts[0] ?? r.emoji.emojiId ?? '';
      // ライブ中の公式APIがdisplayMessageにどの表記を埋め込むかはshortcuts内で不定なため、
      // 辞書登録(registerStamps)で全候補をキーにできるようshortcuts配列ごと渡す
      if (url) stamps.push({ url, fallbackText: shortcut, shortcuts });
      else if (shortcut) text += shortcut;
    }
  }
  return { text, stamps };
}

// yt-dlp `--write-subs --sub-langs live_chat` で取得した .live_chat.json（JSON Lines形式）を解析する。
// 1行 = 1つの replayChatItemAction。videoOffsetTimeMsec が動画内の経過時間（ミリ秒）。
export function parseLiveChatJsonl(text) {
  const items = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }

    const rca = obj.replayChatItemAction;
    if (!rca) continue;
    const offsetMs = Number(rca.videoOffsetTimeMsec);
    if (!Number.isFinite(offsetMs)) continue;

    for (const action of rca.actions ?? []) {
      const item = action.addChatItemAction?.item;
      if (!item) continue;

      const isPaid   = !!item.liveChatPaidMessageRenderer;
      const renderer = item.liveChatTextMessageRenderer ?? item.liveChatPaidMessageRenderer;
      if (!renderer) continue; // メンバー入会等の非テキストイベントは対象外

      const author    = renderer.authorName?.simpleText ?? '';
      const { text: text_, stamps } = extractLiveChatMessage(renderer.message?.runs);
      const amount    = isPaid ? (renderer.purchaseAmountText?.simpleText ?? '') : '';
      const avatarUrl = renderer.authorPhoto?.thumbnails?.[0]?.url ?? null;
      const displayText = amount ? `[${amount}] ${text_}` : text_;

      if (!displayText.trim() && !stamps.length) continue; // 本文・スタンプとも無ければ表示しない

      items.push({
        offsetMs,
        author,
        text: displayText,
        stamps,
        color: isPaid ? 'rgba(250,204,21,0.95)' : 'rgba(255,255,255,0.85)',
        avatarUrl,
      });
    }
  }
  items.sort((a, b) => a.offsetMs - b.offsetMs);
  return items;
}
