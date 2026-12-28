// PCとスマホの共有（Firebase）。Googleでログインしている間、登録・再生状況・スタンプ辞書を自動で合わせる。
// 共有するのは sync-merge.js と sync-stamps.js が扱う項目だけで、APIキーやTwitchのログイン情報は送らない。
import {
  cleanDoc, stampLocal, stampFirst, mergeDocs, toFavorites, sameFavorites, cleanPositions, mergePositions,
} from './sync-merge.js?v=1';
import {
  cleanChannel, cleanStamps, cleanIndex, mergeChannel, fingerprint, newestIds, toDictionary,
} from './sync-stamps.js?v=1';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';

// 接続先を示すもので、秘密の鍵ではない（公開される前提）。データはFirestoreのルールで守る
const CONFIG = {
  apiKey:            'AIzaSyDI1yrf14fdqdBSHb19hhdvvVuZyyR4Ir8',
  authDomain:        'multistream-sync.firebaseapp.com',
  projectId:         'multistream-sync',
  storageBucket:     'multistream-sync.firebasestorage.app',
  messagingSenderId: '509792915643',
  appId:             '1:509792915643:web:0494b5f962b04839f2999e',
};

const ON_KEY     = 'mss-sync-on';     // ログイン済みの端末だけ、起動時にFirebaseを読み込む
const STATE_KEY  = 'mss-sync-state';  // 前回合わせた内容（この端末で何を変えたか調べるため）
const BACKUP_KEY = 'mss-sync-backup'; // 初めてつなぐ直前の控え
const INTERVAL   = 60 * 1000;
const FORMAT     = 1;

const readJson = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };

function errorText(err) {
  const code = String(err?.code ?? '');
  if (code.includes('permission-denied')) return 'このアカウントでは共有できません（Firestoreのルールに書いたアカウントでログインしてください）';
  if (code.includes('popup-blocked'))     return 'ログイン画面が開けませんでした。ポップアップを許可して、もう一度押してください';
  if (code.includes('popup-closed') || code.includes('cancelled-popup')) return 'ログインを取りやめました';
  if (code.includes('resource-exhausted')) return '無料枠の上限に達しました。明日また自動で共有します';
  if (code.includes('unavailable') || code.includes('network') || err instanceof TypeError || !navigator.onLine) return '接続できません。つながったら自動で共有します';
  return `共有できませんでした（${code || err?.message || err}）`;
}

// favKey / posKey / stampKey: 登録・再生位置・スタンプ辞書の保存先
// onStatus({ user, busy, error, at }): 表示の更新 / onFavorites() / onStamps(): 登録・スタンプ辞書を書き換えたとき
// isEditing(): 入力中なら true（登録の書き換えを後回しにする）
export function createCloudSync({ favKey, posKey, posMax, stampKey, stampMax, onStatus, onFavorites, onStamps, isEditing }) {
  let sdk = null, auth = null, db = null, user = null;
  let running = false, again = false, timer = null, at = null;

  const status = (extra = {}) => onStatus({ user, busy: running, at, error: null, ...extra });

  function load() {
    return sdk ??= (async () => {
      const [app, authLib, store] = await Promise.all(
        ['app', 'auth', 'firestore-lite'].map(name => import(`${SDK}firebase-${name}.js`)));
      const fb = app.initializeApp(CONFIG);
      auth = authLib.initializeAuth(fb, { persistence: [authLib.indexedDBLocalPersistence, authLib.browserLocalPersistence] });
      db   = store.getFirestore(fb);
      authLib.onAuthStateChanged(auth, (u) => {
        user = u;
        if (u) localStorage.setItem(ON_KEY, '1'); else localStorage.removeItem(ON_KEY);
        status();
        if (u) sync();
      });
      return { ...authLib, ...store };
    })().catch(err => { sdk = null; throw err; });
  }

  async function exchange() {
    const { doc, runTransaction } = await load();
    const uid     = user.uid;
    const favRef  = doc(db, 'users', uid, 'sync', 'favorites');
    const posRef  = doc(db, 'users', uid, 'sync', 'positions');
    const rawFav  = localStorage.getItem(favKey);
    const fav     = readJson(favKey);
    const state   = readJson(STATE_KEY);
    // 前回の記録がない、別のアカウント、登録が読めないときは「初めて」として扱い、何も消さない
    const base    = state?.uid === uid && fav ? cleanDoc(state.doc) : null;
    if (!base && !localStorage.getItem(BACKUP_KEY)) {
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ at: Date.now(), favorites: fav, positions: readJson(posKey) }));
    }

    const result = await runTransaction(db, async (tx) => {
      const [f, p] = (await Promise.all([tx.get(favRef), tx.get(posRef)])).map(s => s.data());
      if ((f?.format ?? 0) > FORMAT || (p?.format ?? 0) > FORMAT) throw new Error('ダッシュボードを再読み込みしてください');
      const now      = Date.now();
      const cloud    = cleanDoc(f && JSON.parse(f.json));
      const cloudPos = cleanPositions(p && JSON.parse(p.json));
      const merged   = mergeDocs(base ? stampLocal(fav, base, now) : stampFirst(fav, cloud, now), cloud, now);
      const pos      = mergePositions(cleanPositions(readJson(posKey)), cloudPos, posMax);
      const favJson  = JSON.stringify(merged), posJson = JSON.stringify(pos);
      if (favJson !== f?.json) tx.set(favRef, { format: FORMAT, json: favJson });
      if (posJson !== p?.json) tx.set(posRef, { format: FORMAT, json: posJson });
      return { merged, pos };
    });

    // 通信中に別のアカウントへ変わっていたら、この端末には書かない
    if (user?.uid !== uid) return;

    const localPos = JSON.stringify(mergePositions(cleanPositions(readJson(posKey)), result.pos, posMax));
    if (localPos !== localStorage.getItem(posKey)) localStorage.setItem(posKey, localPos);

    // 通信中に登録が変わった・入力中なら、登録の書き換えは次の回に任せる
    const next = toFavorites(result.merged, fav ?? {});
    const changed = !sameFavorites(next, fav ?? {});
    if (localStorage.getItem(favKey) !== rawFav) { again = true; return; }
    if (changed && isEditing()) return;
    if (changed) localStorage.setItem(favKey, JSON.stringify(next));
    localStorage.setItem(STATE_KEY, JSON.stringify({ uid, doc: result.merged }));
    if (changed) onFavorites();
  }

  // スタンプ辞書。目次（stamps）を毎回読み、違いのあるチャンネル（stamps-チャンネルID）だけをやり取りする
  async function exchangeStamps() {
    if (!user) return;
    const { doc, runTransaction } = await load();
    const uid   = user.uid;
    const ref   = (name) => doc(db, 'users', uid, 'sync', name);
    const local = cleanStamps(readJson(stampKey));

    const merged = await runTransaction(db, async (tx) => {
      const saved = (await tx.get(ref('stamps'))).data();
      if ((saved?.format ?? 0) > FORMAT) throw new Error('ダッシュボードを再読み込みしてください');
      const cloud  = cleanIndex(saved && JSON.parse(saved.json));
      const ids    = newestIds(local, cloud, stampMax);
      const theirs = Object.fromEntries(await Promise.all(ids
        .filter(id => cloud[id] && cloud[id].h !== fingerprint(local[id]))
        .map(async id => {
          const data = (await tx.get(ref(`stamps-${id}`))).data();
          return [id, data ? cleanChannel(JSON.parse(data.json)) : null];
        })));

      const out = {}, index = {};
      for (const id of ids) {
        const channel = mergeChannel(local[id], theirs[id]);
        if (!channel) continue;
        out[id]   = channel;
        index[id] = { at: channel.at, h: fingerprint(channel) };
        if (index[id].h !== cloud[id]?.h) tx.set(ref(`stamps-${id}`), { format: FORMAT, json: JSON.stringify(channel) });
      }
      for (const id of Object.keys(cloud)) if (!index[id]) tx.delete(ref(`stamps-${id}`));
      const json = JSON.stringify(index);
      if (json !== (saved?.json ?? '{}')) tx.set(ref('stamps'), { format: FORMAT, json });
      return out;
    });

    if (user?.uid !== uid) return;
    const raw  = readJson(stampKey) ?? {};
    const next = JSON.stringify(toDictionary(raw, merged, stampMax));
    if (next === JSON.stringify(raw)) return;
    localStorage.setItem(stampKey, next);
    onStamps();
  }

  async function sync() {
    clearTimeout(timer); timer = null;
    if (!user) return;
    if (running) { again = true; return; }
    running = true; again = false;
    status();
    let error = null;
    try {
      // ダッシュボードを2つのタブで開いていても、同時には動かさない
      const run = async () => { await exchange(); await exchangeStamps(); };
      if (navigator.locks) await navigator.locks.request('mss-sync', run); else await run();
      at = Date.now();
    } catch (err) {
      console.warn('[sync]', err);
      error = errorText(err);
    }
    running = false;
    status({ error });
    if (again && !error) schedule(1000);
  }

  // 登録を変えたあと、少し待ってまとめて送る
  function schedule(delay = 2000) {
    if (!user) return;
    clearTimeout(timer);
    timer = setTimeout(sync, delay);
  }

  setInterval(() => { if (user && navigator.onLine) sync(); }, INTERVAL);
  document.addEventListener('visibilitychange', () => { if (user) sync(); });
  window.addEventListener('online', () => schedule());

  if (localStorage.getItem(ON_KEY)) load().catch(err => status({ error: errorText(err) }));

  return {
    schedule,
    sync,
    // ログイン画面がポップアップとして止められないよう、押される前に読み込んでおく
    prepare: () => load().then(() => status(), err => status({ error: errorText(err) })),
    async login() {
      try {
        const { signInWithPopup, GoogleAuthProvider, browserPopupRedirectResolver } = await load();
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      } catch (err) {
        console.warn('[sync]', err);
        status({ error: errorText(err) });
      }
    },
    async logout() {
      const { signOut } = await load();
      await signOut(auth);
    },
  };
}
