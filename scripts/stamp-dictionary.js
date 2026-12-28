/**
 * スタンプ辞書。アーカイブ解析で覚えたスタンプ画像を、ライブチャットでも使えるようにする。
 * localStorage に { [channelId]: { entries: { ":shortcut:": 画像URL }, at: 更新日時 } } の形で保存する。
 */

export const STAMP_DICT_KEY = 'mss-stamp-dictionary';
export const STAMP_DICT_MAX_CHANNELS = 50; // 辞書に保持するチャンネル数の上限（超えたら古い順に削除）

export function loadStampDictionary() {
  try { return JSON.parse(localStorage.getItem(STAMP_DICT_KEY) || '{}'); } catch { return {}; }
}

function saveStampDictionary(dict) {
  try { localStorage.setItem(STAMP_DICT_KEY, JSON.stringify(dict)); } catch {}
}

// チャンネル数が上限を超えたら、更新日時(at)が古いものから削除する
function trimStampDictionary(dict) {
  const keys = Object.keys(dict);
  if (keys.length > STAMP_DICT_MAX_CHANNELS) {
    keys.sort((a, b) => dict[a].at - dict[b].at);
    for (const k of keys.slice(0, keys.length - STAMP_DICT_MAX_CHANNELS)) delete dict[k];
  }
}

// アーカイブ解析で見つかったスタンプ（{url, fallbackText, shortcuts?}の配列）を、指定チャンネルの辞書にマージする
export function registerStamps(channelId, stamps) {
  if (!channelId || !stamps?.length) return;
  const dict  = loadStampDictionary();
  const entry = dict[channelId] ?? { entries: {}, at: 0 };
  for (const s of stamps) {
    if (!s.url) continue;
    // shortcuts配列（表記ゆれ全候補）があれば全てを辞書キーとして登録する。
    // ライブ中に公式APIが実際にどの表記をdisplayMessageへ埋め込むかは不定なため、
    // 1候補(fallbackText)だけだと一致せず画像置換が効かないケースがあった
    const keys = s.shortcuts?.length ? s.shortcuts : (s.fallbackText ? [s.fallbackText] : []);
    for (const key of keys) entry.entries[key] = s.url;
  }
  entry.at = Date.now();
  dict[channelId] = entry;

  trimStampDictionary(dict);
  saveStampDictionary(dict);
}

// スタンプ辞書全体をJSONファイルとしてダウンロードする（別端末への共有用）
export function exportStampDictionary() {
  const json = JSON.stringify(loadStampDictionary(), null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = 'mss-stamp-dictionary.json';
  a.click();
  URL.revokeObjectURL(url);
}

// exportStampDictionary()で書き出したJSONファイルを取り込み、既存の辞書にマージする。
// チャンネル単位で「新しい版（at）」を管理し、取り込み側のatがローカルより新しい場合のみ反映する
// （複数端末間で古いファイルを読み込んでも、ローカルの新しいスタンプ登録が上書きされて消えることがない）
export async function importStampDictionaryFile(file) {
  let imported;
  try {
    imported = JSON.parse(await file.text());
  } catch {
    throw new Error('ファイルの形式が正しくありません');
  }
  if (typeof imported !== 'object' || imported === null) throw new Error('ファイルの形式が正しくありません');

  const dict = loadStampDictionary();
  let channelCount = 0;
  let entryCount   = 0;
  let skippedCount = 0;
  for (const [channelId, src] of Object.entries(imported)) {
    if (!src?.entries || typeof src.entries !== 'object') continue;
    const importAt = typeof src.at === 'number' ? src.at : 0;
    const existing  = dict[channelId];
    if (existing && existing.at >= importAt) { skippedCount++; continue; }

    const entry = existing ?? { entries: {}, at: 0 };
    for (const [shortcut, url] of Object.entries(src.entries)) {
      if (typeof shortcut === 'string' && typeof url === 'string') {
        entry.entries[shortcut] = url;
        entryCount++;
      }
    }
    entry.at = importAt;
    dict[channelId] = entry;
    channelCount++;
  }

  trimStampDictionary(dict);
  saveStampDictionary(dict);
  return { channelCount, entryCount, skippedCount };
}

// テキスト中の ":shortcut:" パターンを、指定チャンネルの辞書と照合してスタンプ画像に置き換える。
// 該当が無ければテキストのまま（従来通り）
export function applyKnownStamps(text, channelId) {
  if (!channelId || !text) return { text, stamps: [] };
  const entries = loadStampDictionary()[channelId]?.entries;
  if (!entries) return { text, stamps: [] };

  // ショートカット名は日本語等の非ASCII文字を含むことがあるため、コロンで挟まれた
  // 空白・コロン以外の文字列を広く許容する（辞書に無いものはこの後のlookupで自然に弾かれる）
  const re = /:[^\s:]+:/g;
  let result    = '';
  let lastIndex = 0;
  const stamps  = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    const url = entries[match[0]];
    if (url) {
      result += text.slice(lastIndex, match.index);
      stamps.push({ url, fallbackText: match[0] });
      lastIndex = re.lastIndex;
    }
  }
  result += text.slice(lastIndex);
  return { text: result, stamps };
}
