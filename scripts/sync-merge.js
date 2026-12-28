// PCとスマホの記録を合わせる処理（通信や画面には触れない）
//
// 登録（チャンネル・再生リスト・グループ）は1件ごとに「最後に変えた時刻」を持たせ、新しいほうを残す。
// 消した登録は「消した」という記録（del）を残し、もう一方の端末でも消えるようにする。
// 名前や画像は共有せず、IDとグループだけを扱う（YouTubeの規約に合わせ、各端末で取り直す）。

const TYPES = {
  yt: { list: 'youtube',       id: 'channelId' },
  tw: { list: 'twitch',        id: 'username' },
  pl: { list: 'playlists',     id: 'playlistId' },
  gy: { list: 'groupsYoutube', id: 'id' },
  gt: { list: 'groupsTwitch',  id: 'id' },
};
const GROUP_OF  = { yt: 'gy', tw: 'gt' };
const DEL_KEEP  = 180 * 24 * 60 * 60 * 1000; // 消した記録を残す期間
const MASS_LOSS = 3;                         // 一度にこの件数以上が丸ごと消えていたら、操作ではなく事故とみなす

const isId   = (id) => typeof id === 'string' && /^[\w-]{1,80}$/.test(id);
const isTime = (at) => Number.isFinite(at) && at >= 0;
const same   = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function valueOf(type, item) {
  if (GROUP_OF[type]) return { g: isId(item.groupId) ? item.groupId : null };
  if (type === 'pl')  return {};
  return { n: String(item.name || item.id).slice(0, 200) };
}

const emptyDoc = () => ({ items: {}, order: {} });

// 共有データを読み取る。形のおかしい項目は取り込まない
export function cleanDoc(raw) {
  const doc = emptyDoc();
  for (const [key, e] of Object.entries(raw?.items ?? {})) {
    const type = key.slice(0, 2), id = key.slice(3);
    if (!Object.hasOwn(TYPES, type) || key[2] !== ':' || !isId(id) || !isTime(e?.at)) continue;
    doc.items[key] = e.del
      ? { at: e.at, del: true }
      : { at: e.at, v: valueOf(type, { id, groupId: e.v?.g, name: e.v?.n }) };
  }
  for (const type of Object.keys(TYPES)) {
    const o = raw?.order?.[type];
    if (Array.isArray(o?.v) && isTime(o.at)) doc.order[type] = { at: o.at, v: [...new Set(o.v.filter(isId))] };
  }
  return doc;
}

// 端末の登録一覧 → 時刻なしの共有形式
function readLocal(fav) {
  const items = {}, order = {};
  for (const [type, { list, id }] of Object.entries(TYPES)) {
    order[type] = [];
    for (const item of Array.isArray(fav?.[list]) ? fav[list] : []) {
      const key = `${type}:${item?.[id]}`;
      if (!isId(item?.[id]) || items[key]) continue;
      items[key] = valueOf(type, item);
      order[type].push(item[id]);
    }
  }
  return { items, order };
}

// 前回合わせた内容（base）と比べ、この端末で変わったところに時刻を付ける
export function stampLocal(fav, base, now) {
  const local = readLocal(fav);
  const doc   = emptyDoc();
  const after = (at) => Math.max(now, (at ?? 0) + 1); // 時計のずれがあっても、見たあとの変更が必ず勝つようにする

  const lost = new Set(Object.keys(TYPES).filter(type =>
    !local.order[type].length &&
    Object.entries(base.items).filter(([k, e]) => k.startsWith(type + ':') && !e.del).length >= MASS_LOSS));

  for (const [key, e] of Object.entries(base.items)) {
    if (local.items[key]) continue;
    doc.items[key] = e.del || lost.has(key.slice(0, 2)) ? e : { at: after(e.at), del: true };
  }
  for (const [key, v] of Object.entries(local.items)) {
    const e = base.items[key];
    doc.items[key] = e && !e.del && same(e.v, v) ? e : { at: after(e?.at), v };
  }
  for (const type of Object.keys(TYPES)) {
    const o = base.order[type];
    doc.order[type] = o && (lost.has(type) || same(o.v, local.order[type])) ? o : { at: after(o?.at), v: local.order[type] };
  }
  return doc;
}

// 初めてつなぐとき: 両方の登録を合わせるだけで、どちらの登録も消さない
export function stampFirst(fav, cloud, now) {
  const local = readLocal(fav);
  const doc   = emptyDoc();

  // 同じ名前のグループを両方で作っていたら、1つにまとめる
  const renamed = {};
  for (const type of ['gy', 'gt']) {
    const byName = new Map(Object.entries(cloud.items)
      .filter(([k, e]) => k.startsWith(type + ':') && !e.del).map(([k, e]) => [e.v.n, k.slice(3)]));
    for (const id of local.order[type]) {
      const key = `${type}:${id}`, to = byName.get(local.items[key].n);
      if (to && to !== id && (!cloud.items[key] || cloud.items[key].del)) {
        renamed[key] = to;
        delete local.items[key];
      }
    }
    local.order[type] = local.order[type].filter(id => !renamed[`${type}:${id}`]);
  }

  for (const [key, v] of Object.entries(local.items)) {
    const to = v.g && renamed[`${GROUP_OF[key.slice(0, 2)]}:${v.g}`];
    const e  = cloud.items[key];
    doc.items[key] = e && !e.del ? e : { at: Math.max(now, (e?.at ?? 0) + 1), v: to ? { g: to } : v };
  }
  for (const type of Object.keys(TYPES)) {
    if (!cloud.order[type]?.v.length) doc.order[type] = { at: Math.max(now, (cloud.order[type]?.at ?? 0) + 1), v: local.order[type] };
  }
  return doc;
}

// 2つを合わせる。1件ごとに新しいほうを残す（同時刻なら共有側）
export function mergeDocs(local, cloud, now) {
  const items = {}, order = {};
  for (const key of [...new Set([...Object.keys(local.items), ...Object.keys(cloud.items)])].sort()) {
    const a = local.items[key], b = cloud.items[key];
    const e = !b || (a && a.at > b.at) ? a : b;
    if (e.del && now - e.at > DEL_KEEP) continue;
    items[key] = e;
  }
  const alive = (key) => !!items[key] && !items[key].del;
  for (const [key, e] of Object.entries(items)) {
    // 消えたグループに入っていた登録は「未分類」に戻す
    if (e.v?.g && !alive(`${GROUP_OF[key.slice(0, 2)]}:${e.v.g}`)) items[key] = { at: e.at, v: { g: null } };
  }
  for (const type of Object.keys(TYPES)) {
    const a = local.order[type], b = cloud.order[type];
    const o = (!b || (a && a.at > b.at) ? a : b) ?? { at: 0, v: [] };
    const rest = [...(a?.v ?? []), ...(b?.v ?? []), ...Object.keys(items).filter(k => k.startsWith(type + ':')).map(k => k.slice(3))];
    order[type] = { at: o.at, v: [...new Set([...o.v, ...rest])].filter(id => alive(`${type}:${id}`)) };
  }
  return { items, order };
}

// 合わせた結果を端末の登録一覧に戻す。名前や画像は、この端末が持っているものを使う
export function toFavorites(doc, fav) {
  const out = { ...fav };
  for (const [type, { list, id }] of Object.entries(TYPES)) {
    const have = new Map((Array.isArray(fav?.[list]) ? fav[list] : []).map(x => [x?.[id], x]));
    out[list] = doc.order[type].v.map(itemId => {
      const v = doc.items[`${type}:${itemId}`].v;
      if (type === 'gy' || type === 'gt') return { ...have.get(itemId), id: itemId, name: v.n };
      const item = have.get(itemId) ?? { [id]: itemId, thumbnailUrl: null, ...(type === 'tw' ? {} : { name: itemId }) };
      return GROUP_OF[type] ? { ...item, groupId: v.g } : item;
    });
  }
  return out;
}

export const sameFavorites = (a, b) => same(readLocal(a), readLocal(b));

// 再生位置: 動画ごとに、最後に見たほうを残す
export function cleanPositions(raw) {
  const out = {};
  for (const [key, e] of Object.entries(raw ?? {})) {
    if (/^(youtube|twitch):[\w-]{1,40}$/.test(key) && isTime(e?.at) && Number.isFinite(e?.pos) && e.pos > 0) out[key] = { pos: e.pos, at: e.at };
  }
  return out;
}

export function mergePositions(local, cloud, max) {
  const all = { ...cloud };
  for (const [key, e] of Object.entries(local)) if (!all[key] || e.at > all[key].at) all[key] = e;
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at || (a < b ? -1 : 1)).slice(0, max);
  return Object.fromEntries(keys.sort().map(k => [k, all[k]]));
}
