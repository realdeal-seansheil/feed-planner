// Firebase backend: Google (or email) sign-in and a Firestore log that syncs live between phones.
// Firestore keeps an offline copy and queues writes made without a connection.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, setDoc, deleteDoc, writeBatch } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { FIREBASE } from './config.js';

export const configured = !!(FIREBASE && FIREBASE.apiKey && !FIREBASE.apiKey.startsWith('PASTE'));
let app, auth, db;
if (configured) {
  app = initializeApp(FIREBASE);
  auth = getAuth(app);
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  getRedirectResult(auth).catch(() => {});
}

export const onUser = cb => configured ? onAuthStateChanged(auth, cb) : cb(null);
export async function google() {
  const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  try { return await signInWithPopup(auth, p); }
  catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) return signInWithRedirect(auth, p);
    throw e;
  }
}
export const emailIn = (email, pw) => signInWithEmailAndPassword(auth, email, pw);
export async function emailUp(email, pw) { const c = await createUserWithEmailAndPassword(auth, email, pw); await sendEmailVerification(c.user); return c; }
export const resendVerify = () => auth.currentUser && sendEmailVerification(auth.currentUser);
export const out = () => signOut(auth);

const clean = o => { const r = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined && k !== 't' && k !== 't1') r[k] = v; return r; };

export class Sync {
  constructor({ onChange, onStatus }) {
    this.onChange = onChange; this.onStatus = onStatus;
    this.map = new Map(); this.settings = {}; this.pending = 0; this.state = 'syncing'; this.loaded = false;
    this.unsub = [
      onSnapshot(collection(db, 'events'), { includeMetadataChanges: true }, snap => {
        this.map = new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }]));
        this.pending = snap.docs.filter(d => d.metadata.hasPendingWrites).length;
        this.loaded = this.loaded || !snap.metadata.fromCache;
        this.status(snap.metadata.fromCache ? (navigator.onLine ? 'syncing' : 'offline') : this.pending ? 'pending' : 'ok');
        this.onChange?.();
      }, e => this.status('error', e)),
      onSnapshot(doc(db, 'settings', 'main'), s => { this.settings = s.data() || {}; this.onChange?.(); }, () => {}),
      onSnapshot(doc(db, 'config', 'members'), s => { this.members = s.data() || null; this.onChange?.(); }, () => {})
    ];
  }
  status(state, error = null) { this.state = state; this.error = error; this.onStatus?.(state, error); }
  events() { return [...this.map.values()].filter(e => !e.deleted); }
  settingsData() { return this.settings; }
  pendingCount() { return this.pending; }
  put(ev) { ev.updated = Date.now(); setDoc(doc(db, 'events', ev.id), clean({ ...ev, deleted: false })).catch(e => this.status('error', e)); }
  remove(ev) { deleteDoc(doc(db, 'events', ev.id)).catch(e => this.status('error', e)); }
  setSettings(patch) { setDoc(doc(db, 'settings', 'main'), patch, { merge: true }).catch(e => this.status('error', e)); }
  async importEvents(list) {
    let n = 0;
    for (let i = 0; i < list.length; i += 400) {
      const b = writeBatch(db);
      for (const e of list.slice(i, i + 400)) { if (!e.id || !e.at || e.deleted) continue; b.set(doc(db, 'events', String(e.id)), clean(e)); n++; }
      await b.commit();
    }
    return n;
  }
  setMembers(emails) { return setDoc(doc(db, 'config', 'members'), { emails }, { merge: true }); }
  importSettings(s) { return setDoc(doc(db, 'settings', 'main'), s, { merge: true }); }
  stop() { this.unsub.forEach(u => u()); }
}
