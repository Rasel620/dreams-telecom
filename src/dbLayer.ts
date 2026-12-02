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
import { collection, doc, getDoc, getDocs, onSnapshot, setDoc, writeBatch } from 'firebase/firestore'
import { db, isFirebaseReady } from './firebase'
import { OPERATOR_LOGOS } from './operatorLogos'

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

// ── Managed catalogue ────────────────────────────────────────────────────────
// Collections (Dreams Desk app mirrors these EXACT field names):
//   operators/{slug}   { name, logoKey, active, order }
//   offers/{id}        { op, title, price, validity, active, order }  (Regular)
//   drivePacks/{id}    { op, title, price, validity, active, order }  (Drive)
//   billers/{id}       { op, title, active, order }
//   payMethods/{slug}  { name, active, order }
//   banners/{id}       { text, bg, active, order }

export type OperatorItem = { slug: string; name: string; logoKey: string; active: boolean; order: number }
export type OfferItem = { id: number; op: string; title: string; price: number; validity: string; active: boolean; order: number }
export type BillerItem = { id: number; op: string; title: string; active: boolean; order: number }
export type PayMethodItem = { slug: string; name: string; active: boolean; order: number }
export type BannerItem = { id: number; text: string; bg: string; active: boolean; order: number }

const slugify = (s: string) => s.toLowerCase().replace(/\+/g, '-').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

const OPERATOR_NAMES = ['GP', 'Robi', 'Airtel', 'Banglalink', 'Brilliant', 'Teletalk', 'Skitto', 'Robi+Airtel Family', 'RYZE']
export const BUILTIN_OPERATORS: OperatorItem[] = OPERATOR_NAMES.map((name, i) => ({
  slug: name === 'Robi+Airtel Family' ? 'robi-airtel-family' : slugify(name),
  name,
  logoKey: OPERATOR_LOGOS[name] ? name : '',
  active: true,
  order: i,
}))
export const BUILTIN_OFFERS: OfferItem[] = [
  { id: 1, op: 'GP', title: '30GB + 500 min Combo', price: 498, validity: '30 days', active: true, order: 0 },
  { id: 2, op: 'Robi', title: '20GB Internet Pack', price: 299, validity: '28 days', active: true, order: 1 },
  { id: 3, op: 'Airtel', title: '15GB + 300 min', price: 348, validity: '30 days', active: true, order: 2 },
  { id: 4, op: 'Banglalink', title: '40GB Mega Pack', price: 599, validity: '30 days', active: true, order: 3 },
]
export const BUILTIN_DRIVE: OfferItem[] = [
  { id: 5, op: 'GP', title: 'Drive: 50GB Special', price: 648, validity: '30 days', active: true, order: 0 },
  { id: 6, op: 'Robi', title: 'Drive: 25GB + 600 min', price: 448, validity: '30 days', active: true, order: 1 },
  { id: 7, op: 'Teletalk', title: '10GB Student Pack', price: 149, validity: '15 days', active: true, order: 2 },
  { id: 8, op: 'Skitto', title: 'Drive: 12GB Social', price: 199, validity: '30 days', active: true, order: 3 },
]
export const BUILTIN_BILLERS: BillerItem[] = [
  { id: 1, op: 'Electricity', title: 'Palli Bidyut Bill Pay', active: true, order: 0 },
  { id: 2, op: 'Gas', title: 'Titas Gas Bill Pay', active: true, order: 1 },
  { id: 3, op: 'Water', title: 'WASA Bill Pay', active: true, order: 2 },
  { id: 4, op: 'Internet', title: 'Broadband Bill Pay', active: true, order: 3 },
]
const PAYMETHOD_NAMES = ['Rocket Personal', 'Nagad Personal', 'Upay Personal', 'bKash Personal', 'bKash Agent', 'Nagad Agent', 'Rocket Agent', 'Bangla QR', 'Cellfin', 'bKash Manual', 'Islami Bank', 'DBBL']
export const BUILTIN_PAYMETHODS: PayMethodItem[] = PAYMETHOD_NAMES.map((name, i) => ({ slug: slugify(name), name, active: true, order: i }))
export const BUILTIN_BANNERS: BannerItem[] = [
  { id: 1, text: 'LOADING...', bg: '#0a1f0a', active: true, order: 0 },
  { id: 2, text: 'ড্রাইভ অফার চালু হয়েছে!', bg: '#14532d', active: true, order: 1 },
  { id: 3, text: 'Recharge 24/7 — Fast & Safe', bg: '#1e3a5f', active: true, order: 2 },
]

const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0)

function subscribeCatalog<T extends { order?: number }>(colName: string, fallback: T[], mapDoc: (id: string, data: Record<string, unknown>) => T, cb: (items: T[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, colName),
      snap => cb(snap.docs.map(d => mapDoc(d.id, d.data() as Record<string, unknown>)).sort(byOrder)),
      err => onErr(err))
  }
  cb([...fallback].sort(byOrder))
  return () => {}
}

export function subscribeOperators(cb: (items: OperatorItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<OperatorItem>('operators', BUILTIN_OPERATORS,
    (id, d) => ({ slug: id, name: (d.name as string) ?? id, logoKey: (d.logoKey as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeOffers(cb: (items: OfferItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<OfferItem>('offers', BUILTIN_OFFERS,
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', price: (d.price as number) ?? 0, validity: (d.validity as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeDrivePacks(cb: (items: OfferItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<OfferItem>('drivePacks', BUILTIN_DRIVE,
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', price: (d.price as number) ?? 0, validity: (d.validity as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeBillers(cb: (items: BillerItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<BillerItem>('billers', BUILTIN_BILLERS,
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribePayMethods(cb: (items: PayMethodItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<PayMethodItem>('payMethods', BUILTIN_PAYMETHODS,
    (id, d) => ({ slug: id, name: (d.name as string) ?? id, active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeBanners(cb: (items: BannerItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<BannerItem>('banners', BUILTIN_BANNERS,
    (id, d) => ({ id: Number(id), text: (d.text as string) ?? '', bg: (d.bg as string) ?? '#14532d', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}

/** Firestore mode only: seed each catalogue collection with the built-ins if
 *  (and only if) it is completely empty. Safe to call repeatedly. */
export async function ensureCatalogSeed(): Promise<void> {
  if (!isFirebaseReady || !db) return
  const jobs: { col: string; docs: { id: string; data: Record<string, unknown> }[] }[] = [
    { col: 'operators', docs: BUILTIN_OPERATORS.map(o => ({ id: o.slug, data: { name: o.name, logoKey: o.logoKey, active: o.active, order: o.order } })) },
    { col: 'offers', docs: BUILTIN_OFFERS.map(o => ({ id: String(o.id), data: { op: o.op, title: o.title, price: o.price, validity: o.validity, active: o.active, order: o.order } })) },
    { col: 'drivePacks', docs: BUILTIN_DRIVE.map(o => ({ id: String(o.id), data: { op: o.op, title: o.title, price: o.price, validity: o.validity, active: o.active, order: o.order } })) },
    { col: 'billers', docs: BUILTIN_BILLERS.map(b => ({ id: String(b.id), data: { op: b.op, title: b.title, active: b.active, order: b.order } })) },
    { col: 'payMethods', docs: BUILTIN_PAYMETHODS.map(p => ({ id: p.slug, data: { name: p.name, active: p.active, order: p.order } })) },
    { col: 'banners', docs: BUILTIN_BANNERS.map(b => ({ id: String(b.id), data: { text: b.text, bg: b.bg, active: b.active, order: b.order } })) },
  ]
  for (const job of jobs) {
    const snap = await getDocs(collection(db, job.col))
    if (!snap.empty) continue
    const batch = writeBatch(db)
    job.docs.forEach(d => batch.set(doc(db!, job.col, d.id), d.data))
    await batch.commit()
  }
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
