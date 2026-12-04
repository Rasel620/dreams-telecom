// ─────────────────────────────────────────────────────────────────────────────
// DreamsTelecom data-access layer (USER APP) — Firebase scaffolding.
//
// DATA MODEL (identical in the user app and the staff app —
// both projects MUST keep this in sync):
//
//   Firestore collections:
//     users/{phone}        doc id = mobile number.
//                          Fields: name, mobile, main, drive, holdMain, holdDrive, uid, pinHash, disabled, mustChangePin, shopName.
//     users/{phone}/tally/{id}
//                          The user's own shop tally / khata entries:
//                          { name, phone?, amount, kind: 'Due'|'Payment',
//                            note?, at }. Owner-only CRUD.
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
//                          app only; the user app never touches this collection.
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
export type Req = { id: number; type: string; userPhone: string; title: string; detail: string; amount: number; kind: 'main' | 'drive'; credit?: boolean; held?: boolean; holdSource?: 'main' | 'drive'; target?: string; operator?: string; method?: string; sender?: string; trxid?: string; trxId?: string; senderNumber?: string; methodName?: string; account?: string; billMonth?: string; meterType?: string; smsNumber?: string; note?: string; reason?: string; status: ReqStatus; date: string; ts: number }
export type NoticeT = { id: number; title: string; text: string; date: string }
export type UserT = { name: string; mobile: string }
export type UserDoc = { name: string; mobile?: string; main: number; drive: number; holdMain: number; holdDrive: number; uid?: string; pinHash?: string; disabled?: boolean; mustChangePin?: boolean; shopName?: string; lastLogin?: { at: string; deviceId: string } }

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

export async function registerUser(mobile: string, name = 'User'): Promise<void> {
  if (isFirebaseReady && db) {
    await setDoc(doc(db, 'users', mobile), { name, mobile }, { merge: true })
    return
  }
  const users = load<UserT[]>('dt_users', [])
  if (!users.some(x => x.mobile === mobile)) save('dt_users', [...users, { name, mobile }])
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

export async function signUpUser(phone: string, name: string, password: string, pin: string): Promise<User> {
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
    await setDoc(ref, { name, uid: cred.user.uid, pinHash, mustChangePin: false }, { merge: true })
  } else {
    await setDoc(ref, { name, mobile: phone, uid: cred.user.uid, pinHash, main: 0, drive: 0, holdMain: 0, holdDrive: 0, disabled: false, mustChangePin: false })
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
    const profile: UserDoc & { mobile: string } = { name: 'User', mobile: phone, uid, main: 0, drive: 0, holdMain: 0, holdDrive: 0, disabled: false }
    try {
      // Minimal rules-legal create (doc id = own phone, own uid, balances
      // omitted). Merge mode, so a doc the sign-up flow created in the
      // meantime — real name, PIN hash, balances — is never clobbered.
      await setDoc(ref, { mobile: phone, uid }, { merge: true })
    } catch { /* the sign-up flow creates the full profile; don't block login */ }
    return profile
  }
  return lsUserDoc(phone) ?? { name: 'User', main: 0, drive: 0, holdMain: 0, holdDrive: 0, disabled: false }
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
    lastLogin: data.lastLogin as { at: string; deviceId: string } | undefined,
  }
}

type LsBal = Bal & { holdMain?: number; holdDrive?: number }

function lsUserDoc(phone: string): UserDoc | null {
  const u = load<UserT[]>('dt_users', []).find(x => x.mobile === phone)
  const balances = load<Record<string, LsBal> | null>('dt_balances', null)
  const bal: LsBal | undefined = balances?.[phone] ?? (phone === DEMO_PHONE ? lsBalances()[phone] : undefined)
  if (!u && !bal) return null
  const pins = load<Record<string, string>>('dt_pins', {})
  return { name: u?.name ?? 'User', main: bal?.main ?? 0, drive: bal?.drive ?? 0, holdMain: bal?.holdMain ?? 0, holdDrive: bal?.holdDrive ?? 0, pinHash: pins[phone] }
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
// The Shop / Tally page's customer ledger lives in Firestore at
// users/{phone}/tally/{entryId}: { name, phone?, amount, kind, note?, at }.
// `amount` is always a positive magnitude; `kind` says whether it is money
// the customer owes ('Due') or money they paid back ('Payment'). The rules
// give the owner full CRUD over their own subcollection.
// localStorage ('dt_tally') remains as the instant cache and as the
// fallback-mode store; entries written by older app versions have no
// `kind` — their sign carried the meaning (due +, payment −) and
// normalizeTallyEntries converts them.
export type TallyEntry = { id: string; name: string; phone?: string; amount: number; kind: 'Due' | 'Payment'; note?: string; at: number }

export function normalizeTallyEntries(raw: unknown): TallyEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.map((e) => {
    const r = (e ?? {}) as Record<string, unknown>
    const signed = typeof r.amount === 'number' ? r.amount : 0
    const kind: 'Due' | 'Payment' = r.kind === 'Payment' || r.kind === 'Due' ? r.kind : (signed < 0 ? 'Payment' : 'Due')
    const idNum = typeof r.id === 'number' ? r.id : undefined
    return {
      id: r.id != null ? String(r.id) : String(Date.now()),
      name: typeof r.name === 'string' ? r.name : '',
      phone: typeof r.phone === 'string' && r.phone ? r.phone : undefined,
      amount: Math.abs(signed),
      kind,
      note: typeof r.note === 'string' && r.note ? r.note : undefined,
      at: typeof r.at === 'number' ? r.at : (idNum ?? Date.now()),
    }
  }).sort((a, b) => b.at - a.at)
}

function tallyDocData(e: TallyEntry): Record<string, unknown> {
  const d: Record<string, unknown> = { name: e.name, amount: e.amount, kind: e.kind, at: e.at }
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
    if (patch.name !== undefined) data.name = patch.name
    if (patch.phone !== undefined) data.phone = patch.phone
    if (patch.amount !== undefined) data.amount = patch.amount
    if (patch.kind !== undefined) data.kind = patch.kind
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
//   billers/{id}       { op, title, active, order }
//   payMethods/{slug}  { name, number, active, order }  (number = the receiving
//                        number users send money to; '' = not set yet)
//   banners/{id}       { text, bg, active, order }

export type OperatorItem = { slug: string; name: string; logoKey: string; active: boolean; order: number }
export type OfferItem = { id: number; op: string; title: string; price: number; discount: number; validity: string; category?: string; active: boolean; order: number }
export type BillerItem = { id: number; op: string; title: string; active: boolean; order: number }
export type PayMethodItem = { slug: string; name: string; number: string; active: boolean; order: number }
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
  { id: 1, op: 'GP', title: '30GB + 500 min Combo', price: 498, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 0 },
  { id: 2, op: 'Robi', title: '20GB Internet Pack', price: 299, discount: 0, validity: '28 days', category: 'Internet', active: true, order: 1 },
  { id: 3, op: 'Airtel', title: '15GB + 300 min', price: 348, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 2 },
  { id: 4, op: 'Banglalink', title: '40GB Mega Pack', price: 599, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 3 },
]
export const BUILTIN_DRIVE: OfferItem[] = [
  { id: 5, op: 'GP', title: 'Drive: 50GB Special', price: 648, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 0 },
  { id: 6, op: 'Robi', title: 'Drive: 25GB + 600 min', price: 448, discount: 0, validity: '30 days', category: 'Combo', active: true, order: 1 },
  { id: 7, op: 'Teletalk', title: '10GB Student Pack', price: 149, discount: 0, validity: '15 days', category: 'Internet', active: true, order: 2 },
  { id: 8, op: 'Skitto', title: 'Drive: 12GB Social', price: 199, discount: 0, validity: '30 days', category: 'Internet', active: true, order: 3 },
]
export const BUILTIN_BILLERS: BillerItem[] = [
  { id: 1, op: 'Electricity', title: 'Palli Bidyut Bill Pay', active: true, order: 0 },
  { id: 2, op: 'Gas', title: 'Titas Gas Bill Pay', active: true, order: 1 },
  { id: 3, op: 'Water', title: 'WASA Bill Pay', active: true, order: 2 },
  { id: 4, op: 'Internet', title: 'Broadband Bill Pay', active: true, order: 3 },
]
const PAYMETHOD_NAMES = ['Rocket Personal', 'Nagad Personal', 'Upay Personal', 'bKash Personal', 'bKash Agent', 'Nagad Agent', 'Rocket Agent', 'Bangla QR', 'Cellfin', 'bKash Manual', 'Islami Bank', 'DBBL']
export const BUILTIN_PAYMETHODS: PayMethodItem[] = PAYMETHOD_NAMES.map((name, i) => ({ slug: slugify(name), name, number: '', active: true, order: i }))
export const BUILTIN_BANNERS: BannerItem[] = [
  { id: 2, text: 'ড্রাইভ অফার চালু হয়েছে!', bg: '#14532d', active: true, order: 0 },
  { id: 3, text: 'Recharge 24/7 — Fast & Safe', bg: '#1e3a5f', active: true, order: 1 },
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
    (id, d) => ({ id: Number(id), op: (d.op as string) ?? '', title: (d.title as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
}
export function subscribePayMethods(cb: (items: PayMethodItem[]) => void, onErr: (e: Error) => void): () => void {
  return subscribeCatalog<PayMethodItem>('payMethods', BUILTIN_PAYMETHODS,
    (id, d) => ({ slug: id, name: (d.name as string) ?? id, number: (d.number as string) ?? '', active: d.active !== false, order: (d.order as number) ?? 0 }), cb, onErr)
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
    { col: 'offers', docs: BUILTIN_OFFERS.map(o => ({ id: String(o.id), data: { op: o.op, title: o.title, price: o.price, discount: o.discount ?? 0, validity: o.validity, category: o.category ?? '', active: o.active, order: o.order } })) },
    { col: 'drivePacks', docs: BUILTIN_DRIVE.map(o => ({ id: String(o.id), data: { op: o.op, title: o.title, price: o.price, discount: o.discount ?? 0, validity: o.validity, category: o.category ?? '', active: o.active, order: o.order } })) },
    { col: 'billers', docs: BUILTIN_BILLERS.map(b => ({ id: String(b.id), data: { op: b.op, title: b.title, active: b.active, order: b.order } })) },
    { col: 'payMethods', docs: BUILTIN_PAYMETHODS.map(p => ({ id: p.slug, data: { name: p.name, number: p.number, active: p.active, order: p.order } })) },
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
