/**
 * チャットファイル（.live_chat.json）を置いているフォルダを覚え、動画IDからファイルを探す。
 *
 * Chrome系: フォルダへの参照をIndexedDBに保存するので、次回以降も選び直さずに使える。
 *           後から追加されたファイルもそのつど見つかる。
 * Firefox:  参照を保存する機能がないため、ページを開いている間だけ有効。
 *           選んだ時点のファイル一覧しか分からないので、追加した後は選び直しが必要。
 */

export const canRememberChatFolder = 'showDirectoryPicker' in window;

let handle = null; // Chrome系: FileSystemDirectoryHandle
let files  = null; // Firefox: 選んだ時点のFileの配列

// ===== フォルダの参照の保存 =====

function withStore(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('mss-chat-folder', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('handles');
    open.onerror   = () => reject(open.error);
    open.onsuccess = () => {
      const tx  = open.result.transaction('handles', mode);
      const req = run(tx.objectStore('handles'));
      tx.oncomplete = () => { open.result.close(); resolve(req.result); };
      tx.onerror    = () => { open.result.close(); reject(tx.error); };
    };
  });
}

// ===== フォルダの指定 =====

export async function restoreChatFolder() {
  if (!canRememberChatFolder) return;
  try { handle = await withStore('readonly', s => s.get('folder')) ?? null; } catch {}
}

export async function pickChatFolder() {
  handle = await window.showDirectoryPicker({ id: 'mss-chat', mode: 'read' });
  try { await withStore('readwrite', s => s.put(handle, 'folder')); } catch {}
}

export function setChatFolderFiles(fileList) {
  files = [...fileList];
}

export function chatFolderName() {
  if (handle) return handle.name;
  return files?.[0]?.webkitRelativePath.split('/')[0] ?? null;
}

// ===== ファイルを探す =====

const isChatFileOf = (name, videoId) => name.includes(`[${videoId}]`) && /\.json$/i.test(name);

// 見つからない・使用が許可されていない場合は null。
// askがtrueのときだけ、必要なら許可を求める（ボタンを押した直後でないと求められないため）
export async function findChatFile(videoId, { ask = false } = {}) {
  let found = [];
  if (handle) {
    let state = await handle.queryPermission({ mode: 'read' });
    if (state === 'prompt' && ask) state = await handle.requestPermission({ mode: 'read' });
    if (state !== 'granted') return null;
    for await (const entry of handle.values()) {
      if (entry.kind === 'file' && isChatFileOf(entry.name, videoId)) found.push(await entry.getFile());
    }
  } else if (files) {
    found = files.filter(f => isChatFileOf(f.name, videoId));
  }
  return found.sort((a, b) => b.lastModified - a.lastModified)[0] ?? null;
}
