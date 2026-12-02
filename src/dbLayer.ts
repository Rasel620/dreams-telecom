// ─────────────────────────────────────────────────────────────────────────────
// DreamsTelecom data-access layer (USER APP) — Firebase scaffolding.
//
// DATA MODEL (identical in the user app and the Dreams Desk app —
// both projects MUST keep this in sync):
//
//   Firestore collections:
//     users/{phone}        doc id = mobile number.
//                          Fields: name, mobile, main, drive, passwordHash.
//                          → Balances live as the `main` / `drive` numeric
//                            FIELDS on the user doc (this is the ONE chosen
//                            balance model — there is no separate balances
//                            collection). Balance adjustments and request
//                            approvals change these fields.
//                          → `passwordHash` (optional) is the SHA-256 hex
//                            digest of the user's password (see sha256()
//                            below). The PLAIN password is never stored
//                            anywhere. Legacy/demo docs may have no
//                            passwordHash; login then accepts any password
//                            and (re)registers the hash of the entered one.
//     requests/{id}        doc id = String(req.id) (the Date.now() number the
//                          app already generates). All Req fields stored as-is.
//     notices/{id}         doc id = String(notice.id). Fields: title, text, date.
//     adjustments/{id}     doc id = String(adj.id). Written by the Dreams Desk
//                          app only; the user app never touches this collection.
//
//   localStorage fallback keys (unchanged from the current app):
//     dt_users, dt_balances (Record<phone,{main,drive}>), dt_balance (legacy),
//     dt_requests, dt_notices.
//
// BEHAVIOUR: while `isFirebaseReady` is false (empty firebaseConfig.ts), every
// function delegates to the exact localStorage behaviour the app uses today.
// When the config is pasted in, the same functions transparently use Firestore.
// All functions are async so App.tsx can be wired to this layer without
// signature changes. NOTE: App.tsx IS now wired to this layer — it subscribes
// via the subscribe* helpers below (requests, notices, users, own user doc)
// and writes via createRequest / setBalance / registerUser. In fallback mode
// registerUser stores password hashes in the localStorage map `dt_pw`
// (Record<phone,string>) so behaviour mirrors Firestore.
// ─────────────────────────────────────────────────────────────────────────────
import { collection, doc, getDoc, getDocs, onSnapshot, setDoc } from 'firebase/firestore'
import { db, isFirebaseReady } from './firebase'

export type Bal = { main: number; drive: number }
export type ReqStatus = 'Pending' | 'Success' | 'Rejected'
export type Req = { id: number; type: string; userPhone: string; title: string; detail: string; amount: number; kind: 'main' | 'drive'; credit?: boolean; target?: string; operator?: string; method?: string; sender?: string; trxid?: string; account?: string; note?: string; reason?: string; status: ReqStatus; date: string; ts: number }
export type NoticeT = { id: number; title: string; text: string; date: string }
export type UserT = { name: string; mobile: string }
export type UserDoc = { name: string; main: number; drive: number; passwordHash?: string }

const DEMO_PHONE = '01646464646'
export const DEFAULT_NOTICE: NoticeT = { id: 1, title: 'আলহামদুলিল্লাহ ড্রাইভ চালু', text: 'নতুনরা ভিডিও দেখুন- https://youtu.be/GPxJsqtjtAw', date: '02-12-2026 10:03 AM' }

// ── localStorage helpers (same load/save the app has always used) ────────────
function load<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch { return d } }
function save(k: string, v: unknown) { localStorage.setItem(k, JSON.stringify(v)) }

function lsBalances(): Record<string, Bal> {
  const m = load<Record<string, Bal> | null>('dt_balances', null)
  if (m) return m
  return { [DEMO_PHONE]: load('dt_balance', { main: 1250, drive: 350 }) }
}

// ── Users ────────────────────────────────────────────────────────────────────
export async function getUsers(): Promise<UserT[]> {
  if (isFirebaseReady && db) {
    const snap = await getDocs(collection(db, 'users'))
    return snap.docs.map(d => { const u = d.data() as UserT & Bal; return { name: u.name ?? 'User', mobile: u.mobile ?? d.id } })
  }
  return load<UserT[]>('dt_users', [{ name: 'Demo User', mobile: '01700000000' }])
}

/** SHA-256 hex digest of a text (e.g. a password). Never store the plain text. */
export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Mirrors App.tsx registerUser(): adds the user if the mobile is new.
 *  When passwordHash is provided it is stored on the user doc (Firestore) or
 *  in the localStorage `dt_pw` map (fallback) — never the plain password. */
export async function registerUser(mobile: string, name = 'User', passwordHash?: string): Promise<void> {
  if (isFirebaseReady && db) {
    // merge:true → never overwrites existing balances.
    const fields: Record<string, unknown> = { name, mobile }
    if (passwordHash) fields.passwordHash = passwordHash
    await setDoc(doc(db, 'users', mobile), fields, { merge: true })
    return
  }
  const users = load<UserT[]>('dt_users', [])
  if (!users.some(x => x.mobile === mobile)) save('dt_users', [...users, { name, mobile }])
  if (passwordHash) {
    const pw = load<Record<string, string>>('dt_pw', {})
    pw[mobile] = passwordHash
    save('dt_pw', pw)
  }
}

function toUserDoc(data: Record<string, unknown> | undefined): UserDoc | null {
  if (!data) return null
  return {
    name: (data.name as string) ?? 'User',
    main: (data.main as number) ?? 0,
    drive: (data.drive as number) ?? 0,
    passwordHash: data.passwordHash as string | undefined,
  }
}

function lsUserDoc(phone: string): UserDoc | null {
  const u = load<UserT[]>('dt_users', []).find(x => x.mobile === phone)
  const balances = load<Record<string, Bal> | null>('dt_balances', null)
  const bal = balances?.[phone] ?? (phone === DEMO_PHONE ? lsBalances()[phone] : undefined)
  if (!u && !bal) return null
  const pw = load<Record<string, string>>('dt_pw', {})
  return { name: u?.name ?? 'User', main: bal?.main ?? 0, drive: bal?.drive ?? 0, passwordHash: pw[phone] }
}

/** One-off read of a single user doc (same shape subscribeUserDoc delivers). */
export async function getUserDoc(phone: string): Promise<UserDoc | null> {
  if (isFirebaseReady && db) {
    const snap = await getDoc(doc(db, 'users', phone))
    if (!snap.exists()) return null
    return toUserDoc(snap.data() as Record<string, unknown>)
  }
  return lsUserDoc(phone)
}

// ── Balances (fields on users/{phone} in Firestore) ─────────────────────────
export async function getBalances(): Promise<Record<string, Bal>> {
  if (isFirebaseReady && db) {
    const snap = await getDocs(collection(db, 'users'))
    const out: Record<string, Bal> = {}
    snap.docs.forEach(d => { const u = d.data() as Partial<Bal>; out[d.id] = { main: u.main ?? 0, drive: u.drive ?? 0 } })
    return out
  }
  return lsBalances()
}

export async function getBalance(phone: string): Promise<Bal> {
  if (isFirebaseReady && db) {
    const snap = await getDoc(doc(db, 'users', phone))
    if (!snap.exists()) return { main: 0, drive: 0 }
    const u = snap.data() as Partial<Bal>
    return { main: u.main ?? 0, drive: u.drive ?? 0 }
  }
  return lsBalances()[phone] ?? { main: 0, drive: 0 }
}

/** Mirrors App.tsx setBal() (used by the Transfer flow): writes both fields. */
export async function setBalance(phone: string, bal: Bal): Promise<void> {
  if (isFirebaseReady && db) {
    await setDoc(doc(db, 'users', phone), { main: bal.main, drive: bal.drive }, { merge: true })
    return
  }
  const all = lsBalances()
  all[phone] = bal
  save('dt_balances', all)
  if (phone === DEMO_PHONE) save('dt_balance', bal) // legacy key, as App.tsx does
}

// ── Requests ─────────────────────────────────────────────────────────────────
export async function getRequests(): Promise<Req[]> {
  if (isFirebaseReady && db) {
    const snap = await getDocs(collection(db, 'requests'))
    return snap.docs.map(d => d.data() as Req).sort((a, b) => b.ts - a.ts || b.id - a.id)
  }
  return load<Req[]>('dt_requests', [])
}

export async function getRequestsFor(phone: string): Promise<Req[]> {
  return (await getRequests()).filter(r => r.userPhone === phone)
}

/** Mirrors App.tsx submitRequest(): the request is stored with status Pending. */
export async function createRequest(req: Req): Promise<void> {
  if (isFirebaseReady && db) {
    await setDoc(doc(db, 'requests', String(req.id)), req)
    return
  }
  save('dt_requests', [req, ...load<Req[]>('dt_requests', [])])
}

// ── Notices ──────────────────────────────────────────────────────────────────
export async function getNotices(): Promise<NoticeT[]> {
  if (isFirebaseReady && db) {
    const snap = await getDocs(collection(db, 'notices'))
    const list = snap.docs.map(d => d.data() as NoticeT).sort((a, b) => b.id - a.id)
    return list.length ? list : [DEFAULT_NOTICE]
  }
  return load<NoticeT[]>('dt_notices', [DEFAULT_NOTICE])
}

// ── Realtime subscriptions ───────────────────────────────────────────────────
// Each returns the unsubscribe function. When Firebase is not ready, each
// falls back to a single localStorage load and a no-op unsubscribe.

export function subscribeRequests(cb: (reqs: Req[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, 'requests'),
      snap => cb(snap.docs.map(d => d.data() as Req).sort((a, b) => b.ts - a.ts || b.id - a.id)),
      err => onErr(err))
  }
  cb(load<Req[]>('dt_requests', []))
  return () => {}
}

export function subscribeNotices(cb: (notices: NoticeT[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, 'notices'),
      snap => {
        const list = snap.docs.map(d => d.data() as NoticeT).sort((a, b) => b.id - a.id)
        cb(list.length ? list : [DEFAULT_NOTICE])
      },
      err => onErr(err))
  }
  const list = load<NoticeT[]>('dt_notices', [DEFAULT_NOTICE])
  cb(list.length ? list : [DEFAULT_NOTICE])
  return () => {}
}

export function subscribeUserDoc(phone: string, cb: (u: UserDoc | null) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(doc(db, 'users', phone),
      snap => cb(snap.exists() ? toUserDoc(snap.data() as Record<string, unknown>) : null),
      err => onErr(err))
  }
  cb(lsUserDoc(phone))
  return () => {}
}

export function subscribeUsers(cb: (users: UserT[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, 'users'),
      snap => cb(snap.docs.map(d => { const u = d.data() as UserT & Bal; return { name: u.name ?? 'User', mobile: u.mobile ?? d.id } })),
      err => onErr(err))
  }
  cb(load<UserT[]>('dt_users', [{ name: 'Demo User', mobile: '01700000000' }]))
  return () => {}
}
