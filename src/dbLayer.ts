// ─────────────────────────────────────────────────────────────────────────────
// DreamsTelecom data-access layer (USER APP) — Firebase scaffolding.
//
// DATA MODEL (identical in the user app and the staff app —
// both projects MUST keep this in sync):
//
//   Firestore collections:
//     users/{phone}        doc id = mobile number.
//                          Fields: name, mobile, main, drive, holdMain, holdDrive, uid, pinHash, disabled, mustChangePin, shopName, referredBy (optional referral code given at sign-up; written only at create — the rules' self-update whitelist does not include it).
//     users/{phone}/tally/{id}
//                          The user's own shop tally / khata entries:
//                          { customerId?, name, phone?, amount,
//                            kind: 'Due'|'Payment', type: 'dilam'|'pelam',
//                            note?, date, at }. Owner-only CRUD.
//     users/{phone}/customers/{id}
//                          The khata's customer list: { name, phone?,
//                            address?, createdAt, updatedAt }. Entries
//                            link to a customer via their customerId;
//                            balances are computed from the entries,
//                            never stored. Owner-only CRUD.
//                          holdMain / holdDrive = amounts held by Pending
//                          spending requests; spendable = main − holdMain
//                          (resp. drive − holdDrive). Missing hold = 0.
//                          → Balances live as the `main` / `drive` numeric
//                            FIELDS on the user doc (this is the ONE chosen
//                            balance model — there is no separate balances
//                            collection). Balance adjustments and request
//                            approvals change these fields.
//                          Balances and profile fields live on this doc.
//     requests/{id}        doc id = String(req.id) (the Date.now() number the
//                          app already generates). All Req fields stored as-is.
//     notices/{id}         doc id = String(notice.id). Fields: title, text, date.
//     adjustments/{id}     doc id = String(adj.id). Written by the staff app
//                          only (manual balance adjustments, incl. Quick
//                          Add). The user app READS its own entries (rules:
//                          userPhone == own phone) so an admin balance
//                          change shows in the user's History + feed.
//     config/support       Helpline contacts { call, whatsapp, telegram,
//                          facebook, youtube } — written by staff
//                          (Settings tab), read by the Helpline page.
//     complaints/{id}      User complaints from the drawer Complain page:
//                          { userPhone, name, text, at, status }. Users
//                          create only their own; staff read/resolve them.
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
// Local fallback mirrors Firestore behaviour using localStorage.
// ─────────────────────────────────────────────────────────────────────────────
import { collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore'
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged, type User } from 'firebase/auth'
import { auth, db, isFirebaseReady } from './firebase'
import { OPERATOR_LOGOS } from './operatorLogos'
export { onAuthStateChanged, signOut }
export type { User }

export type Bal = { main: number; drive: number }
export type ReqStatus = 'Pending' | 'Success' | 'Rejected'
export type Req = { id: number; type: string; userPhone: string; title: string; detail: string; amount: number; kind: 'main' | 'drive'; credit?: boolean; held?: boolean; holdSource?: 'main' | 'drive'; target?: string; operator?: string; method?: string; sender?: string; trxid?: string; trxId?: string; senderNumber?: string; methodName?: string; account?: string; billMonth?: string; meterType?: string; smsNumber?: string; note?: string; reason?: string; status: ReqStatus; date: string; ts: number; level?: number }
export type NoticeT = { id: number; title: string; text: string; date: string }
export type UserT = { name: string; mobile: string; referredBy?: string }
export type UserDoc = { name: string; mobile?: string; main: number; drive: number; holdMain: number; holdDrive: number; uid?: string; pinHash?: string; disabled?: boolean; mustChangePin?: boolean; shopName?: string; referredBy?: string; lastLogin?: { at: string; deviceId: string }; level: number }

/** Commission level on the user doc (1 Normal · 2 Silver · 3 Gold ·
 *  4 Diamond), assigned by the admin only — the rules' self-update
 *  whitelist excludes it. Absent / out-of-range reads as 1 (Normal). */
function toLevelNum(v: unknown): number {
  return v === 2 || v === 3 || v === 4 ? v : 1
}

/** Bangla message shown when a spending request exceeds the available
 *  (un-held) balance. The transaction aborts with this exact message. */
export const INSUFFICIENT_BALANCE_MSG = 'আপনার ব্যালেন্সে পর্যাপ্ত টাকা নেই — available balance কম আছে।'

export function syntheticEmail(phone: string): string { return phone + '@users.dreamstelecom.app' }

const DEMO_PHONE = '01646464646'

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

/** SHA-256 hex digest of a text (e.g. a PIN). Never store the plain text. */
export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function registerUser(mobile: string, name = 'User', referredBy?: string): Promise<void> {
  if (isFirebaseReady && db) {
    await setDoc(doc(db, 'users', mobile), { name, mobile }, { merge: true })
    return
  }
  const users = load<UserT[]>('dt_users', [])
  if (!users.some(x => x.mobile === mobile)) save('dt_users', [...users, { name, mobile, ...(referredBy ? { referredBy } : {}) }])
}

export function friendlyAuthError(e: unknown): string {
  const code = (e as { code?: string })?.code ?? ''
  const msg = (e as { message?: string })?.message ?? ''
  if (code.includes('email-already-in-use') || msg.includes('email-already-in-use')) return 'এই নম্বর দিয়ে আগেই একটি account খোলা হয়েছে — Login করুন।'
  if (code.includes('weak-password')) return 'পাসওয়ার্ডটি দুর্বল — কমপক্ষে 6 অক্ষরের পাসওয়ার্ড দিন।'
  if (code.includes('invalid-email')) return 'মোবাইল নম্বরটি সঠিক নয়।'
  if (code.includes('network-request-failed')) return 'নেটওয়ার্কে সমস্যা — connection যাচাই করে আবার চেষ্টা করুন।'
  return 'কিছু একটা সমস্যা হয়েছে — আবার চেষ্টা করুন।'
}

export async function signUpUser(phone: string, name: string, password: string, pin: string, referredBy?: string): Promise<User> {
  if (!isFirebaseReady || !auth || !db) throw new Error('নিরাপদ sign-in এখন চালু নেই।')
  let cred
  try {
    cred = await createUserWithEmailAndPassword(auth, syntheticEmail(phone), password)
  } catch (e) { throw new Error(friendlyAuthError(e)) }
  const pinHash = await sha256(pin)
  const ref = doc(db, 'users', phone)
  // The production rules deny reading a profile doc that does not exist yet
  // (every read branch needs resource.data), so for a brand-new account this
  // getDoc fails with permission-denied — that means "no doc yet", NOT a
  // database outage: treat it as missing and fall through to the create.
  // A legacy doc (no uid yet) IS readable by its owner, so the merge path
  // below still finds it.
  let existing: Awaited<ReturnType<typeof getDoc>> | null = null
  try { existing = await getDoc(ref) } catch { existing = null }
  if (existing?.exists()) {
    // Merge into the existing (legacy) doc: attach identity + PIN only.
    // Balances are preserved untouched, and `disabled` is deliberately NOT
    // written here — the security rules reserve that field to the
    // back-office side, and a self-update touching it would be denied.
    // `referredBy` is likewise NOT written on this path: the rules'
    // self-update whitelist (name / shopName / pinHash / mustChangePin /
    // lastLogin / uid / holds) does not include it, so adding it here
    // would make the whole merge write be denied. Referral codes are
    // therefore recorded on brand-new registrations (the create below),
    // whose create clause has no field whitelist.
    await setDoc(ref, { name, uid: cred.user.uid, pinHash, mustChangePin: false }, { merge: true })
  } else {
    await setDoc(ref, { name, mobile: phone, uid: cred.user.uid, pinHash, main: 0, drive: 0, holdMain: 0, holdDrive: 0, disabled: false, mustChangePin: false, ...(referredBy ? { referredBy } : {}) })
  }
  return cred.user
}

const LEGACY_ACCOUNT_MSG = 'এই account টি নতুন নিরাপদ login চালু হওয়ার আগে তৈরি হয়েছিল। একই নম্বর দিয়ে আবার Sign Up করলেই account টি সুরক্ষিত হয়ে যাবে।'
export async function signInUser(phone: string, password: string): Promise<User> {
  if (!isFirebaseReady || !auth) throw new Error('নিরাপদ sign-in এখন চালু নেই।')
  try {
    const cred = await signInWithEmailAndPassword(auth, syntheticEmail(phone), password)
    return cred.user
  } catch (e) {
    try {
      const docSnap = await getUserDoc(phone)
      if (docSnap && !docSnap.uid) {
        throw new Error(LEGACY_ACCOUNT_MSG)
      }
    } catch (inner) {
      if (inner instanceof Error && inner.message === LEGACY_ACCOUNT_MSG) throw inner
    }
    throw new Error('মোবাইল নম্বর বা পাসওয়ার্ড ভুল হয়েছে।')
  }
}

export function getDeviceId(): string {
  let id = localStorage.getItem('dt_device_id')
  if (!id) { id = crypto.randomUUID(); localStorage.setItem('dt_device_id', id) }
  return id
}

export async function isDeviceTrusted(phone: string, deviceId: string): Promise<boolean> {
  if (isFirebaseReady && db) {
    try { const snap = await getDoc(doc(db, 'users', phone, 'devices', deviceId)); return snap.exists() } catch { return false }
  }
  const trusted = load<Record<string, string[]>>('dt_trusted_devices', {})
  return (trusted[phone] ?? []).includes(deviceId)
}

export async function trustDevice(phone: string, deviceId: string): Promise<void> {
  const at = new Date().toLocaleString('en-GB')
  if (isFirebaseReady && db) {
    await setDoc(doc(db, 'users', phone, 'devices', deviceId), { createdAt: Date.now(), lastSeen: Date.now() }, { merge: true })
    try { await updateDoc(doc(db, 'users', phone), { lastLogin: { at, deviceId } }) } catch { await setDoc(doc(db, 'users', phone), { lastLogin: { at, deviceId } }, { merge: true }) }
    return
  }
  const trusted = load<Record<string, string[]>>('dt_trusted_devices', {})
  if (!(trusted[phone] ?? []).includes(deviceId)) { trusted[phone] = [...(trusted[phone] ?? []), deviceId]; save('dt_trusted_devices', trusted) }
}

export async function verifyPin(phone: string, pin: string): Promise<boolean> {
  const docSnap = await getUserDoc(phone)
  if (!docSnap?.pinHash) return false
  return (await sha256(pin)) === docSnap.pinHash
}

export async function setPin(phone: string, pin: string): Promise<void> {
  const pinHash = await sha256(pin)
  if (isFirebaseReady && db) { await updateDoc(doc(db, 'users', phone), { pinHash, mustChangePin: false }); return }
  const pins = load<Record<string, string>>('dt_pins', {}); pins[phone] = pinHash; save('dt_pins', pins)
}

/** Persists the user's shop name on their profile doc (field `shopName`,
 *  one of the self-writable fields in the rules). Fallback mode keeps the
 *  name in the app's localStorage cache only, exactly as before. */
export async function setShopName(phone: string, name: string): Promise<void> {
  if (isFirebaseReady && db) {
    const ref = doc(db, 'users', phone)
    try { await updateDoc(ref, { shopName: name }) }
    catch { await setDoc(ref, { shopName: name }, { merge: true }) }
  }
}

export async function ensureUserProfile(phone: string, uid: string): Promise<UserDoc> {
  if (isFirebaseReady && db) {
    const ref = doc(db, 'users', phone)
    try {
      const snap = await getDoc(ref)
      if (snap.exists()) return toUserDoc(snap.data() as Record<string, unknown>)!
    } catch {
      // Permission-denied here almost always means the profile doc does not
      // exist yet (the rules cannot grant a read on a missing doc) — e.g.
      // this runs from onAuthStateChanged the instant a sign-up creates the
      // Auth account, racing the sign-up flow's own profile creation.
      // Fall through and make sure a minimal profile exists instead of
      // throwing (a throw here used to surface as a bogus "database isn't
      // reachable" banner on the login / sign-up screens).
    }
    const profile: UserDoc & { mobile: string } = { name: 'User', mobile: phone, uid, main: 0, drive: 0, holdMain: 0, holdDrive: 0, disabled: false, level: 1 }
    try {
      // Minimal rules-legal create (doc id = own phone, own uid, balances
      // omitted). Merge mode, so a doc the sign-up flow created in the
      // meantime — real name, PIN hash, balances — is never clobbered.
      await setDoc(ref, { mobile: phone, uid }, { merge: true })
    } catch { /* the sign-up flow creates the full profile; don't block login */ }
    return profile
  }
  return lsUserDoc(phone) ?? { name: 'User', main: 0, drive: 0, holdMain: 0, holdDrive: 0, disabled: false, level: 1 }
}

export async function signOutUser(): Promise<void> {
  if (auth) { try { await signOut(auth) } catch {} }
}

function toUserDoc(data: Record<string, unknown> | undefined): UserDoc | null {
  if (!data) return null
  return {
    name: (data.name as string) ?? 'User',
    mobile: data.mobile as string | undefined,
    main: (data.main as number) ?? 0,
    drive: (data.drive as number) ?? 0,
    holdMain: (data.holdMain as number) ?? 0,
    holdDrive: (data.holdDrive as number) ?? 0,
    uid: data.uid as string | undefined,
    pinHash: data.pinHash as string | undefined,
    disabled: data.disabled as boolean | undefined,
    mustChangePin: data.mustChangePin as boolean | undefined,
    shopName: (data.shopName as string) || undefined,
    referredBy: (data.referredBy as string) || undefined,
    lastLogin: data.lastLogin as { at: string; deviceId: string } | undefined,
    level: toLevelNum(data.level),
  }
}

type LsBal = Bal & { holdMain?: number; holdDrive?: number }

function lsUserDoc(phone: string): UserDoc | null {
  const u = load<UserT[]>('dt_users', []).find(x => x.mobile === phone)
  const balances = load<Record<string, LsBal> | null>('dt_balances', null)
  const bal: LsBal | undefined = balances?.[phone] ?? (phone === DEMO_PHONE ? lsBalances()[phone] : undefined)
  if (!u && !bal) return null
  const pins = load<Record<string, string>>('dt_pins', {})
  return { name: u?.name ?? 'User', main: bal?.main ?? 0, drive: bal?.drive ?? 0, holdMain: bal?.holdMain ?? 0, holdDrive: bal?.holdDrive ?? 0, pinHash: pins[phone], level: toLevelNum((u as { level?: unknown } | undefined)?.level) }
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

// ── HOLD / ESCROW model ──────────────────────────────────────────────────────
// Sending a SPENDING request (Recharge, Drive, Regular Offer, Billpay,
// Transfer) places a hold at send time: the matching hold field on the
// caller's own user doc (holdMain / holdDrive) grows by the amount and the
// request doc is created in the SAME step, marked held:true with its
// holdSource. The real main / drive fields do NOT move here — they only
// change later, outside this app. Spendable balance is therefore
// main − holdMain (resp. drive − holdDrive). Add Balance is money-in and
// never goes through this path (it uses createRequest, no hold).
// Hold source: Drive packs hold from drive. A Transfer holds from its
// SOURCE balance, recorded in req.kind: Main → Drive holds main,
// Drive → Main holds drive. Every other spending type holds from main.
export function holdSourceFor(req: Pick<Req, 'type' | 'kind'>): 'main' | 'drive' {
  if (req.type === 'Drive') return 'drive'
  if (req.type === 'Transfer') return req.kind === 'drive' ? 'drive' : 'main'
  return 'main'
}

export async function createHeldRequest(req: Req): Promise<void> {
  const holdSource = holdSourceFor(req)
  const heldReq: Req = { ...req, held: true, holdSource }
  const holdField = holdSource === 'drive' ? 'holdDrive' : 'holdMain'
  if (isFirebaseReady && db) {
    const userRef = doc(db, 'users', req.userPhone)
    const reqRef = doc(db, 'requests', String(req.id))
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef)
      if (!snap.exists()) throw new Error(INSUFFICIENT_BALANCE_MSG)
      const data = snap.data() as Record<string, unknown>
      const main = (data.main as number) ?? 0
      const drive = (data.drive as number) ?? 0
      const holdMain = (data.holdMain as number) ?? 0
      const holdDrive = (data.holdDrive as number) ?? 0
      const available = holdSource === 'drive' ? drive - holdDrive : main - holdMain
      if (req.amount > available) throw new Error(INSUFFICIENT_BALANCE_MSG)
      tx.update(userRef, { [holdField]: (holdSource === 'drive' ? holdDrive : holdMain) + req.amount })
      tx.set(reqRef, heldReq)
    })
    return
  }
  // localStorage fallback: mirror the same hold logic against local state.
  const all = load<Record<string, LsBal>>('dt_balances', lsBalances() as Record<string, LsBal>)
  const cur: LsBal = all[req.userPhone] ?? { main: 0, drive: 0, holdMain: 0, holdDrive: 0 }
  const available = holdSource === 'drive' ? cur.drive - (cur.holdDrive ?? 0) : cur.main - (cur.holdMain ?? 0)
  if (req.amount > available) throw new Error(INSUFFICIENT_BALANCE_MSG)
  if (holdSource === 'drive') cur.holdDrive = (cur.holdDrive ?? 0) + req.amount
  else cur.holdMain = (cur.holdMain ?? 0) + req.amount
  all[req.userPhone] = cur
  save('dt_balances', all)
  if (req.userPhone === DEMO_PHONE) save('dt_balance', { main: cur.main, drive: cur.drive })
  save('dt_requests', [heldReq, ...load<Req[]>('dt_requests', [])])
}

// ── Notices ──────────────────────────────────────────────────────────────────
// No hardcoded fallback notice: an empty collection honestly means "no
// notices" and the UI shows its empty state.
export async function getNotices(): Promise<NoticeT[]> {
  if (isFirebaseReady && db) {
    const snap = await getDocs(collection(db, 'notices'))
    return snap.docs.map(d => d.data() as NoticeT).sort((a, b) => b.id - a.id)
  }
  return load<NoticeT[]>('dt_notices', [])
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

export function subscribeRequestsFor(phone: string, cb: (reqs: Req[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    const q = query(collection(db, 'requests'), where('userPhone', '==', phone))
    return onSnapshot(q,
      snap => cb(snap.docs.map(d => d.data() as Req).sort((a, b) => b.ts - a.ts || b.id - a.id)),
      err => onErr(err))
  }
  cb(load<Req[]>('dt_requests', []).filter(r => r.userPhone === phone))
  return () => {}
}

export type Adj = { id: number; userPhone: string; amount: number; kind: 'main' | 'drive'; note: string; date: string; ts: number }

/** The signed-in user's own admin balance adjustments (staff-written log).
 *  Rules allow a user to read only entries whose userPhone is their own
 *  phone; the query filters on exactly that field. */
export function subscribeAdjustmentsFor(phone: string, cb: (adjs: Adj[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    const q = query(collection(db, 'adjustments'), where('userPhone', '==', phone))
    return onSnapshot(q,
      snap => cb(snap.docs.map(d => d.data() as Adj).sort((a, b) => b.ts - a.ts || b.id - a.id)),
      err => onErr(err))
  }
  cb(load<Adj[]>('dt_adjustments', []).filter(a => a.userPhone === phone))
  return () => {}
}

export function subscribeNotices(cb: (notices: NoticeT[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, 'notices'),
      snap => cb(snap.docs.map(d => d.data() as NoticeT).sort((a, b) => b.id - a.id)),
      err => onErr(err))
  }
  cb(load<NoticeT[]>('dt_notices', []))
  return () => {}
}

// ── Complaints ───────────────────────────────────────────────────────────────
// The drawer "Complain" page writes here: complaints/{id} with
// { userPhone, name, text, at, status: "Open" }. Users can only CREATE a
// complaint for themselves (enforced by the Firestore rules); reading and
// resolving them is staff-only.
export type Complaint = { id: number; userPhone: string; name: string; text: string; at: number; status: 'Open' | 'Done' }

export async function createComplaint(c: { userPhone: string; name: string; text: string }): Promise<void> {
  const docData: Complaint = { id: Date.now(), userPhone: c.userPhone, name: c.name, text: c.text, at: Date.now(), status: 'Open' }
  if (isFirebaseReady && db) {
    // `at` is a server timestamp in Firestore; the numeric id (Date.now())
    // doubles as the creation order the staff inbox sorts by.
    await setDoc(doc(db, 'complaints', String(docData.id)), { userPhone: docData.userPhone, name: docData.name, text: docData.text, at: serverTimestamp(), status: docData.status })
    return
  }
  save('dt_complaints', [docData, ...load<Complaint[]>('dt_complaints', [])])
}

// ── Shop tally / khata ──────────────────────────────────────────────────────
// The Tally page is a customer-wise digital khata (দিলাম/পেলাম ledger).
// Customers live at users/{phone}/customers/{customerId}:
// { name, phone?, address?, createdAt, updatedAt } — see the customers
// section below. Entries stay in the original subcollection
// users/{phone}/tally/{entryId} and now also carry `customerId`, a `type`
// ('dilam' = দিলাম, money/goods the shop gave the customer — the old
// kind 'Due'; 'pelam' = পেলাম, money received back — the old 'Payment'),
// and a user-selected `date` (the ledger day; `at` stays the creation
// timestamp / ordering). `amount` is always a positive magnitude.
// Balances are ALWAYS computed from the entries — nothing stores a
// running total. The rules give the owner full CRUD over their own
// subcollections. localStorage ('dt_tally' / 'dt_customers') remains the
// instant cache and the fallback-mode store; entries written by older
// app versions have no `kind`/`type`/`customerId` — their sign carried
// the meaning (due +, payment −), normalizeTallyEntries converts them,
// and migrateKhata (below) links them to customers by name.
export type TallyType = 'dilam' | 'pelam'
export type TallyEntry = { id: string; customerId?: string; name: string; phone?: string; amount: number; kind: 'Due' | 'Payment'; type: TallyType; note?: string; date: number; at: number }

export function normalizeTallyEntries(raw: unknown): TallyEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.map((e) => {
    const r = (e ?? {}) as Record<string, unknown>
    const signed = typeof r.amount === 'number' ? r.amount : 0
    const kind: 'Due' | 'Payment' = r.kind === 'Payment' || r.kind === 'Due' ? r.kind : (signed < 0 ? 'Payment' : 'Due')
    const type: TallyType = r.type === 'pelam' || r.type === 'dilam' ? r.type : (kind === 'Payment' ? 'pelam' : 'dilam')
    const kindOut: 'Due' | 'Payment' = type === 'pelam' ? 'Payment' : 'Due'
    const idNum = typeof r.id === 'number' ? r.id : undefined
    const at = typeof r.at === 'number' ? r.at : (idNum ?? Date.now())
    return {
      id: r.id != null ? String(r.id) : String(Date.now()),
      customerId: typeof r.customerId === 'string' && r.customerId ? r.customerId : undefined,
      name: typeof r.name === 'string' ? r.name : '',
      phone: typeof r.phone === 'string' && r.phone ? r.phone : undefined,
      amount: Math.abs(signed),
      kind: kindOut,
      type,
      note: typeof r.note === 'string' && r.note ? r.note : undefined,
      date: typeof r.date === 'number' ? r.date : at,
      at,
    }
  }).sort((a, b) => b.at - a.at)
}

function tallyDocData(e: TallyEntry): Record<string, unknown> {
  const d: Record<string, unknown> = { name: e.name, amount: e.amount, kind: e.kind, type: e.type, date: e.date, at: e.at }
  if (e.customerId) d.customerId = e.customerId
  if (e.phone) d.phone = e.phone
  if (e.note) d.note = e.note
  return d
}

function lsTallySave(list: TallyEntry[]): void { save('dt_tally', list) }

export function subscribeTally(phone: string, cb: (entries: TallyEntry[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, 'users', phone, 'tally'),
      snap => cb(snap.docs.map(d => normalizeTallyEntries([{ id: d.id, ...(d.data() as Record<string, unknown>) }])[0]).sort((a, b) => b.at - a.at)),
      err => onErr(err))
  }
  cb(normalizeTallyEntries(load('dt_tally', [])))
  return () => {}
}

export async function addTallyEntry(phone: string, entry: TallyEntry): Promise<void> {
  if (isFirebaseReady && db) { await setDoc(doc(db, 'users', phone, 'tally', entry.id), tallyDocData(entry)); return }
  lsTallySave([entry, ...normalizeTallyEntries(load('dt_tally', []))])
}

export async function updateTallyEntry(phone: string, id: string, patch: Partial<TallyEntry>): Promise<void> {
  if (isFirebaseReady && db) {
    const data: Record<string, unknown> = {}
    if (patch.customerId !== undefined) data.customerId = patch.customerId
    if (patch.name !== undefined) data.name = patch.name
    if (patch.phone !== undefined) data.phone = patch.phone
    if (patch.amount !== undefined) data.amount = patch.amount
    if (patch.kind !== undefined) data.kind = patch.kind
    if (patch.type !== undefined) data.type = patch.type
    if (patch.date !== undefined) data.date = patch.date
    if (patch.note !== undefined) data.note = patch.note
    if (Object.keys(data).length) await updateDoc(doc(db, 'users', phone, 'tally', id), data)
    return
  }
  lsTallySave(normalizeTallyEntries(load('dt_tally', [])).map(t => t.id === id ? { ...t, ...patch } : t))
}

export async function deleteTallyEntry(phone: string, id: string): Promise<void> {
  if (isFirebaseReady && db) { await deleteDoc(doc(db, 'users', phone, 'tally', id)); return }
  lsTallySave(normalizeTallyEntries(load('dt_tally', [])).filter(t => t.id !== id))
}

/** One-time migration: copies any pre-sync localStorage tally entries
 *  (the ones with no `kind` field) into the Firestore subcollection, but
 *  ONLY when that subcollection is still empty, and marks itself done in
 *  localStorage so it never runs twice for the same account. The local
 *  copy stays in place as the cache. No-op in fallback mode. */
export async function migrateLegacyTally(phone: string): Promise<void> {
  if (!isFirebaseReady || !db) return
  const flagKey = 'dt_tally_migrated'
  try { if (localStorage.getItem(flagKey) === phone) return } catch { return }
  try {
    const snap = await getDocs(collection(db, 'users', phone, 'tally'))
    if (snap.empty) {
      const raw = load<Record<string, unknown>[]>('dt_tally', [])
      const legacy = normalizeTallyEntries(raw.filter(e => !('kind' in (e ?? {}))))
      for (const e of legacy) await setDoc(doc(db, 'users', phone, 'tally', e.id), tallyDocData(e))
    }
    try { localStorage.setItem(flagKey, phone) } catch { /* cache flag is best-effort */ }
  } catch (e) { console.error(e) }
}

// ── Khata customers ─────────────────────────────────────────────────────────
// The customer list of the khata: users/{phone}/customers/{customerId}:
// { name, phone?, address?, createdAt, updatedAt }. Owner-only CRUD (the
// rules mirror the tally clause); localStorage 'dt_customers' is the
// cache / fallback store, mirroring how the tally uses 'dt_tally'.
export type KhataCustomer = { id: string; name: string; phone?: string; address?: string; createdAt: number; updatedAt: number }

export function normalizeCustomers(raw: unknown): KhataCustomer[] {
  if (!Array.isArray(raw)) return []
  return raw.map((e) => {
    const r = (e ?? {}) as Record<string, unknown>
    const idNum = typeof r.id === 'number' ? r.id : undefined
    const createdAt = typeof r.createdAt === 'number' ? r.createdAt : (idNum ?? Date.now())
    return {
      id: r.id != null ? String(r.id) : String(Date.now()),
      name: typeof r.name === 'string' ? r.name : '',
      phone: typeof r.phone === 'string' && r.phone ? r.phone : undefined,
      address: typeof r.address === 'string' && r.address ? r.address : undefined,
      createdAt,
      updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : createdAt,
    }
  }).sort((a, b) => b.updatedAt - a.updatedAt)
}

function customerDocData(c: KhataCustomer): Record<string, unknown> {
  const d: Record<string, unknown> = { name: c.name, createdAt: c.createdAt, updatedAt: c.updatedAt }
  if (c.phone) d.phone = c.phone
  if (c.address) d.address = c.address
  return d
}

function lsCustomersSave(list: KhataCustomer[]): void { save('dt_customers', list) }

export function subscribeCustomers(phone: string, cb: (customers: KhataCustomer[]) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(collection(db, 'users', phone, 'customers'),
      snap => cb(normalizeCustomers(snap.docs.map(d => ({ id: d.id, ...(d.data() as Record<string, unknown>) })))),
      err => onErr(err))
  }
  cb(normalizeCustomers(load('dt_customers', [])))
  return () => {}
}

export async function addCustomer(phone: string, c: KhataCustomer): Promise<void> {
  if (isFirebaseReady && db) { await setDoc(doc(db, 'users', phone, 'customers', c.id), customerDocData(c)); return }
  lsCustomersSave([c, ...normalizeCustomers(load('dt_customers', []))])
}

export async function updateCustomer(phone: string, id: string, patch: Partial<KhataCustomer>): Promise<void> {
  if (isFirebaseReady && db) {
    const data: Record<string, unknown> = { updatedAt: Date.now() }
    if (patch.name !== undefined) data.name = patch.name
    if (patch.phone !== undefined) data.phone = patch.phone
    if (patch.address !== undefined) data.address = patch.address
    await updateDoc(doc(db, 'users', phone, 'customers', id), data)
    return
  }
  lsCustomersSave(normalizeCustomers(load('dt_customers', [])).map(c => c.id === id ? { ...c, ...patch, updatedAt: Date.now() } : c))
}

export async function deleteCustomer(phone: string, id: string): Promise<void> {
  if (isFirebaseReady && db) { await deleteDoc(doc(db, 'users', phone, 'customers', id)); return }
  lsCustomersSave(normalizeCustomers(load('dt_customers', [])).filter(c => c.id !== id))
}

/** One-time khata migration: links every tally entry that has no
 *  customerId yet to a customer. Entries are grouped by their stored
 *  name — a group whose name matches an existing customer (trimmed,
 *  case-insensitive) joins that customer; any other named group becomes
 *  a new customer with that name (phone taken from its newest entry
 *  that has one); nameless entries group under 'আগের হিসাব'. This
 *  preserves the old UI's by-name grouping exactly, so no legacy entry
 *  is ever lost or double-counted. Idempotent (already-linked entries
 *  are skipped, created customers are found by name on a re-run) and
 *  marked done per account in localStorage. Works in both modes: in
 *  fallback mode it rewrites the localStorage lists synchronously. */
export async function migrateKhata(phone: string): Promise<void> {
  const flagKey = 'dt_khata_migrated'
  try { if (localStorage.getItem(flagKey) === phone) return } catch { return }
  const nameKey = (n: string) => n.trim().toLowerCase()
  try {
    if (isFirebaseReady && db) {
      const [tSnap, cSnap] = await Promise.all([getDocs(collection(db, 'users', phone, 'tally')), getDocs(collection(db, 'users', phone, 'customers'))])
      const entries = normalizeTallyEntries(tSnap.docs.map(d => ({ id: d.id, ...(d.data() as Record<string, unknown>) })))
      const customers = normalizeCustomers(cSnap.docs.map(d => ({ id: d.id, ...(d.data() as Record<string, unknown>) })))
      const byName = new Map<string, KhataCustomer>()
      for (const c of customers) byName.set(nameKey(c.name), c)
      const groups = new Map<string, TallyEntry[]>()
      for (const e of entries) {
        if (e.customerId) continue
        const k = e.name.trim() ? nameKey(e.name) : ''
        const arr = groups.get(k) ?? []; arr.push(e); groups.set(k, arr)
      }
      let seq = 0
      for (const [k, list] of groups) {
        let cust = k ? byName.get(k) : undefined
        if (!cust) {
          cust = {
            id: String(Date.now() + (seq++)),
            name: k ? list[0].name.trim() : 'আগের হিসাব',
            phone: list.find(e => e.phone)?.phone,
            createdAt: list.reduce((m, e) => Math.min(m, e.at), list[0].at),
            updatedAt: list.reduce((m, e) => Math.max(m, e.at), list[0].at),
          }
          await setDoc(doc(db, 'users', phone, 'customers', cust.id), customerDocData(cust))
          byName.set(nameKey(cust.name), cust)
        }
        for (const e of list) await updateDoc(doc(db, 'users', phone, 'tally', e.id), { customerId: cust.id, type: e.type, kind: e.kind, date: e.date })
      }
    } else {
      const entries = normalizeTallyEntries(load('dt_tally', []))
      const customers = normalizeCustomers(load('dt_customers', []))
      const byName = new Map<string, KhataCustomer>()
      for (const c of customers) byName.set(nameKey(c.name), c)
      const groups = new Map<string, TallyEntry[]>()
      for (const e of entries) {
        if (e.customerId) continue
        const k = e.name.trim() ? nameKey(e.name) : ''
        const arr = groups.get(k) ?? []; arr.push(e); groups.set(k, arr)
      }
      let seq = 0
      const newCustomers: KhataCustomer[] = []
      const link = new Map<string, string>()
      for (const [k, list] of groups) {
        let cust = k ? byName.get(k) : undefined
        if (!cust) {
          cust = {
            id: String(Date.now() + (seq++)),
            name: k ? list[0].name.trim() : 'আগের হিসাব',
            phone: list.find(e => e.phone)?.phone,
            createdAt: list.reduce((m, e) => Math.min(m, e.at), list[0].at),
            updatedAt: list.reduce((m, e) => Math.max(m, e.at), list[0].at),
          }
          newCustomers.push(cust)
          byName.set(nameKey(cust.name), cust)
        }
        for (const e of list) link.set(e.id, cust.id)
      }
      if (newCustomers.length) lsCustomersSave([...newCustomers, ...customers])
      if (link.size) lsTallySave(entries.map(e => link.has(e.id) ? { ...e, customerId: link.get(e.id) } : e))
    }
    try { localStorage.setItem(flagKey, phone) } catch { /* cache flag is best-effort */ }
  } catch (e) { console.error(e) }
}

// ── Support contacts (Helpline) ─────────────────────────────────────────────
// Stored at config/support and maintained from the staff settings page.
// Every field is optional; '' means that channel is not set yet
// and the Helpline shows it as "শীঘ্রই আসছে" instead of a dead link.
export type SupportContacts = { call: string; whatsapp: string; telegram: string; facebook: string; youtube: string }
export const EMPTY_SUPPORT: SupportContacts = { call: '', whatsapp: '', telegram: '', facebook: '', youtube: '' }

function toSupport(data: Record<string, unknown> | undefined): SupportContacts {
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  return { call: s(data?.call), whatsapp: s(data?.whatsapp), telegram: s(data?.telegram), facebook: s(data?.facebook), youtube: s(data?.youtube) }
}

export function subscribeSupport(cb: (s: SupportContacts) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(doc(db, 'config', 'support'),
      snap => cb(snap.exists() ? toSupport(snap.data() as Record<string, unknown>) : { ...EMPTY_SUPPORT }),
      err => onErr(err))
  }
  cb(load<SupportContacts>('dt_support', { ...EMPTY_SUPPORT }))
  return () => {}
}

// ── Home Quick Links (admin On/Off) ─────────────────────────────────────────
// The five Home quick-link tiles, in fixed order. Dreams Desk → Manage
// turns each one On/Off; the settings live as a `quickLinks` map field on
// the SAME config/support doc as the Helpline contacts — the existing
// rules for that doc (any signed-in user reads, admin writes) already
// cover it, so no rules change is needed. The staff writers always use
// merge writes, so the contacts and these settings never clobber each
// other. DEFAULT IS ON: a link is hidden only when its stored value is
// explicitly false — a missing doc/field/key (the admin has never opened
// Manage) leaves every link visible.
export type QuickLinkId = 'recharge' | 'offer' | 'drive' | 'billpay' | 'history'
export type QuickLinksState = Record<QuickLinkId, boolean>
export const QUICK_LINK_DEFS: { id: QuickLinkId; label: string }[] = [
  { id: 'recharge', label: 'Recharge' },
  { id: 'offer', label: 'Regular Offer' },
  { id: 'drive', label: 'Drive' },
  { id: 'billpay', label: 'Billpay' },
  { id: 'history', label: 'History' },
]
export const ALL_QUICK_LINKS_ON: QuickLinksState = { recharge: true, offer: true, drive: true, billpay: true, history: true }

function toQuickLinks(data: Record<string, unknown> | undefined): QuickLinksState {
  const raw = (data?.quickLinks ?? {}) as Record<string, unknown>
  const out = { ...ALL_QUICK_LINKS_ON }
  for (const d of QUICK_LINK_DEFS) if (raw[d.id] === false) out[d.id] = false
  return out
}

export function subscribeQuickLinks(cb: (s: QuickLinksState) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(doc(db, 'config', 'support'),
      snap => cb(snap.exists() ? toQuickLinks(snap.data() as Record<string, unknown>) : { ...ALL_QUICK_LINKS_ON }),
      err => onErr(err))
  }
  cb(toQuickLinks(load<Record<string, unknown>>('dt_support', {})))
  return () => {}
}

// ── Level Shop config (config/commission) ──────────────────────────────────
// The levels setup the admin maintains in Dreams Desk → Settings:
// { rates, prices, descriptions } keyed "1".."4" (1 Normal · 2 Silver ·
// 3 Gold · 4 Diamond) — commission rate per ৳1000, the price to BUY the
// level, and the admin's benefits text. Read-only here (rules: any
// signed-in user reads, admin writes). Until the doc exists — or the
// rules are republished — the shop renders the all-zero default.
export type LevelShopConfig = { rates: Record<'1' | '2' | '3' | '4', number>; prices: Record<'1' | '2' | '3' | '4', number>; descriptions: Record<'1' | '2' | '3' | '4', string> }
export const EMPTY_LEVEL_SHOP: LevelShopConfig = {
  rates: { '1': 0, '2': 0, '3': 0, '4': 0 },
  prices: { '1': 0, '2': 0, '3': 0, '4': 0 },
  descriptions: { '1': '', '2': '', '3': '', '4': '' },
}

function toLevelShop(data: Record<string, unknown> | undefined): LevelShopConfig {
  const money = (raw: unknown) => {
    const src = (raw ?? {}) as Record<string, unknown>
    const out = { ...EMPTY_LEVEL_SHOP.rates }
    for (const k of ['1', '2', '3', '4'] as const) {
      const v = src[k]
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v
    }
    return out
  }
  const rawDesc = (data?.descriptions ?? {}) as Record<string, unknown>
  const descriptions = { ...EMPTY_LEVEL_SHOP.descriptions }
  for (const k of ['1', '2', '3', '4'] as const) {
    if (typeof rawDesc[k] === 'string') descriptions[k] = rawDesc[k] as string
  }
  return { rates: money(data?.rates), prices: money(data?.prices), descriptions }
}

export function subscribeLevelShop(cb: (c: LevelShopConfig) => void, onErr: (e: Error) => void): () => void {
  if (isFirebaseReady && db) {
    return onSnapshot(doc(db, 'config', 'commission'),
      snap => cb(snap.exists() ? toLevelShop(snap.data() as Record<string, unknown>) : { ...EMPTY_LEVEL_SHOP }),
      err => onErr(err))
  }
  // Fallback tolerance: the stored value may be the full config shape or
  // an older bare rates map.
  const raw = load<Record<string, unknown>>('dt_commission', {})
  cb(toLevelShop('rates' in raw || 'prices' in raw || 'descriptions' in raw ? raw : { rates: raw }))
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
// Collections (the staff app mirrors these EXACT field names):
//   operators/{slug}   { name, logoKey, active, order }
//   offers/{id}        { op, title, price, discount, validity, category?, active, order }  (Regular)
//   drivePacks/{id}    { op, title, price, discount, validity, category?, active, order }  (Drive)
//   billers/{id}       { op, title, logoKey, active, order }  (logoKey may
//                        be absent on admin-added billers → emoji badge)
//   payMethods/{slug}  { name, number, active, order }  (number = the receiving
//                        number users send money to; '' = not set yet)
//   banners/{id}       { text, bg, imageUrl, active, order } — a banner
//                      WITH an imageUrl renders as an image banner in
//                      the Home carousel; without one it stays a text
//                      banner on its bg colour.
//   products/{id}      Shop-tab products: { name, price, discountPrice,
//                        description, imageUrl, categoryId, active, order,
//                        createdAt } — discountPrice is the absolute sale
//                        price (0 = none). Photos live in Firebase Storage;
//                        the doc only carries the imageUrl string.
//   productCategories/{id}
//                        Shop categories: { name, active, order, createdAt }.
//                        A product whose categoryId is '' or points at a
//                        deleted/off category shows as সাধারণ.

export type OperatorItem = { slug: string; name: string; logoKey: string; active: boolean; order: number }
export type OfferItem = { id: number; op: string; title: string; price: number; discount: number; validity: string; category?: string; active: boolean; order: number }
export type BillerItem = { id: number; op: string; title: string; logoKey: string; active: boolean; order: number }
export type PayMethodItem = { slug: string; name: string; number: string; active: boolean; order: number }
export type BannerItem = { id: number; text: string; bg: string; imageUrl: string; active: boolean; order: number }
export type ProductItem = { id: string; name: string; price: number; discountPrice: number; description: string; imageUrl: string; categoryId: string; active: boolean; order: number; createdAt: number }
export type ProductCategoryItem = { id: string; name: string; active: boolean; order: number; createdAt: number }

/** What the user actually pays for a product: the discountPrice when
 *  one is set (0 < discountPrice < price), otherwise the full price. */
export const productPrice = (p: { price: number; discountPrice?: number }): number =>
  (p.discountPrice ?? 0) > 0 && (p.discountPrice ?? 0) < p.price ? (p.discountPrice as number) : p.price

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
  { id: 1, op: 'GP', title: '30GB + 500 min Combo', price: 498, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 0 },
  { id: 2, op: 'Robi', title: '20GB Internet Pack', price: 299, discount: 0, validity: '28 days', category: 'Internet', active: true, order: 1 },
  { id: 3, op: 'Airtel', title: '15GB + 300 min', price: 348, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 2 },
  { id: 4, op: 'Banglalink', title: '40GB Mega Pack', price: 599, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 3 },
  { id: 101, op: 'GP', title: '2GB Internet Pack', price: 39, discount: 0, validity: '3 days', category: 'Internet', active: true, order: 4 },
  { id: 102, op: 'GP', title: '3GB Mega Pack', price: 49, discount: 0, validity: '3 days', category: 'Internet', active: true, order: 5 },
  { id: 103, op: 'GP', title: '5GB Social Pack', price: 79, discount: 0, validity: '7 days', category: 'Internet', active: true, order: 6 },
  { id: 104, op: 'GP', title: '7GB Night Pack', price: 109, discount: 20, validity: '7 days', category: 'Internet', active: true, order: 7 },
  { id: 105, op: 'GP', title: '10GB Student Pack', price: 129, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 8 },
  { id: 106, op: 'GP', title: '50 min Pack', price: 49, discount: 0, validity: '7 days', category: 'Minutes', active: true, order: 9 },
  { id: 107, op: 'GP', title: '80 Minutes Talk Pack', price: 79, discount: 0, validity: '7 days', category: 'Minutes', active: true, order: 10 },
  { id: 108, op: 'GP', title: '100 min Mega Pack', price: 99, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 11 },
  { id: 109, op: 'GP', title: '150 মিনিট প্যাক', price: 129, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 12 },
  { id: 110, op: 'GP', title: '200 min Super Pack', price: 169, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 13 },
  { id: 111, op: 'GP', title: '2GB + 50 min Bundle', price: 59, discount: 0, validity: '7 days', category: 'Bundles', active: true, order: 14 },
  { id: 112, op: 'GP', title: '100 min + 5GB Bundle', price: 119, discount: 0, validity: '7 days', category: 'Bundles', active: true, order: 15 },
  { id: 113, op: 'GP', title: '8GB + 150 min + 1000 SMS Bundle', price: 189, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 16 },
  { id: 114, op: 'GP', title: 'Family Bundle 10GB + 200 min', price: 249, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 17 },
  { id: 115, op: 'GP', title: '15GB + 300 min Super Bundle', price: 369, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 18 },
  { id: 116, op: 'GP', title: 'Call Rate 25p/min', price: 19, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 19 },
  { id: 117, op: 'GP', title: '28 Paisa/min Call Rate', price: 29, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 20 },
  { id: 118, op: 'GP', title: '1p/sec Call Rate', price: 39, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 21 },
  { id: 119, op: 'GP', title: 'Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 22 },
  { id: 120, op: 'GP', title: 'FnF Call Rate 35p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 23 },
  { id: 121, op: 'GP', title: '3GB + 50 min Combo', price: 69, discount: 0, validity: '7 days', category: 'Combo', active: true, order: 24 },
  { id: 122, op: 'GP', title: '5GB + 100 Minutes Combo', price: 129, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 25 },
  { id: 123, op: 'GP', title: 'Combo Pack 7GB + 150 min', price: 189, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 26 },
  { id: 124, op: 'GP', title: '10GB + 200 মিনিট কম্বো', price: 259, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 27 },
  { id: 125, op: 'Banglalink', title: '5GB Mega Pack', price: 79, discount: 20, validity: '7 days', category: 'Internet', active: true, order: 28 },
  { id: 126, op: 'Banglalink', title: '7GB Social Pack', price: 109, discount: 0, validity: '7 days', category: 'Internet', active: true, order: 29 },
  { id: 127, op: 'Banglalink', title: '10GB Night Pack', price: 129, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 30 },
  { id: 128, op: 'Banglalink', title: '12GB Student Pack', price: 159, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 31 },
  { id: 129, op: 'Banglalink', title: '100 Minutes Talk Pack', price: 99, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 32 },
  { id: 130, op: 'Banglalink', title: '150 min Mega Pack', price: 129, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 33 },
  { id: 131, op: 'Banglalink', title: '200 মিনিট প্যাক', price: 169, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 34 },
  { id: 132, op: 'Banglalink', title: '250 min Super Pack', price: 209, discount: 30, validity: '15 days', category: 'Minutes', active: true, order: 35 },
  { id: 133, op: 'Banglalink', title: '300 Minutes Saver Pack', price: 259, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 36 },
  { id: 134, op: 'Banglalink', title: '100 min + 5GB Bundle', price: 119, discount: 0, validity: '7 days', category: 'Bundles', active: true, order: 37 },
  { id: 135, op: 'Banglalink', title: '8GB + 150 min + 1000 SMS Bundle', price: 189, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 38 },
  { id: 136, op: 'Banglalink', title: 'Family Bundle 10GB + 200 min', price: 249, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 39 },
  { id: 137, op: 'Banglalink', title: '15GB + 300 min Super Bundle', price: 369, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 40 },
  { id: 138, op: 'Banglalink', title: '20GB + 350 min Bundle', price: 449, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 41 },
  { id: 139, op: 'Banglalink', title: '30 Paisa/min Call Rate', price: 29, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 42 },
  { id: 140, op: 'Banglalink', title: '1p/sec Call Rate', price: 39, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 43 },
  { id: 141, op: 'Banglalink', title: 'Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 44 },
  { id: 142, op: 'Banglalink', title: 'FnF Call Rate 38p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 45 },
  { id: 143, op: 'Banglalink', title: 'Midnight Call Rate 40p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 46 },
  { id: 144, op: 'Banglalink', title: '5GB + 100 Minutes Combo', price: 129, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 47 },
  { id: 145, op: 'Banglalink', title: 'Combo Pack 7GB + 150 min', price: 189, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 48 },
  { id: 146, op: 'Banglalink', title: '10GB + 200 মিনিট কম্বো', price: 259, discount: 20, validity: '30 days', category: 'Combo', active: true, order: 49 },
  { id: 147, op: 'Banglalink', title: '12GB + 250 min Combo Pack', price: 319, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 50 },
  { id: 148, op: 'Banglalink', title: '15GB + 300 min Combo', price: 389, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 51 },
  { id: 149, op: 'Robi', title: '10GB Social Pack', price: 129, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 52 },
  { id: 150, op: 'Robi', title: '12GB Night Pack', price: 159, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 53 },
  { id: 151, op: 'Robi', title: '15GB Student Pack', price: 199, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 54 },
  { id: 152, op: 'Robi', title: '20GB Jumbo Pack', price: 219, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 55 },
  { id: 153, op: 'Robi', title: '200 min Mega Pack', price: 169, discount: 30, validity: '15 days', category: 'Minutes', active: true, order: 56 },
  { id: 154, op: 'Robi', title: '250 মিনিট প্যাক', price: 209, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 57 },
  { id: 155, op: 'Robi', title: '300 min Super Pack', price: 259, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 58 },
  { id: 156, op: 'Robi', title: '400 Minutes Saver Pack', price: 299, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 59 },
  { id: 157, op: 'Robi', title: '500 min Family Pack', price: 379, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 60 },
  { id: 158, op: 'Robi', title: '8GB + 150 min + 1000 SMS Bundle', price: 189, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 61 },
  { id: 159, op: 'Robi', title: 'Family Bundle 10GB + 200 min', price: 249, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 62 },
  { id: 160, op: 'Robi', title: '15GB + 300 min Super Bundle', price: 369, discount: 50, validity: '15 days', category: 'Bundles', active: true, order: 63 },
  { id: 161, op: 'Robi', title: '20GB + 350 min Bundle', price: 449, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 64 },
  { id: 162, op: 'Robi', title: '450 min + 25GB Bundle', price: 579, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 65 },
  { id: 163, op: 'Robi', title: '1p/sec Call Rate', price: 39, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 66 },
  { id: 164, op: 'Robi', title: 'Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 67 },
  { id: 165, op: 'Robi', title: 'FnF Call Rate 40p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 68 },
  { id: 166, op: 'Robi', title: 'Midnight Call Rate 45p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 69 },
  { id: 167, op: 'Robi', title: 'কল রেট 50p/min', price: 99, discount: 20, validity: '7 days', category: 'Call Rate', active: true, order: 70 },
  { id: 168, op: 'Robi', title: 'Combo Pack 7GB + 150 min', price: 189, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 71 },
  { id: 169, op: 'Robi', title: '10GB + 200 মিনিট কম্বো', price: 259, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 72 },
  { id: 170, op: 'Robi', title: '12GB + 250 min Combo Pack', price: 319, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 73 },
  { id: 171, op: 'Robi', title: '15GB + 300 min Combo', price: 389, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 74 },
  { id: 172, op: 'Robi', title: '20GB + 400 Minutes Combo', price: 519, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 75 },
  { id: 173, op: 'Airtel', title: '15GB Night Pack', price: 199, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 76 },
  { id: 174, op: 'Airtel', title: '20GB Student Pack', price: 219, discount: 30, validity: '30 days', category: 'Internet', active: true, order: 77 },
  { id: 175, op: 'Airtel', title: '25GB Jumbo Pack', price: 279, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 78 },
  { id: 176, op: 'Airtel', title: '30GB Weekly Pack', price: 329, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 79 },
  { id: 177, op: 'Airtel', title: '40GB Super Saver Pack', price: 379, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 80 },
  { id: 178, op: 'Airtel', title: '300 মিনিট প্যাক', price: 259, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 81 },
  { id: 179, op: 'Airtel', title: '400 min Super Pack', price: 299, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 82 },
  { id: 180, op: 'Airtel', title: '500 Minutes Saver Pack', price: 379, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 83 },
  { id: 181, op: 'Airtel', title: '600 min Family Pack', price: 449, discount: 50, validity: '30 days', category: 'Minutes', active: true, order: 84 },
  { id: 182, op: 'Airtel', title: '800 min Jumbo Pack', price: 599, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 85 },
  { id: 183, op: 'Airtel', title: 'Family Bundle 10GB + 200 min', price: 249, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 86 },
  { id: 184, op: 'Airtel', title: '15GB + 300 min Super Bundle', price: 369, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 87 },
  { id: 185, op: 'Airtel', title: '20GB + 350 min Bundle', price: 449, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 88 },
  { id: 186, op: 'Airtel', title: '450 min + 25GB Bundle', price: 579, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 89 },
  { id: 187, op: 'Airtel', title: '30GB + 500 min + 500 SMS Bundle', price: 659, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 90 },
  { id: 188, op: 'Airtel', title: 'Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 91 },
  { id: 189, op: 'Airtel', title: 'FnF Call Rate 45p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 92 },
  { id: 190, op: 'Airtel', title: 'Midnight Call Rate 50p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 93 },
  { id: 191, op: 'Airtel', title: 'কল রেট 55p/min', price: 99, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 94 },
  { id: 192, op: 'Airtel', title: 'Call Rate 60p/min', price: 129, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 95 },
  { id: 193, op: 'Airtel', title: '10GB + 200 মিনিট কম্বো', price: 259, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 96 },
  { id: 194, op: 'Airtel', title: '12GB + 250 min Combo Pack', price: 319, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 97 },
  { id: 195, op: 'Airtel', title: '15GB + 300 min Combo', price: 389, discount: 30, validity: '30 days', category: 'Combo', active: true, order: 98 },
  { id: 196, op: 'Airtel', title: '20GB + 400 Minutes Combo', price: 519, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 99 },
  { id: 197, op: 'Teletalk', title: '25GB Student Pack', price: 279, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 100 },
  { id: 198, op: 'Teletalk', title: '30GB Jumbo Pack', price: 329, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 101 },
  { id: 199, op: 'Teletalk', title: '40GB Weekly Pack', price: 379, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 102 },
  { id: 200, op: 'Teletalk', title: '500 min Super Pack', price: 379, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 103 },
  { id: 201, op: 'Teletalk', title: '600 Minutes Saver Pack', price: 449, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 104 },
  { id: 202, op: 'Teletalk', title: '800 min Family Pack', price: 599, discount: 50, validity: '30 days', category: 'Minutes', active: true, order: 105 },
  { id: 203, op: 'Teletalk', title: '15GB + 300 min Super Bundle', price: 369, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 106 },
  { id: 204, op: 'Teletalk', title: '20GB + 350 min Bundle', price: 449, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 107 },
  { id: 205, op: 'Teletalk', title: '450 min + 25GB Bundle', price: 579, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 108 },
  { id: 206, op: 'Teletalk', title: 'FnF Call Rate 50p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 109 },
  { id: 207, op: 'Teletalk', title: 'Midnight Call Rate 55p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 110 },
  { id: 208, op: 'Teletalk', title: 'কল রেট 60p/min', price: 99, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 111 },
  { id: 209, op: 'Teletalk', title: '12GB + 250 min Combo Pack', price: 319, discount: 20, validity: '30 days', category: 'Combo', active: true, order: 112 },
  { id: 210, op: 'Teletalk', title: '15GB + 300 min Combo', price: 389, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 113 },
  { id: 211, op: 'Teletalk', title: '20GB + 400 Minutes Combo', price: 519, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 114 },
  { id: 212, op: 'Skitto', title: '40GB Jumbo Pack', price: 379, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 115 },
  { id: 213, op: 'Skitto', title: '50GB Weekly Pack', price: 479, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 116 },
  { id: 214, op: 'Skitto', title: '60GB Super Saver Pack', price: 569, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 117 },
  { id: 215, op: 'Skitto', title: '800 Minutes Saver Pack', price: 599, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 118 },
  { id: 216, op: 'Skitto', title: '1000 min Family Pack', price: 749, discount: 30, validity: '30 days', category: 'Minutes', active: true, order: 119 },
  { id: 217, op: 'Skitto', title: '50 min Jumbo Pack', price: 49, discount: 0, validity: '7 days', category: 'Minutes', active: true, order: 120 },
  { id: 218, op: 'Skitto', title: '20GB + 350 min Bundle', price: 449, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 121 },
  { id: 219, op: 'Skitto', title: '450 min + 25GB Bundle', price: 579, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 122 },
  { id: 220, op: 'Skitto', title: '30GB + 500 min + 500 SMS Bundle', price: 659, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 123 },
  { id: 221, op: 'Skitto', title: 'Midnight Call Rate 60p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 124 },
  { id: 222, op: 'Skitto', title: 'কল রেট 25p/min', price: 99, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 125 },
  { id: 223, op: 'Skitto', title: 'Call Rate 28p/min', price: 129, discount: 50, validity: '15 days', category: 'Call Rate', active: true, order: 126 },
  { id: 224, op: 'Skitto', title: '15GB + 300 min Combo', price: 389, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 127 },
  { id: 225, op: 'Skitto', title: '20GB + 400 Minutes Combo', price: 519, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 128 },
  { id: 226, op: 'Skitto', title: 'Combo Pack 25GB + 500 min', price: 649, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 129 },
]
export const BUILTIN_DRIVE: OfferItem[] = [
  { id: 5, op: 'GP', title: 'Drive: 50GB Special', price: 648, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 0 },
  { id: 6, op: 'Robi', title: 'Drive: 25GB + 600 min', price: 448, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 1 },
  { id: 7, op: 'Teletalk', title: '10GB Student Pack', price: 149, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 2 },
  { id: 8, op: 'Skitto', title: 'Drive: 12GB Social', price: 199, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 3 },
  { id: 301, op: 'GP', title: 'Drive: 2GB Internet Pack', price: 39, discount: 0, validity: '3 days', category: 'Internet', active: true, order: 4 },
  { id: 302, op: 'GP', title: 'Drive: 3GB Mega Pack', price: 49, discount: 0, validity: '3 days', category: 'Internet', active: true, order: 5 },
  { id: 303, op: 'GP', title: 'Drive: 5GB Social Pack', price: 79, discount: 0, validity: '7 days', category: 'Internet', active: true, order: 6 },
  { id: 304, op: 'GP', title: 'Drive: 7GB Night Pack', price: 109, discount: 20, validity: '7 days', category: 'Internet', active: true, order: 7 },
  { id: 305, op: 'GP', title: 'Drive: 50 min Pack', price: 49, discount: 0, validity: '7 days', category: 'Minutes', active: true, order: 8 },
  { id: 306, op: 'GP', title: 'Drive: 80 Minutes Talk Pack', price: 79, discount: 0, validity: '7 days', category: 'Minutes', active: true, order: 9 },
  { id: 307, op: 'GP', title: 'Drive: 100 min Mega Pack', price: 99, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 10 },
  { id: 308, op: 'GP', title: 'Drive: 150 মিনিট প্যাক', price: 139, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 11 },
  { id: 309, op: 'GP', title: 'Drive: 200 min Super Pack', price: 179, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 12 },
  { id: 310, op: 'GP', title: 'Drive: 2GB + 50 min Bundle', price: 59, discount: 0, validity: '7 days', category: 'Bundles', active: true, order: 13 },
  { id: 311, op: 'GP', title: 'Drive: 100 min + 5GB Bundle', price: 119, discount: 30, validity: '7 days', category: 'Bundles', active: true, order: 14 },
  { id: 312, op: 'GP', title: 'Drive: 8GB + 150 min + 1000 SMS Bundle', price: 199, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 15 },
  { id: 313, op: 'GP', title: 'Drive: Family Bundle 10GB + 200 min', price: 259, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 16 },
  { id: 314, op: 'GP', title: 'Drive: 15GB + 300 min Super Bundle', price: 389, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 17 },
  { id: 315, op: 'GP', title: 'Drive: Call Rate 25p/min', price: 19, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 18 },
  { id: 316, op: 'GP', title: 'Drive: 28 Paisa/min Call Rate', price: 29, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 19 },
  { id: 317, op: 'GP', title: 'Drive: 1p/sec Call Rate', price: 39, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 20 },
  { id: 318, op: 'GP', title: 'Drive: Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 21 },
  { id: 319, op: 'GP', title: 'Drive: FnF Call Rate 35p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 22 },
  { id: 320, op: 'GP', title: 'Drive: 3GB + 50 min Combo', price: 69, discount: 0, validity: '7 days', category: 'Combo', active: true, order: 23 },
  { id: 321, op: 'GP', title: 'Drive: 5GB + 100 Minutes Combo', price: 139, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 24 },
  { id: 322, op: 'GP', title: 'Drive: Combo Pack 7GB + 150 min', price: 199, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 25 },
  { id: 323, op: 'GP', title: 'Drive: 10GB + 200 মিনিট কম্বো', price: 269, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 26 },
  { id: 324, op: 'GP', title: 'Drive: 12GB + 250 min Combo Pack', price: 329, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 27 },
  { id: 325, op: 'Banglalink', title: 'Drive: 5GB Mega Pack', price: 79, discount: 20, validity: '7 days', category: 'Internet', active: true, order: 28 },
  { id: 326, op: 'Banglalink', title: 'Drive: 7GB Social Pack', price: 109, discount: 0, validity: '7 days', category: 'Internet', active: true, order: 29 },
  { id: 327, op: 'Banglalink', title: 'Drive: 10GB Night Pack', price: 139, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 30 },
  { id: 328, op: 'Banglalink', title: 'Drive: 12GB Student Pack', price: 169, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 31 },
  { id: 329, op: 'Banglalink', title: 'Drive: 15GB Jumbo Pack', price: 209, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 32 },
  { id: 330, op: 'Banglalink', title: 'Drive: 100 Minutes Talk Pack', price: 99, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 33 },
  { id: 331, op: 'Banglalink', title: 'Drive: 150 min Mega Pack', price: 139, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 34 },
  { id: 332, op: 'Banglalink', title: 'Drive: 200 মিনিট প্যাক', price: 179, discount: 30, validity: '15 days', category: 'Minutes', active: true, order: 35 },
  { id: 333, op: 'Banglalink', title: 'Drive: 250 min Super Pack', price: 219, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 36 },
  { id: 334, op: 'Banglalink', title: 'Drive: 300 Minutes Saver Pack', price: 269, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 37 },
  { id: 335, op: 'Banglalink', title: 'Drive: 100 min + 5GB Bundle', price: 119, discount: 0, validity: '7 days', category: 'Bundles', active: true, order: 38 },
  { id: 336, op: 'Banglalink', title: 'Drive: 8GB + 150 min + 1000 SMS Bundle', price: 199, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 39 },
  { id: 337, op: 'Banglalink', title: 'Drive: Family Bundle 10GB + 200 min', price: 259, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 40 },
  { id: 338, op: 'Banglalink', title: 'Drive: 15GB + 300 min Super Bundle', price: 389, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 41 },
  { id: 339, op: 'Banglalink', title: 'Drive: 20GB + 350 min Bundle', price: 469, discount: 50, validity: '30 days', category: 'Bundles', active: true, order: 42 },
  { id: 340, op: 'Banglalink', title: 'Drive: 30 Paisa/min Call Rate', price: 29, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 43 },
  { id: 341, op: 'Banglalink', title: 'Drive: 1p/sec Call Rate', price: 39, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 44 },
  { id: 342, op: 'Banglalink', title: 'Drive: Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 45 },
  { id: 343, op: 'Banglalink', title: 'Drive: FnF Call Rate 38p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 46 },
  { id: 344, op: 'Banglalink', title: 'Drive: Midnight Call Rate 40p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 47 },
  { id: 345, op: 'Banglalink', title: 'Drive: 5GB + 100 Minutes Combo', price: 139, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 48 },
  { id: 346, op: 'Banglalink', title: 'Drive: Combo Pack 7GB + 150 min', price: 199, discount: 20, validity: '15 days', category: 'Combo', active: true, order: 49 },
  { id: 347, op: 'Banglalink', title: 'Drive: 10GB + 200 মিনিট কম্বো', price: 269, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 50 },
  { id: 348, op: 'Banglalink', title: 'Drive: 12GB + 250 min Combo Pack', price: 329, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 51 },
  { id: 349, op: 'Banglalink', title: 'Drive: 15GB + 300 min Combo', price: 409, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 52 },
  { id: 350, op: 'Robi', title: 'Drive: 10GB Social Pack', price: 139, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 53 },
  { id: 351, op: 'Robi', title: 'Drive: 12GB Night Pack', price: 169, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 54 },
  { id: 352, op: 'Robi', title: 'Drive: 15GB Student Pack', price: 209, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 55 },
  { id: 353, op: 'Robi', title: 'Drive: 20GB Jumbo Pack', price: 229, discount: 30, validity: '30 days', category: 'Internet', active: true, order: 56 },
  { id: 354, op: 'Robi', title: 'Drive: 25GB Weekly Pack', price: 289, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 57 },
  { id: 355, op: 'Robi', title: 'Drive: 200 min Mega Pack', price: 179, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 58 },
  { id: 356, op: 'Robi', title: 'Drive: 250 মিনিট প্যাক', price: 219, discount: 0, validity: '15 days', category: 'Minutes', active: true, order: 59 },
  { id: 357, op: 'Robi', title: 'Drive: 300 min Super Pack', price: 269, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 60 },
  { id: 358, op: 'Robi', title: 'Drive: 400 Minutes Saver Pack', price: 309, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 61 },
  { id: 359, op: 'Robi', title: 'Drive: 500 min Family Pack', price: 399, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 62 },
  { id: 360, op: 'Robi', title: 'Drive: 8GB + 150 min + 1000 SMS Bundle', price: 199, discount: 50, validity: '15 days', category: 'Bundles', active: true, order: 63 },
  { id: 361, op: 'Robi', title: 'Drive: Family Bundle 10GB + 200 min', price: 259, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 64 },
  { id: 362, op: 'Robi', title: 'Drive: 15GB + 300 min Super Bundle', price: 389, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 65 },
  { id: 363, op: 'Robi', title: 'Drive: 20GB + 350 min Bundle', price: 469, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 66 },
  { id: 364, op: 'Robi', title: 'Drive: 450 min + 25GB Bundle', price: 609, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 67 },
  { id: 365, op: 'Robi', title: 'Drive: 1p/sec Call Rate', price: 39, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 68 },
  { id: 366, op: 'Robi', title: 'Drive: Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 69 },
  { id: 367, op: 'Robi', title: 'Drive: FnF Call Rate 40p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 70 },
  { id: 368, op: 'Robi', title: 'Drive: Midnight Call Rate 45p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 71 },
  { id: 369, op: 'Robi', title: 'Drive: কল রেট 50p/min', price: 99, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 72 },
  { id: 370, op: 'Robi', title: 'Drive: Combo Pack 7GB + 150 min', price: 199, discount: 0, validity: '15 days', category: 'Combo', active: true, order: 73 },
  { id: 371, op: 'Robi', title: 'Drive: 10GB + 200 মিনিট কম্বো', price: 269, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 74 },
  { id: 372, op: 'Robi', title: 'Drive: 12GB + 250 min Combo Pack', price: 329, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 75 },
  { id: 373, op: 'Robi', title: 'Drive: 15GB + 300 min Combo', price: 409, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 76 },
  { id: 374, op: 'Airtel', title: 'Drive: 15GB Night Pack', price: 209, discount: 30, validity: '30 days', category: 'Internet', active: true, order: 77 },
  { id: 375, op: 'Airtel', title: 'Drive: 20GB Student Pack', price: 229, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 78 },
  { id: 376, op: 'Airtel', title: 'Drive: 25GB Jumbo Pack', price: 289, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 79 },
  { id: 377, op: 'Airtel', title: 'Drive: 30GB Weekly Pack', price: 349, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 80 },
  { id: 378, op: 'Airtel', title: 'Drive: 40GB Super Saver Pack', price: 399, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 81 },
  { id: 379, op: 'Airtel', title: 'Drive: 300 মিনিট প্যাক', price: 269, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 82 },
  { id: 380, op: 'Airtel', title: 'Drive: 400 min Super Pack', price: 309, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 83 },
  { id: 381, op: 'Airtel', title: 'Drive: 500 Minutes Saver Pack', price: 399, discount: 50, validity: '30 days', category: 'Minutes', active: true, order: 84 },
  { id: 382, op: 'Airtel', title: 'Drive: 600 min Family Pack', price: 469, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 85 },
  { id: 383, op: 'Airtel', title: 'Drive: 800 min Jumbo Pack', price: 629, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 86 },
  { id: 384, op: 'Airtel', title: 'Drive: Family Bundle 10GB + 200 min', price: 259, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 87 },
  { id: 385, op: 'Airtel', title: 'Drive: 15GB + 300 min Super Bundle', price: 389, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 88 },
  { id: 386, op: 'Airtel', title: 'Drive: 20GB + 350 min Bundle', price: 469, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 89 },
  { id: 387, op: 'Airtel', title: 'Drive: 450 min + 25GB Bundle', price: 609, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 90 },
  { id: 388, op: 'Airtel', title: 'Drive: 30GB + 500 min + 500 SMS Bundle', price: 689, discount: 20, validity: '30 days', category: 'Bundles', active: true, order: 91 },
  { id: 389, op: 'Airtel', title: 'Drive: Super Call Rate Pack', price: 49, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 92 },
  { id: 390, op: 'Airtel', title: 'Drive: FnF Call Rate 45p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 93 },
  { id: 391, op: 'Airtel', title: 'Drive: Midnight Call Rate 50p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 94 },
  { id: 392, op: 'Airtel', title: 'Drive: কল রেট 55p/min', price: 99, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 95 },
  { id: 393, op: 'Airtel', title: 'Drive: Call Rate 60p/min', price: 139, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 96 },
  { id: 394, op: 'Airtel', title: 'Drive: 10GB + 200 মিনিট কম্বো', price: 269, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 97 },
  { id: 395, op: 'Airtel', title: 'Drive: 12GB + 250 min Combo Pack', price: 329, discount: 30, validity: '30 days', category: 'Combo', active: true, order: 98 },
  { id: 396, op: 'Airtel', title: 'Drive: 15GB + 300 min Combo', price: 409, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 99 },
  { id: 397, op: 'Airtel', title: 'Drive: 20GB + 400 Minutes Combo', price: 539, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 100 },
  { id: 398, op: 'Airtel', title: 'Drive: Combo Pack 25GB + 500 min', price: 679, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 101 },
  { id: 399, op: 'Teletalk', title: 'Drive: 25GB Student Pack', price: 289, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 102 },
  { id: 400, op: 'Teletalk', title: 'Drive: 30GB Jumbo Pack', price: 349, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 103 },
  { id: 401, op: 'Teletalk', title: 'Drive: 500 min Super Pack', price: 399, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 104 },
  { id: 402, op: 'Teletalk', title: 'Drive: 600 Minutes Saver Pack', price: 469, discount: 50, validity: '30 days', category: 'Minutes', active: true, order: 105 },
  { id: 403, op: 'Teletalk', title: 'Drive: 800 min Family Pack', price: 629, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 106 },
  { id: 404, op: 'Teletalk', title: 'Drive: 15GB + 300 min Super Bundle', price: 389, discount: 0, validity: '15 days', category: 'Bundles', active: true, order: 107 },
  { id: 405, op: 'Teletalk', title: 'Drive: 20GB + 350 min Bundle', price: 469, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 108 },
  { id: 406, op: 'Teletalk', title: 'Drive: 450 min + 25GB Bundle', price: 609, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 109 },
  { id: 407, op: 'Teletalk', title: 'Drive: FnF Call Rate 50p/min', price: 59, discount: 0, validity: '15 days', category: 'Call Rate', active: true, order: 110 },
  { id: 408, op: 'Teletalk', title: 'Drive: Midnight Call Rate 55p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 111 },
  { id: 409, op: 'Teletalk', title: 'Drive: কল রেট 60p/min', price: 99, discount: 20, validity: '7 days', category: 'Call Rate', active: true, order: 112 },
  { id: 410, op: 'Teletalk', title: 'Drive: 12GB + 250 min Combo Pack', price: 329, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 113 },
  { id: 411, op: 'Teletalk', title: 'Drive: 15GB + 300 min Combo', price: 409, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 114 },
  { id: 412, op: 'Teletalk', title: 'Drive: 20GB + 400 Minutes Combo', price: 539, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 115 },
  { id: 413, op: 'Skitto', title: 'Drive: 40GB Jumbo Pack', price: 399, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 116 },
  { id: 414, op: 'Skitto', title: 'Drive: 50GB Weekly Pack', price: 499, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 117 },
  { id: 415, op: 'Skitto', title: 'Drive: 800 Minutes Saver Pack', price: 629, discount: 0, validity: '30 days', category: 'Minutes', active: true, order: 118 },
  { id: 416, op: 'Skitto', title: 'Drive: 1000 min Family Pack', price: 789, discount: 30, validity: '30 days', category: 'Minutes', active: true, order: 119 },
  { id: 417, op: 'Skitto', title: 'Drive: 50 min Jumbo Pack', price: 49, discount: 0, validity: '7 days', category: 'Minutes', active: true, order: 120 },
  { id: 418, op: 'Skitto', title: 'Drive: 20GB + 350 min Bundle', price: 469, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 121 },
  { id: 419, op: 'Skitto', title: 'Drive: 450 min + 25GB Bundle', price: 609, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 122 },
  { id: 420, op: 'Skitto', title: 'Drive: 30GB + 500 min + 500 SMS Bundle', price: 689, discount: 0, validity: '30 days', category: 'Bundles', active: true, order: 123 },
  { id: 421, op: 'Skitto', title: 'Drive: Midnight Call Rate 60p/min', price: 79, discount: 0, validity: '30 days', category: 'Call Rate', active: true, order: 124 },
  { id: 422, op: 'Skitto', title: 'Drive: কল রেট 25p/min', price: 99, discount: 0, validity: '7 days', category: 'Call Rate', active: true, order: 125 },
  { id: 423, op: 'Skitto', title: 'Drive: Call Rate 28p/min', price: 139, discount: 50, validity: '15 days', category: 'Call Rate', active: true, order: 126 },
  { id: 424, op: 'Skitto', title: 'Drive: 15GB + 300 min Combo', price: 409, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 127 },
  { id: 425, op: 'Skitto', title: 'Drive: 20GB + 400 Minutes Combo', price: 539, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 128 },
  { id: 426, op: 'Skitto', title: 'Drive: Combo Pack 25GB + 500 min', price: 679, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 129 },
]
export const BUILTIN_BILLERS: BillerItem[] = [
  { id: 5, op: 'Electricity', title: 'Palli Bidyut (prepaid)', logoKey: 'palli-bidyut', active: true, order: 0 },
  { id: 6, op: 'Electricity', title: 'Palli Bidyut (Postpaid)', logoKey: 'palli-bidyut', active: true, order: 1 },
  { id: 7, op: 'Internet', title: 'Amber IT (internet)', logoKey: 'amber-it', active: true, order: 2 },
  { id: 1, op: 'Electricity', title: 'Palli Bidyut Bill Pay', logoKey: 'palli-bidyut', active: true, order: 3 },
  { id: 2, op: 'Gas', title: 'Titas Gas Bill Pay', logoKey: '', active: true, order: 4 },
  { id: 3, op: 'Water', title: 'WASA Bill Pay', logoKey: '', active: true, order: 5 },
  { id: 4, op: 'Internet', title: 'Broadband Bill Pay', logoKey: '', active: true, order: 6 },
]
const PAYMETHOD_NAMES = ['Rocket Personal', 'Nagad Personal', 'Upay Personal', 'bKash Personal', 'bKash Agent', 'Nagad Agent', 'Rocket Agent', 'Bangla QR', 'Cellfin', 'bKash Manual', 'Islami Bank', 'DBBL']
export const BUILTIN_PAYMETHODS: PayMethodItem[] = PAYMETHOD_NAMES.map((name, i) => ({ slug: slugify(name), name, number: '', active: true, order: i }))
export const BUILTIN_BANNERS: BannerItem[] = [
  { id: 2, text: 'ড্রাইভ অফার চালু হয়েছে!', bg: '#14532d', imageUrl: '', active: true, order: 0 },
  { id: 3, text: 'Recharge 24/7 — Fast & Safe', bg: '#1e3a5f', imageUrl: '', active: true, order: 1 },
]
/** Shop seeds — mirrored EXACTLY from Dreams Desk's dbLayer (the staff
 *  app performs the top-up with staff rights). Two generic sample
 *  categories and three clearly-named sample products, no photos. */
export const BUILTIN_PRODUCT_CATEGORIES: ProductCategoryItem[] = [
  { id: 'gadget', name: 'Gadget', active: true, order: 0, createdAt: 1 },
  { id: 'fashion', name: 'Fashion', active: true, order: 1, createdAt: 2 },
]
export const BUILTIN_PRODUCTS: ProductItem[] = [
  { id: '1', name: 'Sample Product 1', price: 500, discountPrice: 399, description: 'এটি একটি sample product — Dreams Desk → Manage → Products থেকে নিজের product যোগ করুন।', imageUrl: '', categoryId: 'gadget', active: true, order: 0, createdAt: 1 },
  { id: '2', name: 'Sample Product 2', price: 850, discountPrice: 0, description: 'এটি একটি sample product — edit করে নিজের product বসান, অথবা delete করে দিন।', imageUrl: '', categoryId: 'fashion', active: true, order: 1, createdAt: 2 },
  { id: '3', name: 'Sample Product 3', price: 250, discountPrice: 0, description: 'এটি একটি sample product — ছবি, দাম আর বিবরণ বদলে নিজের মতো করে নিন।', imageUrl: '', categoryId: '', active: true, order: 2, createdAt: 3 },
]

/** The fixed offer-category set, in tab display order. */
export const OFFER_CATEGORIES = ['Internet', 'Minutes', 'Bundles', 'Call Rate', 'Combo'] as const
export type OfferCategory = (typeof OFFER_CATEGORIES)[number]

/** Normalise a stored category string to its canonical tab name
 *  ("Bundle" → "Bundles", "internet" → "Internet", …). Empty or
 *  unrecognised values come back undefined. */
export function normaliseCategory(raw?: string): OfferCategory | undefined {
  const c = (raw ?? '').trim().toLowerCase()
  if (!c) return undefined
  if (c === 'internet') return 'Internet'
  if (c === 'minutes' || c === 'minute') return 'Minutes'
  if (c === 'bundle' || c === 'bundles') return 'Bundles'
  if (c === 'call rate' || c === 'callrate') return 'Call Rate'
  if (c === 'combo') return 'Combo'
  return undefined
}

const hasDataAmount = (t: string) => /\d+\s*(gb|mb)/i.test(t) || t.includes('জিবি')
const hasDataWord = (t: string) => hasDataAmount(t) || /\b(gb|mb)\b/i.test(t) || /internet|data/i.test(t) || t.includes('ইন্টারনেট')
const hasMinutes = (t: string) => /\bmin(ute)?s?\b/i.test(t) || t.includes('মিনিট') || t.includes('মিন')

/** The category an offer / drive pack effectively belongs to: the stored
 *  category when one is set (normalised), otherwise derived from the
 *  title — English and Bangla wording both recognised. Priority: Combo
 *  (says "combo"/"কম্বো", or mixes a data amount with minutes) → Call
 *  Rate → Internet → Minutes → Bundles. Undefined when nothing matches.
 *  This is the ONLY way categories are read (tabs, chips, search), so
 *  offers saved before categories existed still land in a tab. */
export function effectiveCategory(item: { title: string; category?: string }): OfferCategory | undefined {
  const stored = normaliseCategory(item.category)
  if (stored) return stored
  const t = item.title ?? ''
  const data = hasDataAmount(t)
  const mins = hasMinutes(t)
  if (/combo/i.test(t) || t.includes('কম্বো') || (data && mins)) return 'Combo'
  if (/call\s*rate/i.test(t) || t.includes('কল রেট') || /rate/i.test(t)) return 'Call Rate'
  if (hasDataWord(t)) return 'Internet'
  if (mins) return 'Minutes'
  if (/bundle/i.test(t) || t.includes('বান্ডেল')) return 'Bundles'
  return undefined
}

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
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', price: (d.price as number) ?? 0, discount: (d.discount as number) ?? 0, validity: (d.validity as string) ?? '', category: (d.category as string) || undefined, active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeDrivePacks(cb: (items: OfferItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<OfferItem>('drivePacks', BUILTIN_DRIVE,
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', price: (d.price as number) ?? 0, discount: (d.discount as number) ?? 0, validity: (d.validity as string) ?? '', category: (d.category as string) || undefined, active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeBillers(cb: (items: BillerItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<BillerItem>('billers', BUILTIN_BILLERS,
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', logoKey: (d.logoKey as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribePayMethods(cb: (items: PayMethodItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<PayMethodItem>('payMethods', BUILTIN_PAYMETHODS,
    (id, d) => ({ slug: id, name: (d.name as string) ?? id, number: (d.number as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeBanners(cb: (items: BannerItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<BannerItem>('banners', BUILTIN_BANNERS,
    (id, d) => ({ id: Number(id), text: (d.text as string) ?? '', bg: (d.bg as string) ?? '#14532d', imageUrl: (d.imageUrl as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribeProducts(cb: (items: ProductItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<ProductItem>('products', BUILTIN_PRODUCTS,
    (id, d) => ({ id, name: (d.name as string) ?? '', price: (d.price as number) ?? 0, discountPrice: (d.discountPrice as number) ?? 0, description: (d.description as string) ?? '', imageUrl: (d.imageUrl as string) ?? '', categoryId: (d.categoryId as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0, createdAt: (d.createdAt as number) ?? 0 }), cb, onErr)
}
export function subscribeProductCategories(cb: (items: ProductCategoryItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<ProductCategoryItem>('productCategories', BUILTIN_PRODUCT_CATEGORIES,
    (id, d) => ({ id, name: (d.name as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0, createdAt: (d.createdAt as number) ?? 0 }), cb, onErr)
}

/** Firestore mode only: idempotent catalogue TOP-UP. Any built-in item
 *  whose id is not yet present in its collection is added; documents that
 *  already exist are never overwritten or deleted, so staff edits and
 *  additions are always preserved. An empty collection therefore gets
 *  the full built-in set (the original seed behaviour). Safe to call
 *  repeatedly — after the first successful run it writes nothing. Each
 *  collection is handled independently, so one failure (e.g. a signed-in
 *  user without catalogue write rights) never blocks the others; the
 *  staff app runs the same top-up with staff rights on its start. */
export async function ensureCatalogSeed(): Promise<void> {
  if (!isFirebaseReady || !db) return
  const jobs: { col: string; docs: { id: string; data: Record<string, unknown> }[] }[] = [
    { col: 'operators', docs: BUILTIN_OPERATORS.map(o => ({ id: o.slug, data: { name: o.name, logoKey: o.logoKey, active: o.active, order: o.order } })) },
    { col: 'offers', docs: BUILTIN_OFFERS.map(o => ({ id: String(o.id), data: { op: o.op, title: o.title, price: o.price, discount: o.discount ?? 0, validity: o.validity, category: o.category ?? '', active: o.active, order: o.order } })) },
    { col: 'drivePacks', docs: BUILTIN_DRIVE.map(o => ({ id: String(o.id), data: { op: o.op, title: o.title, price: o.price, discount: o.discount ?? 0, validity: o.validity, category: o.category ?? '', active: o.active, order: o.order } })) },
    { col: 'billers', docs: BUILTIN_BILLERS.map(b => ({ id: String(b.id), data: { op: b.op, title: b.title, logoKey: b.logoKey, active: b.active, order: b.order } })) },
    { col: 'payMethods', docs: BUILTIN_PAYMETHODS.map(p => ({ id: p.slug, data: { name: p.name, number: p.number, active: p.active, order: p.order } })) },
    { col: 'banners', docs: BUILTIN_BANNERS.map(b => ({ id: String(b.id), data: { text: b.text, bg: b.bg, imageUrl: b.imageUrl, active: b.active, order: b.order } })) },
    { col: 'products', docs: BUILTIN_PRODUCTS.map(p => ({ id: p.id, data: { name: p.name, price: p.price, discountPrice: p.discountPrice, description: p.description, imageUrl: p.imageUrl, categoryId: p.categoryId, active: p.active, order: p.order, createdAt: p.createdAt } })) },
    { col: 'productCategories', docs: BUILTIN_PRODUCT_CATEGORIES.map(c => ({ id: c.id, data: { name: c.name, active: c.active, order: c.order, createdAt: c.createdAt } })) },
  ]
  for (const job of jobs) {
    try {
      const snap = await getDocs(collection(db, job.col))
      const present = new Set(snap.docs.map(d => d.id))
      const missing = job.docs.filter(d => !present.has(d.id))
      for (let i = 0; i < missing.length; i += 400) {
        const batch = writeBatch(db)
        missing.slice(i, i + 400).forEach(d => batch.set(doc(db!, job.col, d.id), d.data))
        await batch.commit()
      }
    } catch (e) { console.error('Catalogue top-up failed for', job.col, e) }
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
