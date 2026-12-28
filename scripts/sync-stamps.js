// スタンプ辞書をPCとスマホで合わせる処理（通信や画面には触れない）
//
// 辞書は { [channelId]: { entries: { ":名前:": 画像URL }, at: 更新日時 } }。両方の端末で覚えたものを足し合わせる。
// 毎回すべてを読まずに済むよう、チャンネルごとの目印（中身から作る短い文字列）だけの目次で違いを調べる。

const isChannelId = (id) => /^UC[\w-]{22}$/.test(id);
const isName      = (name) => /^:[^\s:]{1,100}:$/.test(name);
const isTime      = (at) => Number.isFinite(at) && at >= 0;
// スタンプ画像の配信元だけを受け付ける（共有データに別のURLが混ざっても読み込まない）
const isImageUrl  = (url) => typeof url === 'string' && url.length <= 300 &&
  /^https:\/\/((yt|lh)\d\.(ggpht|googleusercontent)\.com|fonts\.gstatic\.com)\/[\w./=~%-]+$/.test(url);

const MAX_ENTRIES = 1500; // Firestoreの1件の上限（1MiB）に収める

// 1チャンネル分を読み取る。形のおかしいものは除き、同じ中身なら必ず同じ並びにする
export function cleanChannel(raw) {
  if (!isTime(raw?.at)) return null;
  const list = Object.entries(raw.entries ?? {}).filter(([name, url]) => isName(name) && isImageUrl(url));
  if (!list.length) return null;
  list.sort(([a], [b]) => (a < b ? -1 : 1));
  return { at: raw.at, entries: Object.fromEntries(list.slice(0, MAX_ENTRIES)) };
}

export function cleanStamps(raw) {
  const out = {};
  for (const [id, entry] of Object.entries(raw ?? {})) {
    const channel = isChannelId(id) && cleanChannel(entry);
    if (channel) out[id] = channel;
  }
  return out;
}

// 目次を読み取る: { [channelId]: { at, h: 目印 } }
export function cleanIndex(raw) {
  const out = {};
  for (const [id, e] of Object.entries(raw ?? {})) {
    if (isChannelId(id) && isTime(e?.at) && typeof e.h === 'string') out[id] = { at: e.at, h: e.h };
  }
  return out;
}

// 2台分を足し合わせる。同じ名前で画像が違うときは、あとから更新したほうを使う
export function mergeChannel(a, b) {
  if (!a || !b) return a ?? b ?? null;
  const [older, newer] = a.at < b.at || (a.at === b.at && JSON.stringify(a) < JSON.stringify(b)) ? [a, b] : [b, a];
  return cleanChannel({ at: newer.at, entries: { ...older.entries, ...newer.entries } });
}

// 中身の目印（cyrb53）。改ざんを防ぐものではなく、違いを見つけるためだけに使う
export function fingerprint(channel) {
  if (!channel) return '';
  const s = JSON.stringify(channel);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// 両方のチャンネルのうち、更新が新しいものから上限まで残す
export function newestIds(local, index, max) {
  const at = (id) => Math.max(local[id]?.at ?? 0, index[id]?.at ?? 0);
  return [...new Set([...Object.keys(local), ...Object.keys(index)])]
    .sort((x, y) => at(y) - at(x) || (x < y ? -1 : 1)).slice(0, max).sort();
}

// 合わせた結果を端末の辞書に戻す。通信中に増えた分と、共有しない形の項目もそのまま残す
export function toDictionary(raw, merged, max) {
  const out = { ...raw };
  for (const [id, channel] of Object.entries(merged)) {
    const both = mergeChannel(cleanChannel(raw?.[id]), channel);
    out[id] = { ...raw?.[id], entries: { ...raw?.[id]?.entries, ...both.entries }, at: both.at };
  }
  const keep = Object.keys(out).sort((x, y) => (out[y]?.at ?? 0) - (out[x]?.at ?? 0) || (x < y ? -1 : 1)).slice(0, max);
  for (const id of Object.keys(out)) if (!keep.includes(id)) delete out[id];
  return out;
}
