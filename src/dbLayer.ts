// ─────────────────────────────────────────────────────────────────────────────
// DreamsTelecom data-access layer (USER APP) — Firebase scaffolding.
//
// DATA MODEL (identical in the user app and the Dreams Desk app —
// both projects MUST keep this in sync):
//
//   Firestore collections:
//     users/{phone}        doc id = mobile number.
//                          Fields: name, mobile, main, drive.
//                          → Balances live as the `main` / `drive` numeric
//                            FIELDS on the user doc (this is the ONE chosen
//                            balance model — there is no separate balances
//                            collection). Balance adjustments and request
//                            approvals change these fields.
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
// All functions are async so App.tsx can be wired to this layer later without
// signature changes. NOTE: App.tsx is NOT wired to this layer yet — that is a
// deliberate later step, after Rasel provides his Firebase config.
// ─────────────────────────────────────────────────────────────────────────────
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'
import { db, isFirebaseReady } from './firebase'

export type Bal = { main: number; drive: number }
export type ReqStatus = 'Pending' | 'Success' | 'Rejected'
export type Req = { id: number; type: string; userPhone: string; title: string; detail: string; amount: number; kind: 'main' | 'drive'; credit?: boolean; target?: string; operator?: string; method?: string; sender?: string; trxid?: string; account?: string; note?: string; reason?: string; status: ReqStatus; date: string; ts: number }
export type NoticeT = { id: number; title: string; text: string; date: string }
export type UserT = { name: string; mobile: string }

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

/** Mirrors App.tsx registerUser(): adds the user if the mobile is new. */
export async function registerUser(mobile: string, name = 'User'): Promise<void> {
  if (isFirebaseReady && db) {
    // merge:true + only name/mobile → never overwrites existing balances.
    await setDoc(doc(db, 'users', mobile), { name, mobile }, { merge: true })
    return
  }
  const users = load<UserT[]>('dt_users', [])
  if (!users.some(x => x.mobile === mobile)) save('dt_users', [...users, { name, mobile }])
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
