import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PAYMENT_METHOD_LOGOS } from './paymentLogos'
import { APP_LOGO } from './appLogo'
import { playNotifChime, setSoundOn, soundOn } from './sound'

import { OPERATOR_LOGOS } from './operatorLogos'
import { BILLER_LOGOS } from './billerLogos'
import { ALL_QUICK_LINKS_ON, BUILTIN_BANNERS, BUILTIN_BILLERS, BUILTIN_DRIVE, BUILTIN_OFFERS, BUILTIN_OPERATORS, BUILTIN_PAYMETHODS, BUILTIN_PRODUCT_CATEGORIES, BUILTIN_PRODUCTS, EMPTY_SUPPORT, OFFER_CATEGORIES, QUICK_LINK_DEFS, addCustomer, addTallyEntry, createComplaint, createHeldRequest, createRequest, deleteCustomer, deleteTallyEntry, effectiveCategory, ensureCatalogSeed, ensureUserProfile, holdSourceFor, INSUFFICIENT_BALANCE_MSG, getDeviceId, getUserDoc, isDeviceTrusted, migrateKhata, migrateLegacyTally, normalizeCustomers, normalizeTallyEntries, productPrice, registerUser as dbRegisterUser, setBalance, setPin as dbSetPin, setShopName as dbSetShopName, signInUser, signOutUser, signUpUser, subscribeAdjustmentsFor, subscribeBanners, subscribeBillers, subscribeCustomers, subscribeDrivePacks, subscribeLevelShop, subscribeNotices, subscribeOffers, subscribeOperators, subscribePayMethods, subscribeProductCategories, subscribeProducts, subscribeQuickLinks, subscribeRequestsFor, subscribeSupport, subscribeTally, subscribeUserDoc, trustDevice, updateCustomer, updateTallyEntry, verifyPin, EMPTY_LEVEL_SHOP, type Adj, type BannerItem, type BillerItem, type KhataCustomer, type LevelShopConfig, type OfferItem, type OperatorItem, type PayMethodItem, type ProductCategoryItem, type ProductItem, type QuickLinkId, type QuickLinksState, type SupportContacts, type TallyEntry, type UserDoc } from './dbLayer'
import { detectOperatorLabel, normalizeMobile, validateTargetNumber } from './operatorPrefixes'
import { onAuthStateChanged } from 'firebase/auth'
import { auth } from './firebase'
import { isFirebaseReady } from './firebase'

const DB_ERROR_MSG = 'Database-এর সাথে সংযোগে সমস্যা হচ্ছে — internet check করে আবার চেষ্টা করুন।'
function DbBanner(){ return <div className="sticky top-0 z-[60] bg-red-600 text-white text-[13px] font-semibold px-4 py-2.5 leading-snug flex items-center justify-center gap-3"><span className="text-center">{DB_ERROR_MSG}</span><button onClick={()=>window.location.reload()} className="underline font-bold shrink-0 whitespace-nowrap">আবার চেষ্টা করুন</button></div> }

const G = '#00b517'
const DEMO_PHONE = '01646464646'
type Bal = { main: number; drive: number; holdMain: number; holdDrive: number }
const availMain = (b: Bal) => b.main - (b.holdMain ?? 0)
const availDrive = (b: Bal) => b.drive - (b.holdDrive ?? 0)
/** Shown on every spending confirm screen: the amount is held right away
 *  and returns to the balance if the request is rejected. */
type ReqStatus = 'Pending' | 'Success' | 'Rejected'
type Hist = { id: number; type: string; title: string; detail: string; amount: number; date: string; status?: ReqStatus; local?: boolean; adj?: boolean; target?: string; operator?: string }
type Offer = { id: number; op: string; title: string; price: number; discount: number; validity: string; category?: string; kind: string }
type Req = { id: number; type: string; userPhone: string; title: string; detail: string; amount: number; kind: 'main' | 'drive'; credit?: boolean; held?: boolean; holdSource?: 'main' | 'drive'; target?: string; operator?: string; method?: string; sender?: string; trxid?: string; trxId?: string; senderNumber?: string; methodName?: string; account?: string; billMonth?: string; meterType?: string; smsNumber?: string; note?: string; reason?: string; status: ReqStatus; date: string; ts: number; level?: number }
type NoticeT = { id: number; title: string; text: string; date: string }
type UserT = { name: string; mobile: string }
type Stage = 'boot' | 'login' | 'devicePin' | 'changePin' | 'app'

const toOffer = (o: OfferItem, kind: string): Offer => ({ id: o.id, op: o.op, title: o.title, price: o.price, discount: o.discount ?? 0, validity: o.validity, category: o.category, kind })

/** What the user actually pays for an offer: price minus discount, never below 0. */
const effPrice = (o: { price: number; discount?: number }) => Math.max(0, o.price - (o.discount ?? 0))

/** Billpay month label: '2026-12' → 'ডিসেম্বর ২০২৬' (Bangla month name +
 *  Bangla-digit year; BN_MONTHS / bnNum are defined with the Khata
 *  section below and only read at render time). The stored billMonth
 *  stays 'YYYY-MM'. */
function bnMonthLabel(v: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(v.trim())
  if (!m) return v
  const name = BN_MONTHS[Number(m[2]) - 1]
  return name ? `${name} ${bnNum(m[1])}` : v
}
/** The last 12 months (current first) as selector options. */
function recentMonths(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = []
  const now = new Date()
  for (let i = 0; i < 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    out.push({ value: v, label: bnMonthLabel(v) })
  }
  return out
}

/** Notification feed entry: a finished request's outcome, or an admin
 *  notice shown as an announcement. Derived entirely from data the app
 *  already loads (own requests + notices) — no separate collection. */
type NotifEntry = { key:string; ts:number; kind:'success'|'rejected'|'notice'|'adjustment'; pos?:boolean; title:string; detail?:string; when:string }
/** "x min ago"-style relative time for the notification feed; older
 *  entries fall back to the stored date string. */
function relTime(ts:number, fallback:string): string {
  if(!ts) return fallback
  const diff = Date.now() - ts
  if(diff < 60_000) return 'এখনই'
  const mins = Math.floor(diff / 60_000)
  if(mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if(hrs < 24) return `${hrs} h ago`
  const days = Math.floor(hrs / 24)
  if(days < 7) return `${days} d ago`
  return fallback
}

/** Best numeric timestamp for a request: the stored epoch `ts` when
 *  present; legacy docs without one fall back to the request id (the
 *  Date.now() number the doc was created with), then to parsing the
 *  stored en-GB date string ("04/12/2026, 15:41:59"). 0 if none parse. */
function reqTimeOf(r: Req): number {
  if (r.ts && r.ts > 0) return r.ts
  if (r.id > 1_000_000_000_000) return r.id
  const m = /^(\d{2})\/(\d{2})\/(\d{4})(?:,?\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec((r.date || '').trim())
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)).getTime()
  return 0
}

function load<T>(k:string, d:T):T { try{ const v=localStorage.getItem(k); return v?JSON.parse(v):d }catch{ return d } }
function save(k:string, v:unknown){ localStorage.setItem(k, JSON.stringify(v)) }
const nowStr = () => new Date().toLocaleString('en-GB')

const I = ({d, size=22, color=G}:{d:string;size?:number;color?:string}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d}/></svg>)
const P = {
  phone:'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z',
  lock:'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
  search:'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3',
  bell:'M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9 M13.7 21a2 2 0 0 1-3.4 0',
  eye:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff:'M17.94 17.94A10.6 10.6 0 0 1 12 19c-6.5 0-10-7-10-7a17.6 17.6 0 0 1 4.06-4.94M9.9 4.24A9.5 9.5 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.16 3.19M14.12 14.12A3 3 0 1 1 9.88 9.88 M2 2l20 20',
  wallet:'M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-2.4a2 2 0 0 0-1.4.6l-1.85 1.23A2 2 0 0 1 14.24 16H19a2 2 0 0 1 2 2v1a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5 M21 12h-4a2 2 0 1 0 0 4h4',
  pkg:'M11 21.7a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z M12 22V12 M3.3 7 12 12l8.7-5',
  home:'M3 10.5 12 3l9 7.5 M5 9.5V21h14V9.5',
  cart:'M3 3h2l2.4 12.4A2 2 0 0 0 9.4 17h8.9a2 2 0 0 0 2-1.6L22 7H6 M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2z M20 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  book:'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5v13z M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  menu:'M4 6h16 M4 12h16 M4 18h16',
  back:'M19 12H5 M12 19l-7-7 7-7',
  check:'M20 6 9 17l-5-5',
  headset:'M4 13a8 8 0 0 1 16 0 M2 13h2v6H2z M20 13h2v6h-2z M20 19a4 4 0 0 1-4 3h-2',
  send:'M22 2 11 13 M22 2l-7 20-4-9-9-4 20-7z',
  refresh:'M21 12a9 9 0 1 1-2.6-6.3 M21 3v6h-6',
  user:'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  smartphone:'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M12 18h.01',
  shield:'M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10z M9 11.5l2 2 4-4.5',
  key:'M2 15.5a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0 M11.4 11.6 21 2 M15.5 7.5l3 3L22 7l-3-3',
  logout:'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  gift:'M20 12v10H4V12 M2 7h20v5H2z M12 22V7 M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z',
  gem:'M6 3h12l4 6-10 12L2 9z M2 9h20 M12 21L8.5 9 10.5 3 M12 21l3.5-12L13.5 3',
  share:'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8 M16 6l-4-4-4 4 M12 2v13',
  message:'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8z M12 8v4 M12 16h.01',
  file:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M9 13h6 M9 17h6',
  x:'M18 6 6 18 M6 6l12 12',
  plus:'M12 5v14 M5 12h14',
  clock:'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2',
  hash:'M4 9h16 M4 15h16 M10 3 8 21 M16 3l-2 18',
  calendar:'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M3 10h18 M16 2v4 M8 2v4',
  zap:'M13 2 3 14h7l-1 8 10-12h-7l1-8z',
  edit:'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z M15 5l4 4',
  dots:'M12 5h.01 M12 12h.01 M12 19h.01',
  trash:'M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M10 11v6 M14 11v6',
  download:'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  pin:'M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  chevR:'M9 18l6-6-6-6',
  notes:'M4 6h16 M4 12h16 M4 18h10',
}
function Logo({size=64}:{size?:number}){ return <div style={{width:size,height:size,borderRadius:'50%',background:'#fff',border:'3px solid #7dd3fc',flexShrink:0,overflow:'hidden'}}><img src={APP_LOGO} alt="DreamsTelecom" style={{width:'100%',height:'100%',objectFit:'cover',display:'block'}}/></div> }
/** One lifted + green-ring look for every pointer state of a circular
 *  tile, so touch users (no mouse hover on phones) get the same glow:
 *  hover (desktop), :active while a finger/mouse presses, and
 *  :focus-visible / :focus-within so a tapped tile STAYS highlighted —
 *  a tapped button keeps focus on mobile until the user taps elsewhere.
 *  The ring doubles as the visible focus indicator (see index.css). */
const CIRCLE_STATE = 'group-hover:ring-2 group-hover:ring-[#00b517] group-hover:shadow-[0_10px_22px_rgba(0,181,23,0.30)] group-hover:-translate-y-1 group-hover:scale-105 group-active:ring-2 group-active:ring-[#00b517] group-active:shadow-[0_10px_22px_rgba(0,181,23,0.30)] group-active:-translate-y-1 group-active:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-[#00b517] group-focus-visible:shadow-[0_10px_22px_rgba(0,181,23,0.30)] group-focus-visible:-translate-y-1 group-focus-visible:scale-105 group-focus-within:ring-2 group-focus-within:ring-[#00b517] group-focus-within:shadow-[0_10px_22px_rgba(0,181,23,0.30)] group-focus-within:-translate-y-1 group-focus-within:scale-105'
/** Shared circular-badge language (payment methods, operator grids,
 *  quick links, offer choosers, billpay, helpline, drawer): a white
 *  circle with a soft shadow and hairline border holding a centred
 *  logo/icon. The parent tile needs the `group` class. */
function CircleBadge({size=56, children}:{size?:number; children:ReactNode}){
  return <span className={`dt-circle rounded-full bg-white shadow-md border border-gray-200 flex items-center justify-center overflow-hidden shrink-0 transition-all duration-200 ${CIRCLE_STATE}`} style={{width:size, height:size}}>{children}</span>
}
/** Same state motion for coloured fallback circles (operator initials)
 *  that can't use the white CircleBadge. */
const CIRCLE_FX = `dt-circle shadow-md transition-all duration-200 ${CIRCLE_STATE}`
function Head({title, back, right}:{title:string; back:()=>void; right?:ReactNode}){ return <div className="flex items-center gap-3 px-4 py-3 bg-white sticky top-0 z-20 shadow-sm"><button onClick={back} aria-label="Back"><I d={P.back} color="#333"/></button><h1 className="text-lg font-bold text-[#1e3a5f]">{title}</h1>{right && <div className="ml-auto flex items-center">{right}</div>}</div> }
/** Pull-to-refresh around the signed-in app. The app scrolls the window,
 *  so this listens to the wrapper's touch stream with native listeners
 *  (touchmove is non-passive so a genuine pull can be claimed before the
 *  browser scrolls/rubber-bands). A pull only engages when the page is
 *  already at the very top AND the gesture is clearly vertical — a
 *  horizontal swipe (banner carousel, chip rows) cancels the gesture —
 *  and releasing past the threshold fires the same refresh as the
 *  History ↻ button. Only the indicator pill moves; page content is
 *  never transformed, so fixed nav/modals are unaffected. Disabled
 *  while the drawer or a modal is open. */
function PullToRefresh({enabled, refreshing, onRefresh, children}:{enabled:boolean; refreshing:boolean; onRefresh:()=>void; children:ReactNode}){
  const THRESHOLD = 70
  const [pull, setPull] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const pullRef = useRef(0)
  const gesture = useRef<{x:number; y:number; mode:'idle'|'maybe'|'pulling'|'dead'}>({x:0, y:0, mode:'idle'})
  const enabledRef = useRef(enabled); enabledRef.current = enabled
  const refreshingRef = useRef(refreshing); refreshingRef.current = refreshing
  const onRefreshRef = useRef(onRefresh); onRefreshRef.current = onRefresh
  const applyPull = (v:number)=>{ pullRef.current = v; setPull(v) }
  // Once a refresh finishes, tuck the indicator away.
  useEffect(()=>{ if(!refreshing && pullRef.current>0) applyPull(0) },[refreshing])
  useEffect(()=>{
    const el = wrapRef.current
    if(!el) return
    const start = (e:TouchEvent)=>{
      if(!enabledRef.current || refreshingRef.current || window.scrollY>0){ gesture.current.mode='dead'; return }
      const t = e.touches[0]; gesture.current = { x:t.clientX, y:t.clientY, mode:'maybe' }
    }
    const move = (e:TouchEvent)=>{
      const s = gesture.current
      if(s.mode!=='maybe' && s.mode!=='pulling') return
      if(window.scrollY>0){ if(s.mode==='pulling') applyPull(0); s.mode='dead'; return }
      const t = e.touches[0]
      const dy = t.clientY - s.y, dx = t.clientX - s.x
      if(s.mode==='maybe'){
        if(dy>10 && dy>Math.abs(dx)*1.6) s.mode='pulling'
        else if(Math.abs(dx)>10 || dy<-10){ s.mode='dead'; return }
        else return
      }
      if(dy<=0){ applyPull(0); return }
      e.preventDefault()
      applyPull(Math.min(dy*0.45, 110))
    }
    const end = ()=>{
      const s = gesture.current
      if(s.mode==='pulling'){ if(pullRef.current>=THRESHOLD) onRefreshRef.current(); else applyPull(0) }
      s.mode = 'idle'
    }
    el.addEventListener('touchstart', start, { passive:true })
    el.addEventListener('touchmove', move, { passive:false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    return ()=>{ el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end) }
  },[])
  const show = pull>0 || refreshing
  const ready = pull>=THRESHOLD
  return <div ref={wrapRef}>
    {show && <div className="fixed left-1/2 top-0 z-[65] pointer-events-none" style={{ transform:`translate(-50%, ${refreshing ? 14 : pull-54}px)`, opacity: refreshing ? 1 : Math.min(1, pull/40), transition: refreshing ? 'transform .25s ease, opacity .25s ease' : 'none' }}>
      <div className="flex items-center gap-2 bg-gray-900/95 text-white text-[13px] font-semibold pl-3 pr-4 py-2 rounded-full shadow-lg whitespace-nowrap">
        <span className={refreshing ? 'animate-spin inline-flex' : 'inline-flex'} style={!refreshing ? { transform:`rotate(${Math.min(pull/THRESHOLD,1)*180}deg)`, transition:'transform .15s ease' } : undefined}><I d={P.refresh} size={16} color="#fff"/></span>
        <span>{refreshing ? 'Refresh হচ্ছে…' : ready ? 'Refresh করতে ছাড়ুন' : 'Refresh করতে টানুন'}</span>
      </div>
    </div>}
    {children}
  </div>
}
function Toast({msg}:{msg:string}){ if(!msg) return null; return <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-50 bg-black/85 text-white text-sm px-4 py-2.5 rounded-full max-w-[90%] text-center">{msg}</div> }
function StatusChip({s}:{s:ReqStatus}){ const c = s==='Pending' ? 'bg-orange-100 text-orange-600' : s==='Success' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-600'; return <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full ${c}`}>{s}</span> }
/** Chip for admin balance-adjustment entries in History: adjustments are
 *  not requests, so instead of a status they carry the same Add/Deduct
 *  chip Dreams Desk's History uses. */
function AdjChip({amount}:{amount:number}){ const add = amount>=0; return <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full ring-1 ring-inset ${add ? 'bg-green-100 text-green-700 ring-green-600/20' : 'bg-red-100 text-red-600 ring-red-600/20'}`}>{add ? 'Add' : 'Deduct'}</span> }
/** Round "+" button beside a target-number field: opens the phone's contact
 *  picker (Contact Picker API) and fills the picked number in, normalised
 *  to the local 01… form. Where the API does not exist (desktop, iOS
 *  Safari…) it calls `unavailable` so the caller can show the Bangla
 *  fallback message; a cancelled picker stays silent. */
function ContactButton({apply, unavailable}:{apply:(n:string)=>void; unavailable:()=>void}){
  const pick = async ()=>{
    const nav = navigator as unknown as { contacts?: { select:(props:string[], opts?:{multiple?:boolean})=>Promise<{tel?:string[]}[]> } }
    if(!nav.contacts || typeof nav.contacts.select!=='function'){ unavailable(); return }
    try{
      const res = await nav.contacts.select(['tel'], { multiple:false })
      const tel = res && res[0] && res[0].tel && res[0].tel[0]
      if(tel) apply(normalizeMobile(tel))
    }catch{ /* user closed the picker — stay silent */ }
  }
  return <button type="button" onClick={pick} aria-label="Contacts থেকে নম্বর নিন" style={{background:G}} className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center shadow active:scale-95"><I d={P.plus} size={22} color="#fff"/></button>
}

export default function App(){
  const [session, setSession] = useState<string|null>(()=>load('dt_session', null))
  const [stage, setStage] = useState<Stage>(()=> isFirebaseReady ? 'boot' : (load('dt_session', null) ? 'app' : 'login'))
  const [userDoc, setUserDoc] = useState<UserDoc|null>(null)
  const [authError, setAuthError] = useState('')
  const [deviceAttempts, setDeviceAttempts] = useState(0)
  const [pinGate, setPinGate] = useState<{desc:string; run:()=>void}|null>(null)
  const [pinGateValue, setPinGateValue] = useState('')
  const [pinGateError, setPinGateError] = useState('')
  const [pinGateBusy, setPinGateBusy] = useState(false)
  const [numGate, setNumGate] = useState<{offer:Offer; type:'Regular Offer'|'Drive'; kind:'main'|'drive'}|null>(null)
  const [numGateValue, setNumGateValue] = useState('')
  const [numGateError, setNumGateError] = useState('')
  const [authView, setAuthView] = useState<'login'|'signup'|'forgot'|'helpline'>('login')
  const [route, setRoute] = useState<string>('home')
  const [tab, setTab] = useState('home')
  const [balances, setBalances] = useState<Record<string,Bal>>({})
  const [hist, setHist] = useState<Hist[]>(()=>load('dt_history', []))
  const [requests, setRequests] = useState<Req[]>([])
  const [notices, setNotices] = useState<NoticeT[]>([])
  const [adjustments, setAdjustments] = useState<Adj[]>([])
  const [shop, setShop] = useState(()=>load('dt_shop',''))
  const [tally, setTally] = useState<TallyEntry[]>(()=>normalizeTallyEntries(load('dt_tally',[])))
  const [customers, setCustomers] = useState<KhataCustomer[]>(()=>normalizeCustomers(load('dt_customers',[])))
  const [contacts, setContacts] = useState<UserT[]>(()=>load('dt_contacts', []))
  const [operators, setOperators] = useState<OperatorItem[]>(BUILTIN_OPERATORS)
  const [regOffers, setRegOffers] = useState<OfferItem[]>(BUILTIN_OFFERS)
  const [driveOffers, setDriveOffers] = useState<OfferItem[]>(BUILTIN_DRIVE)
  const [billers, setBillers] = useState<BillerItem[]>(BUILTIN_BILLERS)
  const [payMethods, setPayMethods] = useState<PayMethodItem[]>(BUILTIN_PAYMETHODS)
  const [banners, setBanners] = useState<BannerItem[]>(BUILTIN_BANNERS)
  const [products, setProducts] = useState<ProductItem[]>(BUILTIN_PRODUCTS)
  const [productCategories, setProductCategories] = useState<ProductCategoryItem[]>(BUILTIN_PRODUCT_CATEGORIES)
  const [support, setSupport] = useState<SupportContacts>({ ...EMPTY_SUPPORT })
  // Home Quick Links On/Off (Dreams Desk → Manage). Starts all-ON and the
  // subscription only ever hides a link the admin explicitly turned off;
  // a failed feed leaves the last state (all visible) — see softErr.
  const [quickLinks, setQuickLinks] = useState<QuickLinksState>({ ...ALL_QUICK_LINKS_ON })
  // Level Shop config (config/commission): rates/prices/benefits per
  // level, maintained by the admin. All-zero default until it streams in.
  const [levelConfig, setLevelConfig] = useState<LevelShopConfig>(EMPTY_LEVEL_SHOP)
  const [dbError, setDbError] = useState('')
  // U1 isolation: the DB banner is a WARNING driven only by the two core
  // feeds — the user's own requests and their own user doc. coreFeedFailures
  // tracks which core feeds are currently failing; a feed's next healthy
  // snapshot removes its mark, and the banner clears once no core feed is
  // failing. The banner never blocks submits (submit paths attempt their
  // own write and surface that write's own result). Every other
  // subscription — notices, catalogue, support, tally — fails in isolation
  // via softErr: logged only, its section keeps its last/builtin state.
  const coreFeedFailures = useRef(new Set<string>())
  const coreFeedErr = (feed: string) => (e: Error) => { console.error(e); coreFeedFailures.current.add(feed); setDbError(DB_ERROR_MSG) }
  const coreFeedOk = (feed: string) => { if (coreFeedFailures.current.delete(feed) && coreFeedFailures.current.size === 0) setDbError('') }
  const softErr = (feature: string) => (e: Error) => { console.error(`[${feature}] subscription error (isolated)`, e) }
  const [showMain, setShowMain] = useState(false)
  const [showDrive, setShowDrive] = useState(false)
  const [toast, setToast] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [detail, setDetail] = useState('')
  const [payMethodItem, setPayMethodItem] = useState<PayMethodItem|null>(null)
  const [topupSeed, setTopupSeed] = useState<{num:string; amt:string; nonce:number}>({ num:'', amt:'20', nonce:0 })
  const [contactPick, setContactPick] = useState<{apply:(n:string)=>void}|null>(null)
  const shopSynced = useRef(false)
  // First-snapshot flags for the requests/notices feeds — the
  // notification-sound effect uses them to tell "initial load" (stay
  // silent) apart from "something new arrived" (chime).
  const feedReqReady = useRef(false)
  const feedNoticeReady = useRef(false)
  const feedAdjReady = useRef(false)
  const [driveOp, setDriveOp] = useState<string|null>(null)
  const [regOp, setRegOp] = useState<string|null>(null)
  const [query, setQuery] = useState('')
  const say = (m:string)=>{ setToast(m); setTimeout(()=>setToast(''),2600) }
  const phone = session || DEMO_PHONE
  const bal: Bal = balances[phone] ?? { main: 0, drive: 0, holdMain: 0, holdDrive: 0 }

  // ── Manual refresh (History ↻ button + pull-to-refresh) ─────────────
  // Bumping refreshKey re-runs the data-subscription effects below: their
  // cleanups unsubscribe every Firestore listener and the effects then
  // re-subscribe, so fresh snapshots genuinely land (no page reload, no
  // fake spinner). The spinner stops when the first fresh requests
  // snapshot of the new generation arrives — with a ~600ms minimum so
  // the feedback is visible — and a hard stop guarantees it can never
  // spin forever (e.g. offline). Repeated taps while one is running are
  // ignored, so listeners can never stack up.
  const [refreshKey, setRefreshKey] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const refreshGen = useRef(0)
  const refreshStartedAt = useRef(0)
  const refreshBusy = useRef(false)
  const refreshTimers = useRef<number[]>([])
  const refreshToastArmed = useRef(false)
  const stopRefreshing = ()=>{
    refreshBusy.current = false
    refreshTimers.current.forEach(t=>window.clearTimeout(t)); refreshTimers.current = []
    setRefreshing(false)
  }
  const noteRefreshSnapshot = (gen:number)=>{
    if(gen!==refreshGen.current || !refreshBusy.current) return
    const wait = 600 - (Date.now() - refreshStartedAt.current)
    if(wait<=0) stopRefreshing()
    else refreshTimers.current.push(window.setTimeout(()=>{ if(gen===refreshGen.current) stopRefreshing() }, wait))
  }
  const doRefresh = ()=>{
    if(stage!=='app' || refreshBusy.current) return
    refreshBusy.current = true
    refreshGen.current += 1
    refreshStartedAt.current = Date.now()
    refreshToastArmed.current = true
    setRefreshing(true)
    setRefreshKey(k=>k+1)
    refreshTimers.current.push(window.setTimeout(()=>{ if(refreshBusy.current) stopRefreshing() }, 3000))
  }
  useEffect(()=>{
    if(!refreshing && refreshToastArmed.current){ refreshToastArmed.current = false; say('Refresh হয়েছে') }
  },[refreshing])

  useEffect(()=>save('dt_history',hist),[hist])
  useEffect(()=>save('dt_shop',shop),[shop]); useEffect(()=>save('dt_tally',tally),[tally]); useEffect(()=>save('dt_customers',customers),[customers])
  useEffect(()=>save('dt_contacts',contacts),[contacts])

  // Firebase auth stage machine: boot -> login | devicePin | changePin | app
  useEffect(()=>{
    if(!isFirebaseReady) return
    if(!auth){ setStage('login'); return }
    const unsub = onAuthStateChanged(auth, async (user)=>{
      if(!user){ setSession(null); setUserDoc(null); setStage('login'); return }
      const ph = (user.email ?? '').split('@')[0]
      if(!ph){ setStage('login'); return }
      save('dt_session', ph); setSession(ph)
      try{
        const profile = await ensureUserProfile(ph, user.uid)
        setUserDoc(profile)
        setBalances(prev=>({ ...prev, [ph]: { main: profile.main, drive: profile.drive, holdMain: profile.holdMain ?? 0, holdDrive: profile.holdDrive ?? 0 } }))
        if(profile.disabled){
          await signOutUser(); localStorage.removeItem('dt_session'); setSession(null); setUserDoc(null)
          setAuthError('আপনার account টি বন্ধ করা হয়েছে। সাহায্যের জন্য Helpline-এ যোগাযোগ করুন।')
          setStage('login'); setAuthView('login'); return
        }
        const deviceId = getDeviceId()
        const trusted = await isDeviceTrusted(ph, deviceId)
        if(!trusted){
          if(!profile.pinHash){ setStage('changePin') } else { setDeviceAttempts(0); setStage('devicePin') }
          return
        }
        if(profile.mustChangePin || !profile.pinHash){ setStage('changePin'); return }
        try{ await trustDevice(ph, deviceId) }catch(e){ console.error(e) }
        setStage('app')
      }catch(e){ console.error(e); setStage('login') } // pre-login failures must NEVER raise the global DB banner — it is for post-login listener failures only
    })
    return ()=>unsub()
  },[])

  // The DB banner belongs to the signed-in app only: every entry into the
  // app stage starts with a clean slate, and a genuine post-login listener
  // failure (the subscriptions below) is what sets it again.
  useEffect(()=>{ if(stage==='app'){ coreFeedFailures.current.clear(); setDbError('') } },[stage])

  // Data subscriptions only run once the app stage is reached, so catalogue,
  // notices and the scoped requests feed never fire before sign-in.
  useEffect(()=>{
    if(stage!=='app') return
    feedReqReady.current = false
    feedNoticeReady.current = false
    feedAdjReady.current = false
    // A manual refresh re-runs this effect (refreshKey): the first fresh
    // requests snapshot — or its error — ends the refresh spinner.
    const gen = refreshGen.current
    // The requests feed is CORE: its failure raises the warning banner
    // (coreFeedErr), and its next healthy snapshot clears its failure
    // mark (coreFeedOk). It never blocks submits.
    const onReqErr = (e:Error)=>{ coreFeedErr('requests')(e); noteRefreshSnapshot(gen) }
    const un1 = subscribeRequestsFor(phone, (list)=>{ feedReqReady.current = true; coreFeedOk('requests'); setRequests(list); noteRefreshSnapshot(gen) }, onReqErr)
    // Everything below is NON-core: an error degrades only its own
    // feature (the section keeps its last/builtin state) — see softErr.
    const un2 = subscribeNotices((list)=>{ feedNoticeReady.current = true; setNotices(list) }, softErr('notices'))
    const keep = <T,>(set: (v: T[]) => void) => (list: T[]) => { if (list.length) set(list) }
    const un4 = subscribeOperators(keep(setOperators), softErr('operators'))
    const un5 = subscribeOffers(keep(setRegOffers), softErr('offers'))
    const un6 = subscribeDrivePacks(keep(setDriveOffers), softErr('drivePacks'))
    const un7 = subscribeBillers(keep(setBillers), softErr('billers'))
    const un8 = subscribePayMethods(keep(setPayMethods), softErr('payMethods'))
    const un9 = subscribeBanners(keep(setBanners), softErr('banners'))
    const un10 = subscribeSupport(setSupport, softErr('support'))
    // Shop tally: one-time migration of any pre-sync local entries, then
    // the live subcollection feed. An empty delivery never wipes the
    // local cache view (adds/deletes update state optimistically anyway).
    // Catalogue top-up: adds any built-in items the live catalogue is
    // missing (never overwrites staff edits). Fire-and-forget — if this
    // signed-in user may not write the catalogue, the staff app performs
    // the same top-up with staff rights on its start.
    void ensureCatalogSeed().catch(e => console.error('Catalogue top-up failed', e))
    void migrateLegacyTally(phone)
    // Khata migration: link pre-customer tally entries to customers by
    // name (one-time, idempotent — see dbLayer.migrateKhata). Runs
    // before the feeds below subscribe; in Firebase mode the live
    // subscriptions echo the migrated data when it lands.
    void migrateKhata(phone)
    const un11 = subscribeTally(phone, (list)=>{ if(list.length) setTally(list) }, softErr('tally'))
    // Khata customers: NON-core like the tally — a failure (e.g. rules
    // not yet republished for the customers subcollection) degrades
    // only this feed via softErr; the page still shows legacy entries
    // grouped by name, so nothing is ever hidden.
    const un14 = subscribeCustomers(phone, setCustomers, softErr('customers'))
    // Own admin balance adjustments: NON-core like the tally — a failure
    // (e.g. rules not yet republished) degrades only this feed via softErr
    // and can never block or banner anything else (U1 isolation pattern).
    const un12 = subscribeAdjustmentsFor(phone, (list)=>{ feedAdjReady.current = true; setAdjustments(list) }, (e)=>{ feedAdjReady.current = true; softErr('adjustments')(e) })
    // Quick Links settings ride the config/support doc: NON-core, so a
    // failure just leaves every link visible (the all-ON default state).
    const un13 = subscribeQuickLinks(setQuickLinks, softErr('quickLinks'))
    // Shop catalogue (products + categories): NON-core like the rest of
    // the catalogue — a failure leaves the built-in samples in place.
    const un15 = subscribeProducts(keep(setProducts), softErr('products'))
    const un16 = subscribeProductCategories(keep(setProductCategories), softErr('productCategories'))
    // Level Shop config: NON-core like the catalogue — a failure (e.g.
    // rules not yet republished for config/commission) just leaves the
    // all-zero defaults, so the shop shows levels as unavailable.
    const un17 = subscribeLevelShop(setLevelConfig, softErr('levelShop'))
    return ()=>{ un1(); un2(); un4(); un5(); un6(); un7(); un8(); un9(); un10(); un11(); un12(); un13(); un14(); un15(); un16(); un17() }
  },[stage, phone, refreshKey])
  useEffect(()=>{
    if(stage!=='app' || !session) return
    // The own user doc is the other CORE feed: failure raises the warning
    // banner; every delivered snapshot (even a null doc) marks it healthy.
    return subscribeUserDoc(phone, u=>{ coreFeedOk('userDoc'); if(u){ setUserDoc(u); setBalances(prev=>({ ...prev, [phone]: { main: u.main, drive: u.drive, holdMain: u.holdMain ?? 0, holdDrive: u.holdDrive ?? 0 } })) } }, coreFeedErr('userDoc'))
  },[stage, session, phone, refreshKey])

  // The profile's shopName (Firestore) is the durable copy of the shop
  // name: adopt it once when it first arrives; after that, local edits
  // in this session win (and are written back by handleShopName).
  useEffect(()=>{
    if(!shopSynced.current && userDoc?.shopName){ shopSynced.current = true; setShop(userDoc.shopName) }
  },[userDoc])

  const addHist = (type:string,title:string,detail:string,amount:number)=> setHist(h=>[{id:Date.now(),type,title,detail,amount,date:nowStr(),status:'Success' as ReqStatus},...h])
  const go = (r:string, t?:string)=>{ if(r==='drive') setDriveOp(null); if(r==='offers') setRegOp(null); if(r==='topup') setTopupSeed({ num:'', amt:'20', nonce:Date.now() }); setRoute(r); if(t) setTab(t); setDrawer(false); window.scrollTo(0,0) }
  const logout = async ()=>{ if(isFirebaseReady){ await signOutUser() } localStorage.removeItem('dt_session'); setSession(null); setUserDoc(null); coreFeedFailures.current.clear(); setDbError(''); setAuthView('login'); setStage('login') }
  const addContact = (u:UserT)=>{ setContacts(c=> c.some(x=>x.mobile===u.mobile)? c : [...c, u]) }

  // ── Shop name + tally (Firestore-synced; state updates are optimistic
  // and the subscription echoes the same data back) ──────────────────────
  const handleShopName = (s:string)=>{
    setShop(s)
    if(s){ void dbSetShopName(phone, s).catch(e=>console.error(e)); say('দোকানের নাম সেভ হয়েছে') }
  }
  const addTally = (draft: Omit<TallyEntry,'id'|'at'>)=>{
    const e: TallyEntry = { ...draft, id: String(Date.now()), at: Date.now() }
    setTally(prev=>[e, ...prev])
    void addTallyEntry(phone, e).catch(err=>console.error(err))
  }
  const editTally = (id:string, patch: Partial<TallyEntry>)=>{
    setTally(prev=>prev.map(t=> t.id===id ? { ...t, ...patch } : t))
    void updateTallyEntry(phone, id, patch).catch(err=>console.error(err))
  }
  const removeTally = (id:string)=>{
    setTally(prev=>prev.filter(t=>t.id!==id))
    void deleteTallyEntry(phone, id).catch(err=>console.error(err))
  }
  // ── Khata customers (Firestore-synced, optimistic like the tally) ──
  const addCustomerH = (draft:{ name:string; phone?:string; address?:string }): KhataCustomer=>{
    const now = Date.now()
    const c: KhataCustomer = { id: String(now), name: draft.name, phone: draft.phone, address: draft.address, createdAt: now, updatedAt: now }
    setCustomers(prev=>[c, ...prev])
    void addCustomer(phone, c).catch(err=>console.error(err))
    return c
  }
  const editCustomerH = (id:string, patch: Partial<KhataCustomer>)=>{
    setCustomers(prev=>prev.map(c=> c.id===id ? { ...c, ...patch, updatedAt: Date.now() } : c))
    void updateCustomer(phone, id, patch).catch(err=>console.error(err))
  }
  const removeCustomerH = (id:string)=>{
    const doomed = tally.filter(t=>t.customerId===id)
    setCustomers(prev=>prev.filter(c=>c.id!==id))
    setTally(prev=>prev.filter(t=>t.customerId!==id))
    void deleteCustomer(phone, id).catch(err=>console.error(err))
    doomed.forEach(t=> void deleteTallyEntry(phone, t.id).catch(err=>console.error(err)))
  }
  /** Turns a legacy by-name entry group into a real customer: creates
   *  the customer and stamps its id onto the group's entries. */
  const materializeCustomer = async (name:string, phoneNum:string|undefined, entryIds:string[]): Promise<string>=>{
    const c = addCustomerH({ name, phone: phoneNum })
    entryIds.forEach(id=> editTally(id, { customerId: c.id }))
    return c.id
  }

  // ── Topup entry points (saved contact, repeat recharge): the number is
  // seeded and Topup auto-detects the operator from its prefix — no
  // operator is chosen or forced anywhere in the recharge flow. (Sets the
  // route directly because go('topup') resets the seed for fresh entries.)
  const openTopupFor = (num:string, amt?:number)=>{
    setTopupSeed({ num: normalizeMobile(num), amt: amt ? String(amt) : '20', nonce: Date.now() })
    setRoute('topup'); setDrawer(false); window.scrollTo(0,0)
  }
  const buyFromSearch = (o:Offer)=>{
    const isDrive = o.kind==='Drive'
    if(isDrive){ go('drive'); setDriveOp(o.op) } else { go('offers'); setRegOp(o.op) }
    openNumGate(o, isDrive ? 'Drive' : 'Regular Offer', isDrive ? 'drive' : 'main')
  }

  // ── Shop order (Shop tab): a plain held spending request of type
  // 'Order' — kind main, so holdSourceFor() reserves from the Main
  // balance and Dreams Desk settles/releases it exactly like a recharge.
  // The product name is the title; qty × unit price and the delivery
  // name/phone/address ride in the detail (no extra fields — the
  // payload stays inside the rules' request-create whitelist).
  const placeOrder = (p: ProductItem, qty: number, dName: string, dPhone: string, dAddress: string) => {
    const unit = productPrice(p)
    const total = unit * qty
    // The request rules cap a single request at ৳100,000 — stop here
    // with a clear message instead of a generic send failure.
    if (total > 100000) { say('দুঃখিত — একবারে সর্বোচ্চ ৳100,000-এর অর্ডার করা যাবে'); return }
    requirePin(`অর্ডার করুন — ${p.name} × ${qty} — ৳${total}`, () => {
      submitRequest({ type: 'Order', title: p.name, detail: `Qty ${qty} × ৳${unit} = ৳${total} • Delivery: ${dName} • ${dPhone} • ${dAddress}`, amount: total, kind: 'main' })
    })
  }

  // ── Level Shop purchase: buying a level is a REQUEST, never an
  // instant self-serve change (users cannot write their own level or
  // balance). A held 'Level Purchase' request of kind main is created
  // through the normal PIN-gated submit; Dreams Desk settles it on
  // approve and sets the level in the same operation, or releases the
  // hold on reject. The target tier rides in the structured `level`
  // field; the title carries the tier name for History/notifications.
  const myLevel = userDoc?.level ?? 1
  const pendingLevelPurchase = requests.some(r => r.userPhone === phone && r.type === 'Level Purchase' && r.status === 'Pending')
  const buyLevel = (lv: number) => {
    const price = levelConfig.prices[String(lv) as keyof LevelShopConfig['prices']] ?? 0
    if (!(lv === 2 || lv === 3 || lv === 4) || lv <= myLevel) return
    if (!(price > 0)) { say('এই level টি এখনো কেনার জন্য available নয়'); return }
    if (price > 100000) { say('দুঃখিত — এই level-এর দাম সীমার বাইরে, Helpline-এ যোগাযোগ করুন'); return }
    if (pendingLevelPurchase) { say('একটি Level কেনার request pending আছে'); return }
    requirePin(`Level কিনুন — ${LEVEL_NAMES[lv]} — ৳${price}`, () => {
      submitRequest({ type: 'Level Purchase', title: `Level — ${LEVEL_NAMES[lv]}`, detail: `${LEVEL_NAMES[lv]} level কিনছেন — ৳${price}`, amount: price, kind: 'main', level: lv })
    })
  }

  const requirePin = (desc:string, run:()=>void)=>{
    if(!isFirebaseReady){ run(); return }
    if(userDoc?.mustChangePin){ say('আগে আপনার PIN সেট করুন'); return }
    setPinGate({desc, run}); setPinGateValue(''); setPinGateError(''); setPinGateBusy(false)
  }
  const confirmPinGate = async ()=>{
    if(!pinGate || pinGateBusy) return
    if(pinGateValue.length!==4){ setPinGateError('আপনার 4-digit PIN দিন'); return }
    setPinGateBusy(true)
    try{
      const ok = await verifyPin(phone, pinGateValue)
      if(!ok){ setPinGateError('ভুল PIN'); setPinGateBusy(false); return }
      const run = pinGate.run; setPinGate(null); setPinGateValue(''); run()
    }catch(e){ console.error(e); setPinGateError('PIN যাচাই করা যায়নি — আবার চেষ্টা করুন।'); setPinGateBusy(false) }
  }

  // Drive packs / Regular Offers: ask for the target number first and check
  // its prefix against the offer's operator, then the PIN gate; the number
  // is validated again inside the submit action before the request is made.
  const openNumGate = (offer:Offer, type:'Regular Offer'|'Drive', kind:'main'|'drive')=>{ setNumGate({offer, type, kind}); setNumGateValue(''); setNumGateError('') }
  const confirmNumGate = ()=>{
    if(!numGate) return
    const v = validateTargetNumber(numGateValue, numGate.offer.op)
    if(!v.ok){ setNumGateError(v.error); return }
    const g = numGate; const num = v.number
    setNumGate(null); setNumGateValue(''); setNumGateError('')
    const eff = effPrice(g.offer)
    const breakdown = (g.offer.discount ?? 0) > 0 ? ` • Price ৳${g.offer.price} − Discount ৳${g.offer.discount}` : ''
    requirePin(`Buy ${g.offer.title} for ${num} — ৳${eff}`, ()=>{
      const v2 = validateTargetNumber(num, g.offer.op)
      if(!v2.ok){ say(v2.error); return }
      submitRequest({ type: g.type, title: g.offer.title, detail: `${num} • ${g.offer.op} • ${g.offer.validity} • ৳${eff}${breakdown}`, amount: eff, kind: g.kind, target: num, operator: g.offer.op })
    })
  }

  const submitRequestQuiet = async (r: Omit<Req,'id'|'status'|'date'|'ts'|'userPhone'>): Promise<boolean>=>{
    // No global-error pre-check (U1): the write itself is attempted and
    // its own outcome is what the user sees — a listener failure in any
    // feature area can no longer refuse a submit up front.
    const req: Req = { ...r, id: Date.now(), userPhone: phone, status: 'Pending', date: nowStr(), ts: Date.now() }
    try{
      if(r.credit){
        // Money-in (Add Balance): no hold — plain request only.
        await createRequest(req)
        if(!isFirebaseReady) setRequests(prev=>[req,...prev])
        return true
      }
      // Spending request: the amount is held from the source balance and
      // the request is created in the same transaction (see dbLayer).
      // Drive holds from drive; a Transfer holds from its SOURCE balance
      // (Main → Drive from main, Drive → Main from drive — r.kind records
      // the source); Recharge / Regular Offer / Billpay hold from main.
      const holdSource = holdSourceFor(r)
      const heldReq: Req = { ...req, held: true, holdSource }
      await createHeldRequest(heldReq)
      if(!isFirebaseReady){
        setRequests(prev=>[heldReq,...prev])
        // Mirror the new hold in local state so the cards update at once.
        setBalances(prev=>{
          const cur = prev[phone] ?? bal
          return { ...prev, [phone]: holdSource==='drive' ? { ...cur, holdDrive: (cur.holdDrive ?? 0) + req.amount } : { ...cur, holdMain: (cur.holdMain ?? 0) + req.amount } }
        })
      }
      return true
    }catch(e){
      console.error(e)
      if(e instanceof Error && e.message===INSUFFICIENT_BALANCE_MSG){ say(INSUFFICIENT_BALANCE_MSG); return false }
      // The write's own failure is surfaced as-is (toast) — it does NOT
      // raise the global banner or poison later submits (U1).
      say(DB_ERROR_MSG); return false
    }
  }
  const submitRequest = async (r: Omit<Req,'id'|'status'|'date'|'ts'|'userPhone'>)=>{
    if(await submitRequestQuiet(r)) go('success')
  }

  const handleLogin = async (m:string, pw:string): Promise<string|null>=>{
    const mobile = m.trim()
    if(!mobile) return 'মোবাইল নম্বর দিন।'
    if(!isFirebaseReady){
      save('dt_session', mobile); setSession(mobile); setStage('app'); return null
    }
    try{ await signInUser(mobile, pw); setAuthError(''); return null }
    catch(e){ return e instanceof Error ? e.message : 'মোবাইল নম্বর বা পাসওয়ার্ড ভুল হয়েছে।' }
  }
  const handleSignup = async (m:string, name:string, pw:string, pin:string, referCode?:string): Promise<string|null>=>{
    const mobile = m.trim()
    if(!isFirebaseReady){
      dbRegisterUser(mobile, name||'User', referCode).catch(()=>{})
      save('dt_session', mobile); setSession(mobile); setStage('app'); return null
    }
    try{
      await signUpUser(mobile, name||'User', pw, pin, referCode)
      save('dt_session', mobile); setSession(mobile)
      try{ await trustDevice(mobile, getDeviceId()) }catch(e){ console.error(e) }
      try{ const profile = await getUserDoc(mobile); if(profile) setUserDoc(profile) }catch{}
      setStage('app'); return null
    }catch(e){ return e instanceof Error ? e.message : 'Account খোলা যায়নি — আবার চেষ্টা করুন।' }
  }
  const handleDevicePin = async (pin:string): Promise<string|null>=>{
    try{
      const ok = await verifyPin(phone, pin)
      if(ok){
        setDeviceAttempts(0)
        await trustDevice(phone, getDeviceId())
        const profile = await getUserDoc(phone); if(profile) setUserDoc(profile)
        if(profile?.mustChangePin || !profile?.pinHash){ setStage('changePin') } else { setStage('app') }
        return null
      }
      const next = deviceAttempts + 1; setDeviceAttempts(next)
      if(next>=3){
        await signOutUser(); localStorage.removeItem('dt_session'); setSession(null)
        setAuthError('অনেকবার ভুল PIN দেওয়া হয়েছে। আবার Login করুন।')
        setStage('login'); setAuthView('login'); return null
      }
      return `ভুল PIN। আর ${3-next} বার চেষ্টা করা যাবে।`
    }catch(e){ console.error(e); return 'PIN যাচাই করা যায়নি — আবার চেষ্টা করুন।' }
  }
  const handleChangePin = async (newPin:string): Promise<string|null>=>{
    try{
      await dbSetPin(phone, newPin)
      await trustDevice(phone, getDeviceId())
      setUserDoc(prev=> prev ? { ...prev, mustChangePin:false } : prev)
      setStage('app'); return null
    }catch(e){ console.error(e); return 'PIN সেট করা যায়নি — আবার চেষ্টা করুন।' }
  }
  // The adjustments log always carries a note string, but two of its
  // values are system labels, not something the admin typed for the user:
  // adjustBalance() defaults an empty note to 'Manual adjustment' and the
  // Quick Add buttons pass 'Quick add'. Only a genuinely typed note is
  // shown to the user.
  const adjNote = (a:Adj): string => { const n = (a.note ?? '').trim(); return n && n!=='Manual adjustment' && n!=='Quick add' ? n : '' }
  const myHist: Hist[] = useMemo(()=>{
    const fromReq = requests.filter(r=>r.userPhone===phone).map(r=>({ id:r.id, type:r.type, title:r.title, detail: r.status==='Rejected' && r.reason? `${r.detail} • ${r.reason}` : r.detail, amount: r.credit? r.amount : -r.amount, date:r.date, status:r.status, target:r.target, operator:r.operator }))
    // Admin balance adjustments (Quick Add + custom) are NOT requests:
    // they carry no Pending/Success/Rejected status. They merge in as
    // `adj` entries with a signed amount and an Add/Deduct chip instead.
    const fromAdj: Hist[] = adjustments.filter(a=>a.userPhone===phone).map(a=>{ const bal = a.kind==='main' ? 'Main' : 'Drive'; return { id:a.id, type:'Adjustment', title: a.amount>=0 ? `${bal} balance-এ যোগ করা হয়েছে` : `${bal} balance থেকে কাটা হয়েছে`, detail: adjNote(a), amount: a.amount, date: a.date, adj: true } })
    // Entries from the old localStorage history are NOT server requests:
    // they are marked `local` so the UI labels them আগের হিসাব instead of
    // dressing them up with a (fake) live status chip.
    const fromLocal = hist.map(h=>({ ...h, local: true }))
    return [...fromReq, ...fromAdj, ...fromLocal].sort((a,b)=>b.id-a.id)
  },[requests, adjustments, hist, phone])

  // ── Notification feed (drawer → Notification): finished requests become
  // outcome entries, admin notices become announcements, and admin balance
  // adjustments become balance-change entries. Pending requests never
  // appear. Unread = entries newer than the per-account last-seen
  // timestamp kept in localStorage; opening the page marks all as seen.
  const [notifSeenAt, setNotifSeenAt] = useState(0)
  useEffect(()=>{ setNotifSeenAt(load(`dt_notif_seen_${phone}`, 0)) },[phone])
  const notifEntries: NotifEntry[] = useMemo(()=>{
    const out: NotifEntry[] = []
    for(const r of requests){
      if(r.userPhone!==phone) continue
      // Shop orders read as "অর্ডার" in Bangla; a Level Purchase reads
      // as "{Tier} level" so the outcome names the tier that was bought;
      // every other type keeps its stored English type name, as before.
      const typeBn = r.type==='Order' ? 'অর্ডার' : r.type==='Level Purchase' ? `${LEVEL_NAMES[r.level ?? 0] ?? 'Level'} level` : r.type
      if(r.status==='Success') out.push({ key:`req-${r.id}`, ts:r.ts||0, kind:'success', title:`আপনার ${typeBn} ৳${r.amount} সফল হয়েছে`, detail:r.detail || r.title, when:relTime(r.ts, r.date) })
      else if(r.status==='Rejected') out.push({ key:`req-${r.id}`, ts:r.ts||0, kind:'rejected', title:`আপনার ${typeBn} ৳${r.amount} হয়নি`, detail:[r.detail || r.title, r.reason ? `কারণ: ${r.reason}` : ''].filter(Boolean).join(' • '), when:relTime(r.ts, r.date) })
    }
    for(const n of notices){
      const ts = n.id > 1_000_000_000_000 ? n.id : 0
      out.push({ key:`notice-${n.id}`, ts, kind:'notice', title:n.title, detail:n.text || undefined, when:relTime(ts, n.date) })
    }
    // Admin balance adjustments notify exactly like request outcomes:
    // same unread badge, same arrival chime (via the shared key set).
    for(const a of adjustments){
      if(a.userPhone!==phone) continue
      const bal = a.kind==='main' ? 'Main' : 'Drive'
      const note = adjNote(a)
      out.push({ key:`adj-${a.id}`, ts:a.ts||0, kind:'adjustment', pos:a.amount>=0, title: a.amount>=0 ? `আপনার ${bal} balance-এ ৳${a.amount} যোগ করা হয়েছে` : `আপনার ${bal} balance থেকে ৳${Math.abs(a.amount)} কাটা হয়েছে`, detail: note ? `নোট: ${note}` : undefined, when:relTime(a.ts, a.date) })
    }
    return out.sort((a,b)=> (b.ts - a.ts) || (a.key < b.key ? 1 : -1))
  },[requests, notices, adjustments, phone])
  const notifUnread = useMemo(()=> notifEntries.filter(e=> e.ts > notifSeenAt).length, [notifEntries, notifSeenAt])
  useEffect(()=>{
    if(route!=='notice') return
    const t = Date.now()
    setNotifSeenAt(prev=>{ const v = Math.max(prev, t); save(`dt_notif_seen_${phone}`, v); return v })
  },[route, phone])

  // ── Notification sound: chime when a NEW feed entry appears after the
  // initial load — a request newly reaching Success/Rejected, or a new
  // admin notice. The first snapshots of both feeds only establish the
  // baseline of known entry keys, so opening the app never dings; one
  // chime per snapshot however many entries arrived together.
  const [sndOn, setSndOn] = useState<boolean>(()=>soundOn())
  const toggleSound = ()=>{ setSndOn(prev=>{ const v = !prev; setSoundOn(v); return v }) }
  const feedKeysRef = useRef<{ phone: string; keys: Set<string> } | null>(null)
  useEffect(()=>{
    if(stage!=='app') return
    if(!feedReqReady.current || !feedNoticeReady.current || !feedAdjReady.current) return
    const cur = feedKeysRef.current
    if(!cur || cur.phone!==phone){ feedKeysRef.current = { phone, keys: new Set(notifEntries.map(e=>e.key)) }; return }
    const fresh = notifEntries.filter(e=>!cur.keys.has(e.key))
    if(!fresh.length) return
    fresh.forEach(e=>cur.keys.add(e.key))
    playNotifChime()
  },[notifEntries, stage, phone])

  // ---------- AUTH ----------
  if(stage==='boot'){
    return <div className="mx-auto w-full max-w-[430px] min-h-[100dvh] bg-white relative shadow-xl flex flex-col items-center justify-center gap-3"><Logo size={96}/><div className="text-[24px] font-extrabold" style={{color:G}}>DreamsTelecom</div><p className="text-gray-400 text-sm">Loading…</p></div>
  }
  if(stage==='devicePin'){
    return <div className="mx-auto w-full max-w-[430px] min-h-[100dvh] bg-white relative shadow-xl overflow-x-hidden">
      <DevicePinScreen phone={phone} onSubmit={handleDevicePin} onCancel={logout} />
    </div>
  }
  if(stage==='changePin'){
    return <div className="mx-auto w-full max-w-[430px] min-h-[100dvh] bg-white relative shadow-xl overflow-x-hidden">
      <ChangePinScreen onSubmit={handleChangePin} onCancel={logout} />
    </div>
  }
  if(stage!=='app'){
    return <div className="mx-auto w-full max-w-[430px] min-h-[100dvh] bg-white relative shadow-xl overflow-x-hidden">
      {authView==='login' && <Login onLogin={handleLogin} externalErr={authError} goSignup={()=>setAuthView('signup')} goForgot={()=>setAuthView('forgot')} goHelpline={()=>setAuthView('helpline')} />}
      {authView==='signup' && <Signup back={()=>setAuthView('login')} done={handleSignup} />}
      {authView==='forgot' && <Forgot back={()=>setAuthView('login')} />}
      {authView==='helpline' && <HelplinePage back={()=>setAuthView('login')} support={support} loggedIn={false} />}
    </div>
  }

  return <PullToRefresh enabled={!drawer && !pinGate && !numGate && !contactPick} refreshing={refreshing} onRefresh={doRefresh}>
  <div className="mx-auto w-full max-w-[430px] min-h-[100dvh] bg-[#f7f7f7] relative shadow-xl overflow-x-hidden pb-[76px]">
    {!!dbError && <DbBanner/>}
    <Toast msg={toast}/>
    {pinGate && <div className="fixed inset-0 z-[70] flex items-center justify-center px-4"><div className="absolute inset-0 bg-black/50" onClick={()=>{ if(!pinGateBusy) setPinGate(null) }}/>
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-[360px] p-5 space-y-3">
        <h2 className="font-bold text-lg">PIN দিয়ে নিশ্চিত করুন</h2>
        <p className="text-sm text-gray-600">{pinGate.desc}</p>
        <input value={pinGateValue} onChange={e=>setPinGateValue(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="আপনার 4-digit PIN দিন" type="password" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3"/>
        {!!pinGateError && <p className="text-red-600 text-sm font-semibold">{pinGateError}</p>}
        <button onClick={confirmPinGate} disabled={pinGateBusy} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3 disabled:opacity-60">{pinGateBusy?'যাচাই হচ্ছে…':'নিশ্চিত করুন'}</button>
        <button onClick={()=>setPinGate(null)} disabled={pinGateBusy} className="w-full text-gray-500 py-1">বাতিল</button>
      </div></div>}
    {numGate && <div className="fixed inset-0 z-[70] flex items-center justify-center px-4"><div className="absolute inset-0 bg-black/50" onClick={()=>setNumGate(null)}/>
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-[360px] p-5 space-y-3">
        <h2 className="font-bold text-lg">মোবাইল নম্বর দিন</h2>
        <p className="text-sm text-gray-600">{numGate.offer.title} — <b>{numGate.offer.op}</b> • ৳{effPrice(numGate.offer)}{(numGate.offer.discount ?? 0) > 0 && <span className="text-gray-400"> (Price ৳{numGate.offer.price} − Discount ৳{numGate.offer.discount})</span>}<br/>যে নম্বরে প্যাকটি পাঠাতে চান সেটি দিন। নম্বরটি {numGate.offer.op}-এর হতে হবে।</p>
        <div className="flex gap-2 items-center"><input value={numGateValue} onChange={e=>setNumGateValue(e.target.value)} placeholder="01XXXXXXXXX" inputMode="tel" className="flex-1 min-w-0 border border-gray-300 rounded-xl px-4 py-3 text-[16px]"/><ContactButton apply={(n)=>{ setNumGateValue(n); setNumGateError('') }} unavailable={()=>{ if(contacts.length){ setContactPick({ apply:(n)=>{ setNumGateValue(n); setNumGateError('') } }) } else setNumGateError('এই browser-এ contact থেকে নম্বর নেওয়া যাচ্ছে না — নম্বরটি লিখে দিন।') }}/></div>
        {!!numGateError && <p className="text-red-600 text-sm font-semibold">{numGateError}</p>}
        <button onClick={confirmNumGate} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3">চালিয়ে যান</button>
        <button onClick={()=>setNumGate(null)} className="w-full text-gray-500 py-1">বাতিল</button>
      </div></div>}
    {contactPick && <div className="fixed inset-0 z-[80] flex items-center justify-center px-4"><div className="absolute inset-0 bg-black/50" onClick={()=>setContactPick(null)}/>
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-[360px] p-5 space-y-2 max-h-[80dvh] overflow-y-auto">
        <h2 className="font-bold text-lg">Saved contacts থেকে নম্বর নিন</h2>
        {contacts.map((c,i)=><button key={i} onClick={()=>{ contactPick.apply(normalizeMobile(c.mobile)); setContactPick(null) }} className="w-full text-left bg-gray-50 hover:bg-gray-100 rounded-xl px-4 py-3"><b>{c.name}</b><div className="text-sm text-gray-500">{c.mobile}</div></button>)}
        <button onClick={()=>setContactPick(null)} className="w-full text-gray-500 py-1">বাতিল</button>
      </div></div>}
    {drawer && <Drawer phone={phone} name={userDoc?.name||''} level={userDoc?.level ?? 1} close={()=>setDrawer(false)} go={go} setDetail={setDetail} logout={logout} notifUnread={notifUnread}/>}
    {route==='home' && <Home phone={phone} bal={bal} showMain={showMain} setShowMain={setShowMain} showDrive={showDrive} setShowDrive={setShowDrive} hist={myHist} go={go} openDrawer={()=>setDrawer(true)} banners={banners.filter(b=>b.active!==false)} notices={notices} onRefresh={doRefresh} refreshing={refreshing} quickLinks={quickLinks}/>}
    {route==='recharge' && <RechargePage go={go} users={contacts} banners={banners.filter(b=>b.active!==false)} operators={operators.filter(o=>o.active!==false)}/>}
    {route==='topup' && <Topup key={topupSeed.nonce} initNum={topupSeed.num} initAmt={topupSeed.amt} contacts={contacts} pastReqs={requests} operators={operators} back={()=>go('home','home')} bal={bal} verify={async (pin:string)=>{ if(!isFirebaseReady) return pin.length===4; return verifyPin(phone, pin) }} done={(amt,num,op)=>{ submitRequest({ type:'Recharge', title:`Topup ${op||'Auto'}`, detail:`${num} • Operator: ${op} • ৳${amt}`, amount:amt, kind:'main', target:num, operator:op }); return true }} say={say}/>}
    {route==='offers' && (regOp===null
      ? <OfferChooser title="Regular offer" operators={operators} items={regOffers} back={()=>go('home','home')} pick={(name)=>setRegOp(name)}/>
      : <OperatorOfferList key={'reg-'+regOp} title="Regular offer" op={regOp} operators={operators} offers={regOffers.filter(o=>o.active!==false && o.op.trim().toLowerCase()===regOp.trim().toLowerCase()).map(o=>toOffer(o,'Regular offer'))} back={()=>setRegOp(null)} bal={bal} buy={(o)=>openNumGate(o,'Regular Offer','main')}/>)}
    {route==='drive' && (driveOp===null
      ? <OfferChooser title="Drive" operators={operators} items={driveOffers} back={()=>go('home','home')} pick={(name)=>setDriveOp(name)}/>
      : <OperatorOfferList key={'drive-'+driveOp} title="Drive" op={driveOp} operators={operators} offers={driveOffers.filter(o=>o.active!==false && o.op.trim().toLowerCase()===driveOp.trim().toLowerCase()).map(o=>toOffer(o,'Drive'))} back={()=>setDriveOp(null)} bal={bal} buy={(o)=>openNumGate(o,'Drive','drive')} useDrive/>)}
    {route==='billpay' && <Billpay billers={billers.filter(b=>b.active!==false)} back={()=>go('recharge','recharge')} bal={bal} phone={phone} pay={(t,amt,acc,extra)=>requirePin(`Pay ${t} — ৳${amt}`, ()=>{
      // Payload stays inside the rules' request-create whitelist (S1):
      // bill number → account, mobile → smsNumber, month → billMonth,
      // and the optional note rides in the detail text (there is no
      // whitelisted note field — Dreams Desk and History both show the
      // detail). No meterType any more: Prepaid/Postpaid are separate
      // biller entries now, so the chosen biller's title carries it.
      const parts = [`Bill no: ${acc}`, `৳${amt}`]
      if(extra.month) parts.push(`Month: ${bnMonthLabel(extra.month)}`)
      if(extra.smsNumber) parts.push(`Mobile: ${extra.smsNumber}`)
      if(extra.note) parts.push(`Note: ${extra.note}`)
      submitRequest({ type:'Billpay', title:t, detail:parts.join(' • '), amount:amt, kind:'main', account:acc,
        ...(extra.month ? { billMonth: extra.month } : {}),
        ...(extra.smsNumber ? { smsNumber: extra.smsNumber } : {}) })
    })} say={say}/>}
    {route==='addbalance' && <AddBalance methods={payMethods.filter(p=>p.active===true)} back={()=>go('home','home')} pick={(m)=>{setPayMethodItem(m); go('payform')}}/>}
    {route==='payform' && payMethodItem && <AddBalancePay method={payMethodItem} back={()=>go('addbalance')} say={say} goHome={()=>go('home','home')} submit={(amt,senderNumber,trxId,done)=>{
      // Duplicate-TrxID guard: the same Transaction ID may not be reused
      // while an earlier Add Balance request with it is Pending or was
      // already accepted (a Rejected one does not block a fresh try).
      const dup = requests.some(r=> r.type==='Add Balance' && (r.status==='Pending' || r.status==='Success') && (r.trxId || r.trxid || '').trim().toLowerCase() === trxId.trim().toLowerCase())
      if(dup){ say('এই Transaction ID দিয়ে আগেই একটি request করা হয়েছে।'); return }
      requirePin(`Add balance — ${payMethodItem.name} — ৳${amt}`, async ()=>{ const ok = await submitRequestQuiet({ type:'Add Balance', title:`Add balance — ${payMethodItem.name}`, detail:`${payMethodItem.name} • From ${senderNumber} • TrxID ${trxId}`, amount:amt, kind:'main', credit:true, method:payMethodItem.name, sender:senderNumber, trxid:trxId, trxId, senderNumber, methodName:payMethodItem.name }); if(ok) done() })
    }}/>}
    {route==='shop' && <ShopPage products={products} categories={productCategories} userName={userDoc?.name||''} userPhone={phone} avail={availMain(bal)} placeOrder={placeOrder} say={say}/>}
    {route==='levels' && <LevelShopPage config={levelConfig} myLevel={myLevel} avail={availMain(bal)} pending={pendingLevelPurchase} buyLevel={buyLevel} back={()=>go('home','home')}/>}
    {route==='tally' && <KhataPage shop={shop} setShop={handleShopName} tally={tally} customers={customers} onAddCustomer={addCustomerH} onEditCustomer={editCustomerH} onDeleteCustomer={removeCustomerH} onAddEntry={addTally} onDeleteEntry={removeTally} onMaterialize={materializeCustomer} say={say} userName={userDoc?.name||''} userPhone={userDoc?.mobile||phone}/>}
    {route==='history' && <HistoryPage hist={myHist} back={()=>go('home','home')} onRepeat={(h)=>openTopupFor(h.target || '', Math.abs(h.amount))} onRefresh={doRefresh} refreshing={refreshing}/>}
    {route==='notice' && <NotificationPage entries={notifEntries} back={()=>go('home','home')} sndOn={sndOn} onToggleSound={toggleSound}/>}
    {route==='helpline' && <HelplinePage back={()=>go('home','home')} support={support} loggedIn/>}
    {route==='search' && <SearchPage offers={[...regOffers.filter(o=>o.active!==false).map(o=>toOffer(o,'Regular offer')), ...driveOffers.filter(o=>o.active!==false).map(o=>toOffer(o,'Drive'))]} query={query} setQuery={setQuery} hist={myHist} buyOffer={buyFromSearch} back={()=>go('home','home')}/>}
    {route==='adduser' && <AddUser back={()=>go('recharge','recharge')} exists={(m)=>contacts.some(c=>normalizeMobile(c.mobile)===m)} add={(u)=>{ addContact(u); say('Contact সেভ হয়েছে'); go('recharge','recharge') }}/>}
    {route==='myuser' && <MyUser back={()=>go('recharge','recharge')} users={contacts} pick={(u)=>openTopupFor(u.mobile)}/>}
    {route==='success' && <SuccessPage go={go}/>}
    {route==='detail' && <DetailPage title={detail} back={()=>go('home','home')} say={say} logout={logout} bal={bal} phone={phone} verifyPinFn={async (pin:string)=>{ if(!isFirebaseReady) return true; return verifyPin(phone, pin) }} setPinFn={async (pin:string)=>{ await dbSetPin(phone, pin); setUserDoc(prev=> prev ? { ...prev, mustChangePin:false } : prev) }} onComplain={async (text:string)=>{ try{ await createComplaint({ userPhone: phone, name: userDoc?.name || '', text }); return true }catch(e){ console.error(e); return false } }} />}
    {route==='transfer' && <TransferPage back={()=>go('home','home')} bal={bal} done={async (amt,from)=>{
      const kind = (from==='drive' ? 'drive' : 'main') as 'main'|'drive'
      // Pre-check against AVAILABLE (un-held) balance; the transactional
      // hold in submitRequest re-checks this before creating anything.
      if(kind==='main'){ if(amt>availMain(bal)){ say(INSUFFICIENT_BALANCE_MSG); return } } else { if(amt>availDrive(bal)){ say(INSUFFICIENT_BALANCE_MSG); return } }
      // Transfer is a spending request: PIN gate first, then the amount is
      // held from the SOURCE balance (kind) and the request is created (same in demo mode —
      // requirePin runs the action straight away there, and the hold is
      // mirrored against local state).
      requirePin(`Transfer ৳${amt} ${kind==='main' ? 'Main → Drive' : 'Drive → Main'}`, ()=>{ submitRequest({ type:'Transfer', title: kind==='main' ? 'Transfer Main \u2192 Drive' : 'Transfer Drive \u2192 Main', detail:`\u09F3${amt}`, amount:amt, kind }) })
    }}/>}
    {!['topup','payform'].includes(route) && <BottomNav tab={tab} go={go} openDrawer={()=>{setDrawer(true)}} setTab={setTab}/>}
  </div>
  </PullToRefresh>
}

function Login({onLogin, goSignup, goForgot, goHelpline, externalErr}:{onLogin:(m:string,p:string)=>Promise<string|null>; goSignup:()=>void; goForgot:()=>void; goHelpline:()=>void; externalErr?:string}){
  const [m,setM]=useState(''); const [p,setP]=useState(''); const [err,setErr]=useState(''); const [busy,setBusy]=useState(false); const [showPw,setShowPw]=useState(false)
  const submit = async ()=>{ if(busy) return; setBusy(true); setErr(''); const e = await onLogin(m, p); setBusy(false); if(e) setErr(e) }
  return <div>
    <div style={{background:G}} className="pt-12 pb-16 flex flex-col items-center relative overflow-hidden">
      <div><Logo size={110}/></div><h1 className="text-white text-[26px] font-extrabold mt-3">DreamsTelecom</h1>
      <svg viewBox="0 0 430 30" className="absolute bottom-0 left-0 w-full"><path d="M0 30 Q215 -10 430 30 Z" fill="#fff"/></svg>
    </div>
    <div className="px-6 pt-4 space-y-4">
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5"><I d={P.phone}/><input value={m} onChange={e=>setM(e.target.value)} placeholder="মোবাইল নম্বর" inputMode="tel" className="flex-1 text-[16px] min-w-0"/></label>
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5"><I d={P.lock}/><input value={p} onChange={e=>setP(e.target.value)} placeholder="পাসওয়ার্ড" type={showPw?'text':'password'} className="flex-1 text-[16px] min-w-0"/><button type="button" onClick={e=>{e.preventDefault(); setShowPw(s=>!s)}} aria-label={showPw?'পাসওয়ার্ড লুকান':'পাসওয়ার্ড দেখান'} className="shrink-0"><I d={showPw?P.eyeOff:P.eye} size={22} color="#6b7280"/></button></label>
      {!!(err||externalErr) && <p className="text-red-600 text-sm font-semibold -mt-2">{err||externalErr}</p>}
      <div className="text-right"><button onClick={goForgot} style={{color:G}} className="font-medium">পাসওয়ার্ড / PIN ভুলে গেছেন?</button></div>
      <button onClick={submit} disabled={busy} style={{background:G}} className="w-full text-white rounded-xl py-3.5 text-[17px] font-bold shadow disabled:opacity-60">{busy?'যাচাই হচ্ছে…':'Login'}</button>
      <p className="text-center text-[16px]">নতুন account খুলবেন? <button onClick={goSignup} style={{color:G}} className="font-bold">Sign Up</button></p>
      <div className="flex items-center gap-3 pt-2"><div className="flex-1 h-px bg-gray-300"/><span className="text-gray-500 font-semibold">Helpline</span><div className="flex-1 h-px bg-gray-300"/></div>
      <div className="grid grid-cols-4 gap-2 pb-8">
        {[['WhatsApp','#25D366'],['Telegram','#229ED9'],['Facebook','#1877F2'],['Helpline','#2f80ed']].map(([t,c])=>(
          <button key={t} onClick={goHelpline} className="border border-gray-300 rounded-xl py-3 flex flex-col items-center gap-2"><span style={{background:c}} className="w-11 h-11 rounded-lg flex items-center justify-center text-white text-lg font-bold">{t[0]}</span><span className="text-[13px] text-[#1e3a5f]">{t}</span></button>))}
      </div>
      <p className="text-center text-xs text-gray-400 pb-4">Sign Up করার সময় যে মোবাইল নম্বর ও পাসওয়ার্ড দিয়েছিলেন, তা দিয়েই Login করুন।</p>
    </div>
  </div>
}
function Signup({back, done}:{back:()=>void; done:(m:string,name:string,pw:string,pin:string,referCode?:string)=>Promise<string|null>}){
  const [n,setN]=useState(''); const [m,setM]=useState(''); const [p,setP]=useState(''); const [cp,setCp]=useState(''); const [pin,setPin]=useState(''); const [ref,setRef]=useState(''); const [err,setErr]=useState(''); const [busy,setBusy]=useState(false); const [showPw,setShowPw]=useState(false); const [showCp,setShowCp]=useState(false)
  const submit = async ()=>{
    if(busy) return
    const mobile=m.trim()
    if(!/^01[3-9]\d{8}$/.test(mobile)){ setErr('সঠিক বাংলাদেশি মোবাইল নম্বর দিন।'); return }
    if(p.length<6){ setErr('পাসওয়ার্ড কমপক্ষে 6 অক্ষরের হতে হবে।'); return }
    if(p!==cp){ setErr('দুটি পাসওয়ার্ড মিলছে না।'); return }
    if(!/^\d{4}$/.test(pin)){ setErr('Transaction PIN ঠিক 4 সংখ্যার হতে হবে।'); return }
    // Optional refer code: DREAMS + 6 digits. A malformed code blocks the
    // submit until it is fixed or cleared, and nobody can use their OWN
    // code (their own code is DREAMS + their own number's last 6 digits).
    const refNorm = ref.trim().toUpperCase()
    if(refNorm){
      if(!/^DREAMS\d{6}$/.test(refNorm)){ setErr('Refer code টি সঠিক নয় — DREAMS লিখে তারপর 6টি সংখ্যা দিতে হবে (যেমন DREAMS123456)। ঠিক করুন অথবা ঘরটি খালি রাখুন।'); return }
      if(refNorm === `DREAMS${mobile.slice(-6)}`){ setErr('নিজের refer code নিজে ব্যবহার করা যাবে না'); return }
    }
    setBusy(true); setErr(''); const e = await done(mobile, n.trim(), p, pin, refNorm || undefined); setBusy(false); if(e) setErr(e)
  }
  return <div><Head title="Sign Up" back={back}/><div className="px-6 pt-6 space-y-4">
    <label className="block"><span className="text-sm font-semibold text-gray-600">পুরো নাম</span><input value={n} onChange={e=>setN(e.target.value)} type="text" className="mt-1 w-full border border-gray-300 rounded-xl px-4 py-3.5"/></label>
    <label className="block"><span className="text-sm font-semibold text-gray-600">মোবাইল নম্বর</span><input value={m} onChange={e=>setM(e.target.value)} type="tel" inputMode="tel" className="mt-1 w-full border border-gray-300 rounded-xl px-4 py-3.5"/></label>
    <label className="block"><span className="text-sm font-semibold text-gray-600">পাসওয়ার্ড</span><span className="relative block mt-1"><input value={p} onChange={e=>setP(e.target.value)} type={showPw?'text':'password'} className="w-full border border-gray-300 rounded-xl px-4 py-3.5 pr-12"/><button type="button" onClick={()=>setShowPw(s=>!s)} aria-label={showPw?'পাসওয়ার্ড লুকান':'পাসওয়ার্ড দেখান'} className="absolute right-3 top-1/2 -translate-y-1/2"><I d={showPw?P.eyeOff:P.eye} size={22} color="#6b7280"/></button></span></label>
    <label className="block"><span className="text-sm font-semibold text-gray-600">আবার পাসওয়ার্ড</span><span className="relative block mt-1"><input value={cp} onChange={e=>setCp(e.target.value)} type={showCp?'text':'password'} className="w-full border border-gray-300 rounded-xl px-4 py-3.5 pr-12"/><button type="button" onClick={()=>setShowCp(s=>!s)} aria-label={showCp?'পাসওয়ার্ড লুকান':'পাসওয়ার্ড দেখান'} className="absolute right-3 top-1/2 -translate-y-1/2"><I d={showCp?P.eyeOff:P.eye} size={22} color="#6b7280"/></button></span></label>
    <label className="block"><span className="text-sm font-semibold text-gray-600">Transaction PIN (4 সংখ্যার)</span><input value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,'').slice(0,4))} type="password" inputMode="numeric" className="mt-1 w-full border border-gray-300 rounded-xl px-4 py-3.5"/><span className="block text-xs text-gray-500 mt-1.5">এই PIN দিয়ে প্রতিটি টাকার request confirm করবেন</span></label>
    <label className="block"><span className="text-sm font-semibold text-gray-600">Refer code (যদি থাকে)</span><input value={ref} onChange={e=>setRef(e.target.value.toUpperCase())} type="text" placeholder="DREAMS123456" autoCapitalize="characters" className="mt-1 w-full border border-gray-300 rounded-xl px-4 py-3.5"/><span className="block text-xs text-gray-500 mt-1.5">কেউ আপনাকে refer করে থাকলে তার code টি দিন — না থাকলে ঘরটি খালি রাখুন</span></label>
    {!!err && <p className="text-red-600 text-sm font-semibold">{err}</p>}
    <button onClick={submit} disabled={busy} style={{background:G}} className="w-full text-white rounded-xl py-3.5 font-bold disabled:opacity-60">{busy?'তৈরি হচ্ছে…':'Account খুলুন'}</button>
    <p className="text-center text-sm text-gray-500">আপনার পাসওয়ার্ড নিরাপদ sign-in ব্যবস্থায় সুরক্ষিত থাকে।</p></div></div>
}
function DevicePinScreen({phone, onSubmit, onCancel}:{phone:string; onSubmit:(pin:string)=>Promise<string|null>; onCancel:()=>void}){
  const [pin,setPin]=useState(''); const [err,setErr]=useState(''); const [busy,setBusy]=useState(false)
  const submit = async ()=>{ if(busy) return; if(!/^\d{4}$/.test(pin)){ setErr('আপনার 4-digit PIN দিন'); return } setBusy(true); setErr(''); const e = await onSubmit(pin); setBusy(false); if(e) setErr(e) }
  return <div><div style={{background:G}} className="pt-12 pb-10 flex flex-col items-center"><Logo size={90}/><h1 className="text-white text-[22px] font-extrabold mt-3">নতুন device যাচাই</h1></div>
    <div className="px-6 pt-6 space-y-4">
      <p className="text-gray-600 text-sm">এই device টি <b>{phone}</b> নম্বরের জন্য পরিচিত নয়। চালিয়ে যেতে আপনার transaction PIN দিন।</p>
      <p className="text-gray-600 text-sm">নতুন ফোন/ব্রাউজার থেকে login করেছেন বলেই এই অতিরিক্ত যাচাই — আপনার account-এর সুরক্ষার জন্য।</p>
      <input value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="আপনার 4-digit PIN দিন" type="password" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3.5"/>
      {!!err && <p className="text-red-600 text-sm font-semibold">{err}</p>}
      <button onClick={submit} disabled={busy} style={{background:G}} className="w-full text-white rounded-xl py-3.5 font-bold disabled:opacity-60">{busy?'যাচাই হচ্ছে…':'চালিয়ে যান'}</button>
      <button onClick={onCancel} className="w-full text-gray-500 py-1">বাতিল করে log out করুন</button>
    </div></div>
}
function ChangePinScreen({onSubmit, onCancel}:{onSubmit:(pin:string)=>Promise<string|null>; onCancel:()=>void}){
  const [pin,setPin]=useState(''); const [cp,setCp]=useState(''); const [err,setErr]=useState(''); const [busy,setBusy]=useState(false)
  const submit = async ()=>{ if(busy) return; if(!/^\d{4}$/.test(pin)){ setErr('PIN ঠিক 4 digit হতে হবে।'); return } if(pin!==cp){ setErr('দুটি PIN মিলছে না।'); return } setBusy(true); setErr(''); const e = await onSubmit(pin); setBusy(false); if(e) setErr(e) }
  return <div><div style={{background:G}} className="pt-12 pb-10 flex flex-col items-center"><Logo size={90}/><h1 className="text-white text-[22px] font-extrabold mt-3">PIN সেট করুন</h1></div>
    <div className="px-6 pt-6 space-y-4">
      <p className="text-gray-600 text-sm">চালিয়ে যেতে নতুন একটি 4-digit transaction PIN সেট করুন।</p>
      <input value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="নতুন 4-digit PIN" type="password" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3.5"/>
      <input value={cp} onChange={e=>setCp(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="আবার নতুন PIN দিন" type="password" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3.5"/>
      {!!err && <p className="text-red-600 text-sm font-semibold">{err}</p>}
      <button onClick={submit} disabled={busy} style={{background:G}} className="w-full text-white rounded-xl py-3.5 font-bold disabled:opacity-60">{busy?'সেভ হচ্ছে…':'PIN সেভ করুন'}</button>
      <button onClick={onCancel} className="w-full text-gray-500 py-1">বাতিল করে log out করুন</button>
    </div></div>
}
function Forgot({back}:{back:()=>void}){
  return <div><Head title="পাসওয়ার্ড / PIN ভুলে গেছেন" back={back}/><div className="px-6 pt-6 space-y-4">
    <p className="text-gray-600 text-sm leading-relaxed">পাসওয়ার্ড বা PIN ভুলে গেছেন? Helpline-এ যোগাযোগ করুন — যাচাইয়ের পর আপনার access reset করে দেওয়া হবে।</p>
    <button onClick={back} style={{background:G}} className="w-full text-white rounded-xl py-3.5 font-bold">Login-এ ফিরুন</button></div></div>
}
function TopBar({phone, go, openDrawer}:{phone:string; go:(r:string)=>void; openDrawer:()=>void}){
  return <div className="flex items-center gap-2 px-3 py-2.5 bg-white sticky top-0 z-20 shadow-sm">
    <div className="flex items-center gap-2 min-w-0 flex-1">
      <span className="shrink-0"><Logo size={44}/></span>
      <button onClick={openDrawer} className="min-w-0 text-left"><span className="block text-[#2f80ed] font-semibold truncate">{phone}</span><span className="block text-xs text-gray-400">DreamsTelecom</span></button>
    </div>
    <button onClick={()=>go('search')} aria-label="Search"><I d={P.search} size={26}/></button>
    <button onClick={()=>go('helpline')} aria-label="Helpline"><I d={P.headset} size={26}/></button>
    <button onClick={()=>go('notice')} aria-label="Notifications" className="relative"><span style={{background:G}} className="w-9 h-9 rounded-full flex items-center justify-center"><I d={P.bell} size={20} color="#fff"/></span></button>
  </div>
}
function BalanceCards({bal, showMain, setShowMain, showDrive, setShowDrive, go}:{bal:Bal; showMain:boolean; setShowMain:(b:boolean)=>void; showDrive:boolean; setShowDrive:(b:boolean)=>void; go:(r:string)=>void}){
  // Balance peek (Rasel's rule): balances stay hidden (৳***) by default;
  // tapping the eye reveals the amount for 1.5 seconds ONLY, then it
  // auto-hides. Each card has its own independent timer. Tapping while
  // visible hides immediately and cancels the pending timer. On unmount
  // the timers are cleared and both balances re-hidden, so no stray
  // state update can fire after the cards leave the screen.
  const peekTimers = useRef<{main?:number; drive?:number}>({})
  const clearPeek = (k:'main'|'drive')=>{ const t = peekTimers.current[k]; if(t!==undefined){ window.clearTimeout(t); delete peekTimers.current[k] } }
  useEffect(()=>()=>{ clearPeek('main'); clearPeek('drive'); setShowMain(false); setShowDrive(false) },[])
  const peek = (k:'main'|'drive', show:boolean, set:(b:boolean)=>void)=>{
    clearPeek(k)
    if(show){ set(false); return }
    set(true)
    peekTimers.current[k] = window.setTimeout(()=>{ delete peekTimers.current[k]; set(false) }, 1500)
  }
  const cards=[{label:'Main balance', amt:availMain(bal), hold:bal.holdMain ?? 0, bg:'#1e88e5', icon:P.wallet, show:showMain, toggle:()=>peek('main', showMain, setShowMain)}, {label:'Drive balance', amt:availDrive(bal), hold:bal.holdDrive ?? 0, bg:'#f5a623', icon:P.pkg, show:showDrive, toggle:()=>peek('drive', showDrive, setShowDrive)}]
  return <div className="flex gap-3 overflow-x-auto no-scrollbar snap-x px-3 py-3">
    {cards.map(c=><div key={c.label} className="snap-center shrink-0 w-[86%] rounded-2xl text-white shadow-md overflow-hidden" style={{background:c.bg}}>
      <div className="p-4 pb-2"><div className="opacity-90"><I d={c.icon} size={30} color="#fff"/></div>
      <div className="flex items-center justify-between mt-3"><div><div className="text-[15px]">{c.label}</div><div className="flex items-center gap-2 text-xl font-semibold">৳{c.show? c.amt : '***'} <button onClick={c.toggle} aria-label={c.show?'Balance লুকান':'Balance দেখান'}><I d={c.show? P.eye : P.eyeOff} size={24} color="#fff"/></button></div></div>
      <button onClick={()=>go('addbalance')} className="bg-white text-black font-semibold px-4 py-2 rounded-full text-[15px]">Add balance</button></div>
      </div>
      <div className="flex justify-between items-end"><button onClick={()=>go('transfer')} className="bg-[#0e9f8a] px-4 py-2 flex items-center gap-2 font-semibold"><I d={P.send} size={18} color="#fff"/> Transfer</button><span className="pr-4 pb-2 text-sm opacity-90">Balance</span></div>
    </div>)}
  </div>
}
function QuickTiles({items, go}:{items:string[]; go:(r:string)=>void}){
  const map:Record<string,string>={Recharge:'topup','Regular offer':'offers',Drive:'drive',Billpay:'billpay',History:'history','Add user':'adduser','My user':'myuser'}
  // Every row stays on ONE line: the column count follows the item count
  // and the badge/label shrink as the row gets denser, so the 4 main
  // services (and the 5-item Recharge-page row) fit a ~360px screen
  // without wrapping or overflow.
  const n = items.length
  const cols = n===2 ? 'grid-cols-2' : n===5 ? 'grid-cols-5' : 'grid-cols-4'
  const badge = n===2 ? 52 : n===5 ? 38 : 44
  const emoji = n===2 ? 'text-2xl' : n===5 ? 'text-lg' : 'text-xl'
  const label = n===2 ? 'text-[15px]' : n===5 ? 'text-[11px]' : 'text-xs'
  const gap = n===5 ? 'gap-1.5' : 'gap-2'
  return <div className={`grid ${cols} ${gap} px-3`}>{items.map(t=><button key={t} onClick={()=>go(map[t]||'detail')} className={`group cursor-pointer bg-white border border-gray-200 rounded-xl ${n===2?'py-4':'py-3'} flex flex-col items-center gap-1.5 shadow-sm min-w-0`}><CircleBadge size={badge}><span className={`${emoji} leading-none`}>{t==='Recharge'?'📱':t==='Drive'?'🎁':t==='Billpay'?'🧾':t==='Regular offer'?'📦':t==='History'?'🕐':t==='Add user'?'👤':'👥'}</span></CircleBadge><span className={`${label} text-[#1e3a5f] font-medium text-center leading-tight`}>{t}</span></button>)}</div>
}
/** Home Quick Links row: the five fixed destinations filtered by the
 *  admin's On/Off settings (Dreams Desk → Manage). Every tile is exactly
 *  a quarter of the visible row width (the calc leaves room for the
 *  three 0.5rem gaps between four tiles), so precisely four whole tiles
 *  are on screen at a time — a fifth sits fully off the right edge and
 *  the row swipes sideways to reveal it. With four or fewer on, the
 *  tiles keep that same quarter width, left-aligned, no stretching.
 *  The horizontal inset lives on the NON-scrolling wrapper, never on
 *  the scroller itself: overflow clips at the padding box, so padding
 *  on the scroller would leave a strip past the 4th tile where the
 *  next tile (and its shadow) still paints. With the padding outside,
 *  the scroller's clip edge coincides exactly with the end of the 4th
 *  tile and the 5th tile starts a full gap beyond it — fully hidden. */
const QL_TILE_LABEL: Record<QuickLinkId, string> = { recharge: 'Recharge', offer: 'Regular offer', drive: 'Drive', billpay: 'Billpay', history: 'History' }
function HomeQuickTiles({links, go}:{links:QuickLinksState; go:(r:string)=>void}){
  const items = QUICK_LINK_DEFS.filter(d=>links[d.id]).map(d=>QL_TILE_LABEL[d.id])
  if(!items.length) return null
  const route: Record<string,string> = { Recharge:'topup', 'Regular offer':'offers', Drive:'drive', Billpay:'billpay', History:'history' }
  const icon: Record<string,string> = { Recharge:'📱', Drive:'🎁', Billpay:'🧾', 'Regular offer':'📦', History:'🕐' }
  const scroll = items.length > 4
  return <div className="px-3"><div className={`flex gap-2 ${scroll ? 'overflow-x-auto no-scrollbar snap-x' : ''}`}>{items.map(t=><button key={t} onClick={()=>go(route[t]||'detail')} className="group cursor-pointer bg-white border border-gray-200 rounded-xl py-3 flex flex-col items-center gap-1.5 shadow-sm shrink-0 snap-start w-[calc((100%-1.5rem)/4)]"><CircleBadge size={44}><span className="text-xl leading-none">{icon[t]}</span></CircleBadge><span className="text-xs text-[#1e3a5f] font-medium text-center leading-tight">{t}</span></button>)}</div></div>
}
function HistList({hist, limit, onRepeat}:{hist:Hist[]; limit?:number; onRepeat?:(h:Hist)=>void}){
  const list = limit? hist.slice(0,limit): hist
  if(!list.length) return <p className="text-center text-gray-400 py-10 text-lg">কিছু নেই</p>
  return <div className="divide-y bg-white">{list.map(h=><div key={h.adj ? 'a'+h.id : h.id} className="px-4 py-3 flex justify-between gap-3"><div className="min-w-0"><div className="font-semibold truncate">{h.title}</div><div className="text-sm text-gray-500 truncate">{h.detail}</div><div className="text-xs text-gray-400">{h.date}</div><div className="mt-1">{h.adj ? <AdjChip amount={h.amount}/> : h.local ? <span className="inline-block text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">আগের হিসাব</span> : <StatusChip s={h.status??'Success'}/>}</div>{!!onRepeat && !h.local && h.status==='Success' && h.type==='Recharge' && !!h.target && <button onClick={()=>onRepeat(h)} style={{color:G}} className="mt-1.5 text-[13px] font-bold underline">আবার recharge করুন</button>}</div><div className={`font-bold shrink-0 ${h.amount<0?'text-red-500':'text-green-600'}`}>{h.amount>0?'+':''}৳{Math.abs(h.amount)}</div></div>)}</div>
}
/** Home-only "recent History" section, placed directly under Quick Links:
 *  the newest 5 entries of the already-loaded history feed (no extra
 *  query), each row with a type icon in a small circle, amount and the
 *  usual status chip. Rows and the header link both open the full
 *  History page. */
function RecentHist({hist, go, onRefresh, refreshing}:{hist:Hist[]; go:(r:string)=>void; onRefresh:()=>void; refreshing:boolean}){
  const list = hist.slice(0,5)
  const icon = (t:string)=> t==='Recharge' ? '📱' : t==='Drive' ? '🎁' : (t==='Regular Offer' || t==='Offer') ? '📦' : t==='Billpay' ? '🧾' : t==='Order' ? '🛍️' : t==='Level Purchase' ? '💎' : t==='Add Balance' ? '💰' : t==='Transfer' ? '🔁' : t==='Adjustment' ? '💵' : '🕐'
  return <div>
    <div className="flex items-center px-4 mt-5 mb-1"><h2 className="font-bold text-lg">History</h2><button onClick={onRefresh} disabled={refreshing} aria-label="Refresh" title="Refresh" className="ml-2 w-10 h-10 rounded-full bg-gray-100 border border-gray-200 flex items-center justify-center active:scale-95 disabled:opacity-70"><span className={refreshing ? 'animate-spin inline-flex' : 'inline-flex'}><I d={P.refresh} size={20} color={G}/></span></button><button onClick={()=>go('history')} className="ml-auto text-[#2f80ed] font-bold">সব দেখুন</button></div>
    {!list.length ? <p className="px-4 py-6 text-center text-gray-400">এখনো কোনো request করা হয়নি</p> :
    <div className="divide-y bg-white">{list.map(h=><button key={h.adj ? 'a'+h.id : h.id} onClick={()=>go('history')} className="group w-full px-4 py-3 flex items-center gap-3 text-left">
      <CircleBadge size={40}><span className="text-lg leading-none">{icon(h.type)}</span></CircleBadge>
      <div className="min-w-0 flex-1"><div className="font-semibold truncate">{h.title}</div><div className="text-sm text-gray-500 truncate">{h.detail}</div><div className="text-xs text-gray-400">{h.date}</div></div>
      <div className="flex flex-col items-end gap-1 shrink-0"><span className={`font-bold ${h.amount<0?'text-red-500':'text-green-600'}`}>{h.amount>0?'+':''}৳{Math.abs(h.amount)}</span>{h.adj ? <AdjChip amount={h.amount}/> : h.local ? <span className="inline-block text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">আগের হিসাব</span> : <StatusChip s={h.status??'Success'}/>}</div>
    </button>)}</div>}
  </div>
}
/** Banner carousel shared by Home and the Recharge page: a swipeable
 *  scroll-snap row that ALSO auto-advances every ~4 seconds (looping
 *  back to the first slide). Any manual interaction (touch, pointer,
 *  wheel, dot tap) pauses the auto-advance for ~8 seconds so it never
 *  fights the user. A banner with an imageUrl renders as an image
 *  banner; one without renders as the classic text banner — both share
 *  the SAME fixed slide height, so the page never jumps while rotating.
 *  Dots show only with 2+ banners; with none the area renders nothing
 *  at all (no placeholder box), and with exactly 1 there is no
 *  auto-scroll. Only ON banners reach this component (callers filter). */
function BannerCarousel({items}:{items:BannerItem[]}){
  const trackRef = useRef<HTMLDivElement>(null)
  const pauseUntilRef = useRef(0)
  const [idx,setIdx]=useState(0)
  const count = items.length
  useEffect(()=>{ setIdx(0); trackRef.current?.scrollTo({left:0}) },[count])
  useEffect(()=>{
    if(count<2) return
    const t=setInterval(()=>{
      if(Date.now() < pauseUntilRef.current) return
      const el = trackRef.current; if(!el) return
      const w = el.clientWidth; if(!w) return
      const next = (Math.round(el.scrollLeft / w) + 1) % count
      el.scrollTo({ left: next * w, behavior: 'smooth' })
    }, 4000)
    return ()=>clearInterval(t)
  },[count])
  if(!count) return null
  const interact = ()=>{ pauseUntilRef.current = Date.now() + 8000 }
  const onScroll = ()=>{ const el = trackRef.current; if(!el) return; const w = el.clientWidth; if(w>0) setIdx(Math.max(0, Math.min(count-1, Math.round(el.scrollLeft / w)))) }
  const goTo = (i:number)=>{ interact(); const el = trackRef.current; if(el) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' }) }
  return <div className="px-3 mt-2">
    <div ref={trackRef} onScroll={onScroll} onPointerDown={interact} onTouchStart={interact} onWheel={interact}
      className="dt-noscroll flex overflow-x-auto snap-x snap-mandatory rounded-2xl" style={{ scrollbarWidth: 'none' }}>
      {items.map(b => b.imageUrl
        ? <div key={b.id} className="snap-center shrink-0 w-full h-[150px]"><img src={b.imageUrl} alt={b.text || 'Banner'} draggable={false} className="w-full h-full object-cover rounded-2xl"/></div>
        : <div key={b.id} className="snap-center shrink-0 w-full h-[150px] flex items-center justify-center text-center px-6 rounded-2xl" style={{background:b.bg}}><span className="text-green-300 font-mono text-2xl tracking-widest border border-green-500 px-4 py-2">{b.text}</span></div>)}
    </div>
    {count>1 && <div className="flex justify-center gap-2 mt-2">{items.map((b,i)=><button key={b.id} onClick={()=>goTo(i)} aria-label={`Banner ${i+1}`} className="w-2.5 h-2.5 rounded-full" style={{background: i===idx?G:'#ccc'}}/>)}</div>}
  </div>
}
/** One-line scrolling notice under the Home top bar: the latest notice,
 *  marquee-style. Renders nothing when there are no notices. */
function NoticeTicker({notices}:{notices:NoticeT[]}){
  const latest = notices[0]
  if(!latest) return null
  return <div className="mx-3 mt-2 bg-amber-50 border border-amber-200 rounded-full overflow-hidden py-1.5"><div className="dt-marquee whitespace-nowrap inline-block"><span className="text-[13px] font-semibold text-amber-800">📢 {latest.title}{latest.text?` — ${latest.text}`:''}</span></div></div>
}
function Home({phone, bal, showMain, setShowMain, showDrive, setShowDrive, hist, go, openDrawer, banners, notices, onRefresh, refreshing, quickLinks}:{phone:string; bal:Bal; showMain:boolean; setShowMain:(b:boolean)=>void; showDrive:boolean; setShowDrive:(b:boolean)=>void; hist:Hist[]; go:(r:string,t?:string)=>void; openDrawer:()=>void; banners:BannerItem[]; notices:NoticeT[]; onRefresh:()=>void; refreshing:boolean; quickLinks:QuickLinksState}){
  const anyQuick = QUICK_LINK_DEFS.some(d=>quickLinks[d.id])
  return <div><TopBar phone={phone} go={go} openDrawer={openDrawer}/>
    <NoticeTicker notices={notices}/>
    <BannerCarousel items={banners}/>
    <BalanceCards bal={bal} showMain={showMain} setShowMain={setShowMain} showDrive={showDrive} setShowDrive={setShowDrive} go={go}/>
    {anyQuick && <h2 className="px-4 font-bold text-lg mt-1 mb-2">Quick Link</h2>}
    {anyQuick && <HomeQuickTiles links={quickLinks} go={go}/>}
    <RecentHist hist={hist} go={go} onRefresh={onRefresh} refreshing={refreshing}/>
  </div>
}
function RechargePage({go, users, banners, operators}:{go:(r:string,t?:string)=>void; users:UserT[]; banners:BannerItem[]; operators:OperatorItem[]}){
  return <div>
    <div className="px-4 pt-3"><h1 className="font-bold text-lg">Recharge and Service</h1></div>
    <BannerCarousel items={banners}/>
    <h2 className="px-4 text-gray-500 font-semibold mt-4 mb-2">Quick Link <span className="text-xs font-normal">({users.length} saved user{users.length!==1?'s':''})</span></h2>
    <div className="space-y-2.5"><QuickTiles items={['Add user','My user']} go={go}/><QuickTiles items={['Recharge','Regular offer','Drive','Billpay','History']} go={go}/></div>
    <h2 className="px-4 text-gray-500 font-semibold mt-4 mb-2">Operator</h2>
    <div className="pb-4"><OperatorGrid operators={operators} pick={()=>go('topup')}/></div>
  </div>
}
/** The operator grid, kept as a section of the Recharge & Service page.
 *  Tapping an operator no longer selects or forces it — it just opens
 *  Topup, where the operator is auto-detected from the number's prefix. */
function OperatorGrid({pick, operators}:{pick:()=>void; operators:OperatorItem[]}){
  return <div className="grid grid-cols-4 gap-2.5 p-3">
    {operators.map(op=>{ const logo = OPERATOR_LOGOS[op.logoKey || op.name]; return <button key={op.slug} onClick={pick} className="group cursor-pointer bg-white border border-gray-200 rounded-lg py-5 px-1 flex flex-col items-center gap-2 min-h-[110px] justify-center">
      {op.name==='Robi+Airtel Family' && OPERATOR_LOGOS['Robi'] && OPERATOR_LOGOS['Airtel']
        ? <CircleBadge size={64}><span className="flex items-center justify-center gap-0.5 w-full h-full px-1.5"><img src={OPERATOR_LOGOS['Robi']} alt="Robi" className="max-h-[60%] max-w-[46%] object-contain"/><img src={OPERATOR_LOGOS['Airtel']} alt="Airtel" className="max-h-[60%] max-w-[46%] object-contain"/></span></CircleBadge>
        : logo
        ? <CircleBadge size={64}><img src={logo} alt={op.name} className="max-w-[72%] max-h-[72%] object-contain"/></CircleBadge>
        : <span className={`w-16 h-16 rounded-full flex items-center justify-center font-extrabold text-white text-base shrink-0 ${CIRCLE_FX}`} style={{background: op.name==='GP'?'#00a9e0':op.name==='Robi'?'#ed1c24':op.name==='Airtel'?'#e40000':op.name==='Banglalink'?'#f26522':'#0e9f8a'}}>{op.name.slice(0,2).toUpperCase()}</span>}
      <span className="text-[13px] text-[#1e3a5f] font-medium text-center leading-tight">{op.name}</span></button>})}
  </div>
}
const RECHARGE_PREFIXES = ['013','014','015','016','017','018','019']
function Topup({operators, back, bal, done, say, verify, initNum, initAmt, contacts, pastReqs}:{operators:OperatorItem[]; back:()=>void; bal:Bal; done:(amt:number,num:string,op:string)=>boolean; say:(m:string)=>void; verify:(pin:string)=>Promise<boolean>; initNum?:string; initAmt?:string; contacts?:UserT[]; pastReqs?:Req[]}){
  const [num,setNum]=useState(initNum ?? ''); const [amt,setAmt]=useState(initAmt ?? '20'); const [step,setStep]=useState(1); const [pin,setPin]=useState('')
  const [showContacts,setShowContacts]=useState(false)
  const [amtTouched,setAmtTouched]=useState(false)
  // No operator chooser for recharge: the operator is auto-detected from
  // the number's prefix as the user types (013/017 GP, 018 Robi, 016
  // Airtel, 014/019 Banglalink, 015 Teletalk — shared prefixes resolve to
  // their primary owner via detectOperatorLabel, so 013 shows GP rather
  // than Skitto and 014 shows Banglalink rather than RYZE).
  // Type-to-match suggestions (Rasel's spec): while the user types, the
  // numbers they sent Recharge / Drive / Regular Offer requests to in
  // the last 30 days whose normalised 01… form starts with the typed
  // digits — most recently used first, at most 3, in one row directly
  // under the input. Nothing shows before 3 digits are typed, when
  // nothing matches, or for the number already fully typed (tapping a
  // suggestion fills it, which then excludes itself). The requests prop
  // is already the user's own feed — no extra query.
  const suggestions = useMemo(()=>{
    const typed = normalizeMobile(num)
    if(typed.length<3) return []
    const cutoff = Date.now() - 30*24*60*60*1000
    const latest = new Map<string, number>()
    for(const r of pastReqs ?? []){
      if(r.type!=='Recharge' && r.type!=='Drive' && r.type!=='Regular Offer') continue
      const t = normalizeMobile((r.target ?? '').trim())
      if(t.length!==11 || !t.startsWith('01')) continue
      const when = reqTimeOf(r)
      if(!when || when<cutoff) continue
      if(when>(latest.get(t) ?? 0)) latest.set(t, when)
    }
    return [...latest.entries()].sort((a,b)=>b[1]-a[1]).map(([t])=>t)
      .filter(t=>t.startsWith(typed) && t!==typed).slice(0,3)
  },[pastReqs, num])
  const numNorm = normalizeMobile(num)
  const prefix = numNorm.slice(0,3)
  const numOk = numNorm.length===11 && RECHARGE_PREFIXES.includes(prefix)
  const detectedLabel = RECHARGE_PREFIXES.includes(prefix) ? detectOperatorLabel(num) : ''
  const detectedItem = detectedLabel ? operators.find(o=>o.name===detectedLabel) : undefined
  const detectedName = detectedItem?.name ?? detectedLabel
  const detectedLogo = detectedItem ? OPERATOR_LOGOS[detectedItem.logoKey || detectedItem.name] : (detectedLabel ? OPERATOR_LOGOS[detectedLabel] : undefined)
  // Next stays disabled until BOTH hold: an 11-digit number starting with
  // one of the recharge prefixes, and an amount of ৳20 or more.
  const amtOk = amt.trim()!=='' && Number.isFinite(+amt) && +amt>=20
  const canNext = numOk && amtOk
  const next=()=>{ if(!canNext) return; setNum(numNorm); setStep(2) }
  return <div className="pb-20"><Head title="Topup" back={back}/>
    {showContacts && <div className="fixed inset-0 z-[80] flex items-center justify-center px-4"><div className="absolute inset-0 bg-black/50" onClick={()=>setShowContacts(false)}/>
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-[360px] p-5 space-y-2 max-h-[80dvh] overflow-y-auto">
        <h2 className="font-bold text-lg">Saved contacts থেকে নম্বর নিন</h2>
        {(contacts??[]).map((c,i)=><button key={i} onClick={()=>{ setNum(normalizeMobile(c.mobile)); setShowContacts(false) }} className="w-full text-left bg-gray-50 hover:bg-gray-100 rounded-xl px-4 py-3"><b>{c.name}</b><div className="text-sm text-gray-500">{c.mobile}</div></button>)}
        <button onClick={()=>setShowContacts(false)} className="w-full text-gray-500 py-1">বাতিল</button>
      </div></div>}
    {step===1 && <><div className="m-3 bg-white rounded-2xl shadow p-4">
      <div className="flex justify-between items-center"><span className="font-bold text-[#1e3a5f]">Mobile number {detectedName?`• ${detectedName}`:''}</span><I d={P.plus} size={26}/></div>
      <div className="flex gap-2 mt-3 items-center"><span className="w-[46px] h-[46px] shrink-0 border border-gray-200 rounded-lg bg-white flex items-center justify-center overflow-hidden">{detectedLogo ? <img src={detectedLogo} alt={detectedName} className="max-w-[78%] max-h-[78%] object-contain"/> : <I d={P.phone} size={24} color="#9ca3af"/>}</span><input value={num} onChange={e=>setNum(e.target.value)} placeholder="01XXXXXXXXX" inputMode="tel" className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-3 text-[16px]"/><ContactButton apply={setNum} unavailable={()=>{ if(contacts && contacts.length) setShowContacts(true); else say('এই browser-এ contact থেকে নম্বর নেওয়া যাচ্ছে না — নম্বরটি লিখে দিন।') }}/></div>
      {suggestions.length>0 && <div className="mt-3 flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5">{suggestions.map(n=>{ const lg = OPERATOR_LOGOS[detectOperatorLabel(n)]; return <button key={n} type="button" onClick={()=>setNum(n)} className="flex items-center gap-1.5 border border-gray-300 rounded-full pl-2 pr-3 py-1.5 text-sm font-semibold text-gray-700 bg-white active:scale-95 shrink-0">{lg && <img src={lg} alt="" className="h-4 w-4 object-contain"/>}{n}</button> })}</div>}
      {num.trim()!=='' && !numOk && <p className="text-red-600 text-[13px] font-semibold mt-2">নম্বরটি 11 digit হতে হবে এবং 013, 014, 015, 016, 017, 018 বা 019 দিয়ে শুরু হতে হবে</p>}
      <div className="flex gap-2 mt-3"><input value={amt} onChange={e=>{ setAmt(e.target.value); setAmtTouched(true) }} inputMode="numeric" className="w-[38%] border border-gray-300 rounded-lg px-3 py-3"/>
      {[20,49,100,150].map(v=><button key={v} onClick={()=>{ setAmt(String(v)); setAmtTouched(true) }} className="flex-1 bg-[#00a8e8] text-white font-bold rounded-xl py-3">{v}</button>)}</div>
      {amtTouched && !amtOk && <p className="text-red-600 text-[13px] font-semibold mt-2">কমপক্ষে ৳20 recharge করতে হবে</p>}
    </div>
    <div className="flex justify-end px-4"><button onClick={next} disabled={!canNext} className="bg-white shadow rounded-full px-8 py-3 font-bold disabled:opacity-50">Next</button></div>
    <div className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] z-30"><button onClick={next} disabled={!canNext} style={{background:G}} className="w-full text-white font-bold py-4 flex justify-between px-5 disabled:opacity-60"><span>Next</span><span>➤</span></button></div></>}
    {step===2 && <div className="m-3 bg-white rounded-2xl shadow p-5 space-y-4">
      <h2 className="font-bold text-lg">Confirm Recharge</h2>
      <p className="text-sm text-gray-600">Number: <b>{num}</b><br/>Operator: <b>{detectedName||'—'}</b><br/>Amount: <b>৳{amt}</b><br/>Main balance: ৳{availMain(bal)}</p>
      {+amt > availMain(bal) && <p className="text-sm font-semibold bg-red-50 border border-red-200 text-red-600 rounded-xl px-3 py-2.5">আপনার available balance ৳{availMain(bal)} — এই amount ({amt?`৳${amt}`:''}) পাঠানো যাবে না।</p>}
      <input value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="Enter your 4-digit PIN" type="password" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3"/>
      <button onClick={async ()=>{ if(!numOk){ setStep(1); return } if(pin.length<4){say('Enter a 4-digit PIN'); return} const ok = await verify(pin); if(!ok){ say('Wrong PIN'); return } done(+amt, numNorm, detectedName) }} disabled={+amt > availMain(bal)} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3.5 disabled:opacity-50">Send Request</button>
      <button onClick={()=>setStep(1)} className="w-full text-gray-500">Back</button>
    </div>}
  </div>
}
function OfferList({title, offers, back, bal, buy, useDrive}:{title:string; offers:Offer[]; back:()=>void; bal:Bal; buy:(o:Offer)=>void; useDrive?:boolean}){
  const [q,setQ]=useState(''); const list=offers.filter(o=>(o.title+o.op).toLowerCase().includes(q.toLowerCase()))
  return <div><Head title={title} back={back}/>
    <div className="px-3 pt-3"><input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search offers…" className="w-full border border-gray-300 rounded-full px-4 py-2.5 bg-white"/></div>
    <p className="px-4 text-sm text-gray-500 mt-2">{useDrive?`Drive balance: ৳${availDrive(bal)}`:`Main balance: ৳${availMain(bal)}`}</p>
    {!list.length && <p className="text-center text-gray-400 py-14 text-lg">No items to display</p>}
    <div className="p-3 space-y-2.5">{list.map(o=><div key={o.id} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 flex justify-between gap-3"><div className="min-w-0"><div className="font-bold">{o.title}</div><div className="text-sm text-gray-500">{o.op} • Validity {o.validity}</div></div><div className="text-right shrink-0"><div className="font-extrabold" style={{color:G}}>৳{effPrice(o)}</div><button onClick={()=>buy(o)} style={{background:G}} className="text-white text-sm font-bold px-4 py-1.5 rounded-full mt-1">Request</button></div></div>)}</div></div>
}
/** Operator-first step for Drive / Regular Offer: shows only the operators
 *  that actually have at least one active pack/offer, so the user picks an
 *  operator first and then sees just that operator's list. Catalogue
 *  operators come first (with their logos); any pack whose `op` name is not
 *  in the catalogue is appended so no pack is ever unreachable. */
function OfferChooser({title, operators, items, back, pick}:{title:string; operators:OperatorItem[]; items:OfferItem[]; back:()=>void; pick:(name:string)=>void}){
  const norm=(s:string)=>s.trim().toLowerCase()
  const active=items.filter(i=>i.active!==false)
  const seen=new Set<string>()
  const tiles:{key:string; name:string; logoKey:string; count:number}[]=[]
  operators.filter(o=>o.active!==false).forEach(o=>{
    const count=active.filter(i=>norm(i.op)===norm(o.name)).length
    if(count>0){ tiles.push({key:o.slug, name:o.name, logoKey:o.logoKey||o.name, count}); seen.add(norm(o.name)) }
  })
  active.forEach(i=>{
    const k=norm(i.op)
    if(k && !seen.has(k)){ seen.add(k); tiles.push({key:'x-'+k, name:i.op, logoKey:OPERATOR_LOGOS[i.op]?i.op:'', count:active.filter(x=>norm(x.op)===k).length}) }
  })
  const noun=title==='Drive'?'drive pack':'offer'
  return <div><Head title={title} back={back}/>
    <p className="px-4 pt-3 text-[15px] text-gray-600">Operator বেছে নিন — তারপর শুধু ওই operator-এর {noun} গুলো দেখুন।</p>
    {!tiles.length && <p className="text-center text-gray-400 py-14 text-lg">No items to display</p>}
    <div className="grid grid-cols-3 gap-2.5 p-3">{tiles.map(t=>{ const logo=OPERATOR_LOGOS[t.logoKey]; return <button key={t.key} onClick={()=>pick(t.name)} className="group cursor-pointer bg-white border border-gray-200 rounded-xl py-4 px-1 flex flex-col items-center gap-1.5 shadow-sm min-h-[108px] justify-center">
      {t.name==='Robi+Airtel Family' && OPERATOR_LOGOS['Robi'] && OPERATOR_LOGOS['Airtel']
        ? <CircleBadge size={60}><span className="flex items-center justify-center gap-0.5 w-full h-full px-1.5"><img src={OPERATOR_LOGOS['Robi']} alt="Robi" className="max-h-[58%] max-w-[46%] object-contain"/><img src={OPERATOR_LOGOS['Airtel']} alt="Airtel" className="max-h-[58%] max-w-[46%] object-contain"/></span></CircleBadge>
        : logo ? <CircleBadge size={60}><img src={logo} alt={t.name} className="max-w-[72%] max-h-[72%] object-contain"/></CircleBadge>
        : <span className={`w-[60px] h-[60px] rounded-full flex items-center justify-center font-extrabold text-white text-base shrink-0 ${CIRCLE_FX}`} style={{background:'#0e9f8a'}}>{t.name.slice(0,2).toUpperCase()}</span>}
      <span className="text-[13px] text-[#1e3a5f] font-medium text-center leading-tight">{t.name}</span>
      <span className="text-[11px] text-gray-400">{t.count} {title==='Drive'?'pack':'offer'}{t.count===1?'':'s'}</span></button>})}
    </div></div>
}
/** One operator's Drive packs / Regular Offers: a search box (matches
 *  title, operator, validity, price and category text, so "30GB",
 *  "মিনিট" or "500" style queries work), an always-visible fixed
 *  category tab row (All · Internet · Minutes · Bundles · Call Rate ·
 *  Combo — categories read via effectiveCategory(), which derives one
 *  from the title when none is stored), and reference-style cards: a
 *  "discount: ৳X" badge at the top-right (muted when 0), the operator
 *  logo at the left, title, an orange price line, an optional category
 *  chip, a green-outline "buy ৳{effective}" button (effective = price −
 *  discount — that is what gets charged), a bottom row with clock +
 *  validity, and an expand chevron revealing the full details. Buy
 *  starts the usual number-entry → prefix validation → PIN → hold
 *  purchase flow. */
function OperatorOfferList({title, op, operators, offers, back, bal, buy, useDrive}:{title:string; op:string; operators:OperatorItem[]; offers:Offer[]; back:()=>void; bal:Bal; buy:(o:Offer)=>void; useDrive?:boolean}){
  const [q,setQ]=useState('')
  const [cat,setCat]=useState('All')
  const [openId,setOpenId]=useState<number|null>(null)
  const needle = q.trim().toLowerCase()
  const list=offers.filter(o=>{
    const ec = effectiveCategory(o)
    if(cat!=='All' && ec!==cat) return false
    if(!needle) return true
    return `${o.title} ${o.op} ${o.validity} ${o.price} ${ec ?? ''}`.toLowerCase().includes(needle)
  })
  const item=operators.find(o=>o.name.trim().toLowerCase()===op.trim().toLowerCase())
  const logo=(item?OPERATOR_LOGOS[item.logoKey||item.name]:undefined)||OPERATOR_LOGOS[op]
  const tabCls = (on:boolean)=>`px-3 py-1.5 rounded-full text-[13px] font-bold border whitespace-nowrap ${on?'text-white border-transparent':'bg-white border-gray-300 text-gray-600'}`
  return <div><Head title={`${title} — ${op}`} back={back}/>
    <div className="px-3 pt-3"><input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search offers…" className="w-full border border-gray-300 rounded-full px-4 py-2.5 bg-white"/></div>
    <div className="flex gap-1.5 px-3 pt-2.5 overflow-x-auto no-scrollbar">{['All',...OFFER_CATEGORIES].map(c=><button key={c} onClick={()=>setCat(c)} className={tabCls(cat===c)} style={cat===c?{background:G}:{}}>{c}</button>)}</div>
    <p className="px-4 text-sm text-gray-500 mt-2">{useDrive?`Drive balance: ৳${availDrive(bal)}`:`Main balance: ৳${availMain(bal)}`}</p>
    {!list.length && (cat!=='All' && !needle
      ? <p className="text-center text-gray-400 py-14 text-lg">এই category-তে এখন কোনো offer নেই</p>
      : <p className="text-center text-gray-400 py-14 text-lg">No items to display</p>)}
    <div className="p-3 space-y-2.5">{list.map(o=>{ const eff=effPrice(o); const disc=o.discount ?? 0; const ec=effectiveCategory(o); const open=openId===o.id; return <div key={o.id} className="relative overflow-hidden bg-white rounded-2xl shadow-sm border border-gray-100 p-3.5 pt-6">
      <span className={`absolute top-0 right-0 text-[11px] font-bold px-2.5 py-1 rounded-bl-xl ${disc>0?'text-white':'bg-gray-100 text-gray-400'}`} style={disc>0?{background:'#8f97e8'}:{}}>discount: ৳{disc}</span>
      <div className="flex items-center gap-3">
        <span className="w-12 h-12 shrink-0 rounded-xl bg-gray-50 border border-gray-200 flex items-center justify-center overflow-hidden">{logo ? <img src={logo} alt={op} className="max-w-[82%] max-h-[82%] object-contain"/> : <span className="font-extrabold text-sm" style={{color:G}}>{op.slice(0,2).toUpperCase()}</span>}</span>
        <div className="flex-1 min-w-0">
          <div className="font-bold leading-snug">{o.title}</div>
          <div className="text-sm font-semibold text-orange-500">price: ৳{o.price}</div>
          {!!ec && <span className="inline-block mt-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full text-white" style={{background:'#8f97e8'}}>{ec}</span>}
        </div>
        <button onClick={()=>buy(o)} className="shrink-0 font-bold px-4 py-2.5 rounded-xl border-2 bg-white active:scale-95" style={{borderColor:G, color:G}}>buy ৳{eff}</button>
      </div>
      <div className="flex items-center gap-1.5 mt-3">
        <I d={P.clock} size={16} color={G}/><span className="text-[13px] font-semibold" style={{color:G}}>{o.validity || '—'}</span>
        <span className="flex-1"/>
        <button onClick={()=>setOpenId(open?null:o.id)} aria-label="Toggle details" className="w-8 h-8 -my-1 flex items-center justify-center text-gray-400 text-lg leading-none">{open?'∧':'∨'}</button>
      </div>
      {open && <div className="mt-2 pt-2.5 border-t border-gray-100 text-sm text-gray-600 space-y-1">
        <div className="font-semibold text-gray-800">{o.title}</div>
        <div>Operator: {o.op}{ec?` • ${ec}`:''}</div>
        <div>মেয়াদ: {o.validity || '—'}</div>
        {disc>0
          ? <div>Price ৳{o.price} − Discount ৳{disc} = <b style={{color:G}}>৳{eff}</b></div>
          : <div>Price: <b style={{color:G}}>৳{o.price}</b></div>}
      </div>}
    </div>})}</div></div>
}
/** Category emoji for a biller, matched from its op/title (electricity,
 *  gas, water, internet, fallback bill) — shared by the biller chooser
 *  rows and the form's header card. */
function billerIconOf(b: BillerItem): string {
  const hay = (b.op + ' ' + b.title).toLowerCase()
  return /electric|palli|desco|dpdc|nesco|bijli/.test(hay) ? '⚡' : /gas|titas/.test(hay) ? '🔥' : /water|wasa|pani/.test(hay) ? '💧' : /internet|broadband|wifi/.test(hay) ? '🌐' : '🧾'
}
/** A biller's official logo (looked up by its logoKey) shown at the
 *  given size, or — for billers without one, e.g. admin-added ones —
 *  the category emoji in a circular badge, as before. */
function BillerMark({b, size}:{b:BillerItem; size:number}){
  const logo = BILLER_LOGOS[b.logoKey || '']
  if(logo) return <img src={logo} alt={b.title} style={{width:size, height:size}} className="object-contain shrink-0"/>
  return <CircleBadge size={size}><span style={{fontSize: Math.round(size*0.46)}} className="leading-none">{billerIconOf(b)}</span></CircleBadge>
}
/** Guided bill-pay flow, following the reference bill-pay screens:
 *  pick a biller from a logo grid (chooser), then ধাপ ১ — one clean
 *  form card collecting exactly Bill number, Bill amount, Mobile
 *  number, Note (optional) and Month Name (a selector of the last 12
 *  months in Bangla, current month preselected) — behind a sticky
 *  "পরিশোধ: ৳X / Next" bar — then ধাপ ২ — a receipt-style review;
 *  Confirm opens the existing PIN modal and the request submits with
 *  the same hold as before. Prepaid/Postpaid are separate biller
 *  entries (e.g. "Palli Bidyut (prepaid)"), so there is no meter-type
 *  question in the form — the chosen biller carries the type. The
 *  bill number is remembered per biller and the mobile number is
 *  prefilled with the user's own mobile. */
function Billpay({back, bal, pay, say, billers, phone}:{back:()=>void; bal:Bal; pay:(t:string,amt:number,acc:string,extra:{month:string;smsNumber:string;note:string})=>void; say:(m:string)=>void; billers:BillerItem[]; phone:string}){
  const monthOptions = useMemo(recentMonths, [])
  const [sel,setSel]=useState<BillerItem|null>(null); const [step,setStep]=useState(1)
  const [amt,setAmt]=useState(''); const [acc,setAcc]=useState('')
  const [month,setMonth]=useState(monthOptions[0].value); const [note,setNote]=useState(''); const [sms,setSms]=useState(phone)
  const [touched,setTouched]=useState<{acc?:boolean; amt?:boolean; sms?:boolean}>({})
  // Last account/meter number this user paid each biller with, kept in
  // localStorage keyed by user phone + biller id, so coming back to the
  // same biller prefills it (and offers it as an "আগের নম্বর" chip).
  const lastAccKey = (b: BillerItem) => `${phone}:${b.id}`
  const lastAccFor = (b: BillerItem): string => load<Record<string,string>>('dt_bill_last_acc', {})[lastAccKey(b)] ?? ''
  const rememberAcc = (b: BillerItem, value: string) => { const all = load<Record<string,string>>('dt_bill_last_acc', {}); all[lastAccKey(b)] = value; save('dt_bill_last_acc', all) }
  const pick = (b: BillerItem) => { setSel(b); setStep(1); setTouched({}); setAcc(lastAccFor(b)) }
  if(!sel) return <div><Head title="Billpay" back={back}/><div className="p-3 grid grid-cols-3 gap-2.5">{billers.map(b=> <button key={b.id} onClick={()=>pick(b)} className="group cursor-pointer bg-white rounded-2xl shadow-sm border border-gray-200 p-3 flex flex-col items-center justify-center gap-2 text-center min-h-[132px]"><BillerMark b={b} size={56}/><span className="min-w-0"><span className="block font-bold text-[13px] leading-tight">{b.title}</span><span className="block text-[11px] text-gray-400 mt-0.5">{b.op}</span></span></button>)}</div></div>
  const lastAcc = lastAccFor(sel)
  const smsTrim = sms.trim()
  const smsCheck = smsTrim ? validateTargetNumber(smsTrim) : null
  const smsInvalid = !(smsCheck && smsCheck.ok)
  const smsError = !touched.sms ? '' : smsTrim === '' ? 'Mobile নম্বরটি দিন' : (smsCheck && !smsCheck.ok ? smsCheck.error : '')
  const accInvalid = acc.trim() === ''
  const amtInvalid = amt.trim() === '' || !Number.isFinite(+amt) || +amt <= 0
  const formOk = !accInvalid && !amtInvalid && !smsInvalid
  const confirm = () => {
    const v = validateTargetNumber(smsTrim)
    if(!v.ok){ say('Mobile নম্বরটি সঠিক নয় — ' + v.error); setStep(1); return }
    rememberAcc(sel, acc.trim())
    pay(sel.title, +amt, acc, { month, smsNumber: v.number, note: note.trim() })
  }
  const reviewRows: [string, string][] = [
    ['Biller', sel.title],
    ['Bill number', acc],
    ['Mobile number', smsCheck && smsCheck.ok ? smsCheck.number : smsTrim],
    ['Month', bnMonthLabel(month)],
    ['Note', note.trim() || '—'],
  ]
  return <div className="pb-28"><Head title="Billpay" back={step===2 ? ()=>setStep(1) : ()=>setSel(null)}/>
    <div className="mx-3 mt-3 bg-white rounded-2xl shadow-sm border border-gray-100 p-4 flex items-center gap-3">
      <BillerMark b={sel} size={52}/>
      <div className="min-w-0">
        <div className="font-bold leading-tight truncate">{sel.title}</div>
        <div className="text-sm text-gray-500">{sel.op} • Main balance: ৳{availMain(bal)}</div>
        <div className="text-[13px] font-bold mt-0.5" style={{color:G}}>{step===1 ? 'ধাপ ১ / ২ — বিলের তথ্য' : 'ধাপ ২ / ২ — ঠিক আছে কিনা দেখে নিন'}</div>
      </div>
    </div>
    {step===1 && <div className="m-3 bg-white rounded-2xl shadow p-5 space-y-4">
      <div>
        <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><I d={P.hash} size={16}/> Bill number</label>
        <input value={acc} onChange={e=>setAcc(e.target.value)} onBlur={()=>setTouched(t=>({...t, acc:true}))} placeholder="Bill number" className="mt-1.5 w-full border border-gray-300 rounded-xl px-4 py-3 text-[16px]"/>
        {!!lastAcc && lastAcc!==acc && <button type="button" onClick={()=>setAcc(lastAcc)} className="mt-2 inline-flex items-center gap-1.5 border rounded-full pl-2.5 pr-3 py-1.5 text-sm font-semibold active:scale-95" style={{borderColor:G, color:G}}><I d={P.clock} size={14}/> আগের নম্বর: {lastAcc}</button>}
        {touched.acc && accInvalid
          ? <p className="text-red-600 text-[13px] font-semibold mt-1.5">Bill নম্বরটি দিন</p>
          : <p className="text-[13px] text-gray-400 mt-1.5">আপনার বিলের কাগজে থাকা নম্বরটি দিন</p>}
      </div>
      <div>
        <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><I d={P.wallet} size={16}/> Bill amount</label>
        <div className="relative mt-1.5">
          <span className="absolute left-4 top-1/2 -translate-y-1/2 font-extrabold text-gray-500 text-lg">৳</span>
          <input value={amt} onChange={e=>setAmt(e.target.value)} onBlur={()=>setTouched(t=>({...t, amt:true}))} placeholder="0" inputMode="numeric" className="w-full border border-gray-300 rounded-xl pl-9 pr-4 py-3 text-lg font-bold"/>
        </div>
        {touched.amt && amtInvalid
          ? <p className="text-red-600 text-[13px] font-semibold mt-1.5">সঠিক পরিমাণ দিন</p>
          : <p className="text-[13px] text-gray-400 mt-1.5">বিলের পরিমাণ হুবহু দিন</p>}
      </div>
      <div>
        <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><I d={P.smartphone} size={16}/> Mobile number</label>
        <div className="flex gap-2 mt-1.5 items-center"><input value={sms} onChange={e=>setSms(e.target.value)} onBlur={()=>setTouched(t=>({...t, sms:true}))} placeholder="01XXXXXXXXX" inputMode="tel" className="flex-1 min-w-0 border border-gray-300 rounded-xl px-4 py-3 text-[16px]"/><ContactButton apply={setSms} unavailable={()=>say('এই browser-এ contact থেকে নম্বর নেওয়া যাচ্ছে না — নম্বরটি লিখে দিন।')}/></div>
        {!!smsError
          ? <p className="text-red-600 text-[13px] font-semibold mt-1.5">{smsError}</p>
          : <p className="text-[13px] text-gray-400 mt-1.5">বিলের confirmation SMS এই নম্বরে যাবে</p>}
      </div>
      <div>
        <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><I d={P.notes} size={16}/> Note <span className="text-gray-400 font-normal">(optional)</span></label>
        <input value={note} onChange={e=>setNote(e.target.value)} placeholder="Note" className="mt-1.5 w-full border border-gray-300 rounded-xl px-4 py-3 text-[16px]"/>
      </div>
      <div>
        <label className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><I d={P.calendar} size={16}/> Month Name</label>
        <select value={month} onChange={e=>setMonth(e.target.value)} className="mt-1.5 w-full border border-gray-300 rounded-xl px-4 py-3 bg-white text-[16px]">
          {monthOptions.map(m=> <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
    </div>}
    {step===2 && <div className="m-3 bg-white rounded-2xl shadow p-5">
      <div className="flex items-center gap-2 pb-1"><I d={P.check} size={20}/><h2 className="font-bold text-lg">ঠিক আছে কিনা দেখে নিন</h2></div>
      {reviewRows.map(([k,v])=> <div key={k} className="flex justify-between gap-3 py-2.5 border-b border-dashed border-gray-200"><span className="text-sm text-gray-500 shrink-0">{k}</span><span className="font-bold text-right break-all">{v}</span></div>)}
      <div className="flex justify-between items-center pt-4"><span className="font-bold text-gray-700">মোট পরিশোধ</span><span className="text-2xl font-extrabold" style={{color:G}}>৳{+amt || 0}</span></div>
      <p className="text-[13px] text-gray-400 mt-2">Confirm করলেই আপনার PIN চাইবে — তারপর request টি পাঠানো হবে।</p>
    </div>}
    <div className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] z-40 bg-white border-t border-gray-200 shadow-[0_-4px_16px_rgba(0,0,0,0.07)] px-4 flex items-center gap-3" style={{paddingTop:12, paddingBottom:'max(12px, env(safe-area-inset-bottom))'}}>
      {step===1 ? <>
        <div className="flex-1 min-w-0"><div className="text-[12px] text-gray-400 font-semibold leading-tight">পরিশোধ</div><div className="font-extrabold text-lg leading-tight">৳{amt.trim() && Number.isFinite(+amt) ? +amt : 0}</div></div>
        <button onClick={()=>setStep(2)} disabled={!formOk} style={{background:G}} className="text-white font-bold rounded-full px-8 py-3 disabled:opacity-50 active:scale-95">Next</button>
      </> : <>
        <button onClick={()=>setStep(1)} className="flex-1 font-bold text-gray-600 border-2 border-gray-300 rounded-full py-3 active:scale-95">পেছনে গিয়ে ঠিক করুন</button>
        <button onClick={confirm} style={{background:G}} className="flex-1 text-white font-bold rounded-full py-3 active:scale-95">Confirm করুন</button>
      </>}
    </div>
  </div>
}
function AddBalance({back, pick, methods}:{back:()=>void; pick:(m:PayMethodItem)=>void; methods:PayMethodItem[]}){
  return <div className="bg-[#7c3aed] min-h-[100dvh] -mb-[76px] pb-6"><div className="flex flex-col items-center pt-6"><Logo size={92}/></div>
    <div className="bg-white rounded-t-3xl mt-4 overflow-hidden mx-0"><div className="bg-[#2196f3] text-white text-center py-3 font-bold text-lg">নরমাল পেমেন্ট</div>
    {methods.length===0
      ? <p className="p-8 text-center text-gray-500 font-semibold leading-relaxed">এখন কোনো payment method চালু নেই।<br/>Helpline-এ যোগাযোগ করুন।</p>
      : <div className="grid grid-cols-2 gap-y-8 gap-x-2 p-5">{methods.map(m=>{ const logo=PAYMENT_METHOD_LOGOS[m.name]; const parts=m.name.trim().split(/\s+/); const last=(parts[parts.length-1]||'').toLowerCase(); const hasQual=parts.length>1 && (last==='personal'||last==='agent'||last==='manual'); const mainName=hasQual?parts.slice(0,-1).join(' '):m.name; const sub=hasQual?parts[parts.length-1]:''; return <button key={m.slug} onClick={()=>pick(m)} className="group cursor-pointer flex flex-col items-center"><CircleBadge size={92}>{logo ? <img src={logo} alt={m.name} className="max-w-[74%] max-h-[74%] object-contain"/> : <span className="font-extrabold text-[#7c3aed] text-center leading-tight px-2" style={{fontSize: mainName.length>8?13:16}}>{mainName}</span>}</CircleBadge><span className="font-extrabold text-[17px] text-center leading-tight mt-2.5">{mainName}</span>{sub && <span className="text-[13px] text-gray-500 font-medium leading-tight">{sub}</span>}</button> })}</div>}
    <button onClick={back} className="block mx-auto mb-5 text-gray-500 underline">Back</button></div></div>
}

// ── Add Balance step flow ────────────────────────────────────────────────────
// Step 1: amount on a brand-coloured screen. Step 2: send-money instructions
// in Bangla (our own wording) + Transaction ID / sender number, submitted as
// a manual request (verified by our team — nothing is auto-verified).
// Step 3: confirmation. Brand colours / USSD codes are facts per brand.
type BrandInfo = { label: string; color: string; dark: string; ussd?: string }
function brandOf(methodName: string): BrandInfo {
  const n = methodName.toLowerCase()
  if (n.includes('bkash')) return { label: 'bKash', color: '#e2136e', dark: '#9d0d4b', ussd: '*247#' }
  if (n.includes('nagad')) return { label: 'Nagad', color: '#f6921e', dark: '#b45f06', ussd: '*167#' }
  if (n.includes('rocket')) return { label: 'Rocket', color: '#8c3494', dark: '#5e2364', ussd: '*322#' }
  if (n.includes('upay')) return { label: 'Upay', color: '#00a651', dark: '#006e35', ussd: '*268#' }
  return { label: methodName, color: G, dark: '#007a0e' }
}
async function copyText(text: string, say: (m: string) => void) {
  try { await navigator.clipboard.writeText(text); say('নম্বরটি copy হয়েছে') }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select()
    try { document.execCommand('copy'); say('নম্বরটি copy হয়েছে') } catch { say('Copy হয়নি — নম্বরটি দেখে লিখে নিন') }
    document.body.removeChild(ta)
  }
}
function AddBalancePay({method, back, say, goHome, submit}:{method:PayMethodItem; back:()=>void; say:(m:string)=>void; goHome:()=>void; submit:(amt:number, senderNumber:string, trxId:string, done:()=>void)=>void}){
  const brand = brandOf(method.name)
  const logo = PAYMENT_METHOD_LOGOS[method.name]
  const [step, setStep] = useState<'amount'|'pay'|'done'>('amount')
  const [amt, setAmt] = useState('')
  const [trx, setTrx] = useState('')
  const [sender, setSender] = useState('')
  const number = (method.number ?? '').trim()
  const grad = `linear-gradient(165deg, ${brand.color} 0%, ${brand.dark} 100%)`
  const logoCircle = (size: number) => <span className="rounded-full bg-white shadow-lg flex items-center justify-center overflow-hidden shrink-0" style={{width:size, height:size, border:`3px solid ${brand.color}`}}>{logo ? <img src={logo} alt={method.name} className="max-w-[78%] max-h-[78%] object-contain"/> : <span className="font-extrabold text-center leading-tight px-1" style={{color:brand.color, fontSize:size*0.2}}>{brand.label}</span>}</span>

  if(step==='done'){
    return <div className="min-h-[100dvh] -mb-[76px] bg-white flex flex-col">
      <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
        <span className="w-20 h-20 rounded-full flex items-center justify-center" style={{background:'#e8f9ec'}}><I d={P.check} size={44} color={G}/></span>
        <h1 className="text-[22px] font-extrabold mt-4">Request পাঠানো হয়েছে</h1>
        <p className="text-gray-500 mt-1">আপনার Add Balance request টি আমরা পেয়েছি।</p>
        <div className="w-full bg-gray-50 border border-gray-200 rounded-2xl p-4 mt-5 text-left space-y-1.5 text-[15px]">
          <div className="flex justify-between gap-3"><span className="text-gray-500">Method</span><b>{method.name}</b></div>
          <div className="flex justify-between gap-3"><span className="text-gray-500">Amount</span><b>৳{amt}</b></div>
          <div className="flex justify-between gap-3"><span className="text-gray-500">Transaction ID</span><b className="break-all text-right">{trx}</b></div>
          <div className="flex justify-between gap-3"><span className="text-gray-500">Sender number</span><b>{sender}</b></div>
        </div>
        <p className="text-sm text-gray-500 mt-4 leading-relaxed">আমাদের টিম যাচাই করার পর আপনার main balance-এ টাকা যোগ হয়ে যাবে। ততক্ষণ request টি <b>History</b>-তে <b>Pending</b> অবস্থায় দেখতে পারবেন।</p>
        <p className="text-sm font-semibold text-gray-600 mt-3 leading-relaxed">যাচাই শেষ হলেই balance যোগ হয়ে যাবে — সাধারণত কিছুক্ষণের মধ্যেই হয়।</p>
      </div>
      <div className="p-4"><button onClick={goHome} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3.5">Home-এ ফিরুন</button></div>
    </div>
  }

  if(step==='amount'){
    return <div className="min-h-[100dvh] -mb-[76px] flex flex-col" style={{background:grad}}>
      <div className="px-3 pt-3"><button onClick={back} aria-label="Back" className="text-white"><I d={P.back} size={26} color="#fff"/></button></div>
      <div className="flex-1 flex flex-col items-center px-5 pt-2">
        <div className="relative z-10 -mb-10">{logoCircle(104)}</div>
        <div className="bg-white rounded-3xl shadow-xl w-full pt-14 pb-6 px-5 text-center">
          <div className="font-extrabold text-[19px] text-[#222]">{method.name}</div>
          <div className="font-bold text-[17px] mt-6 mb-2">Enter Amount</div>
          <input value={amt} onChange={e=>setAmt(e.target.value.replace(/\D/g,''))} placeholder="50" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3.5 text-[17px] text-center"/>
          <div className="flex gap-2 mt-3">{[100,200,500,1000].map(v=><button key={v} onClick={()=>setAmt(String(v))} className={`flex-1 rounded-full py-2 text-sm font-bold border ${amt===String(v)?'text-white border-transparent':'text-gray-600 border-gray-300'}`} style={amt===String(v)?{background:brand.color}:{}}>৳{v}</button>)}</div>
          <p className="text-xs text-gray-400 mt-3">সর্বনিম্ন ৳50</p>
          <button onClick={()=>{ if(!amt || +amt<50){ say('কমপক্ষে ৳50 লিখুন'); return } setStep('pay') }} className="w-full text-white font-bold rounded-xl py-3.5 mt-4 text-[17px] shadow" style={{background:brand.color}}>Next ➤</button>
        </div>
        <p className="text-white/80 text-xs mt-6">© DreamsTelecom</p>
      </div>
    </div>
  }

  const steps: string[] = brand.ussd ? [
    `${brand.ussd} ডায়াল করুন, অথবা ${brand.label} অ্যাপে লগইন করুন।`,
    `মেনু থেকে "Send Money" অপশনে যান।`,
    number ? `প্রাপকের নম্বর হিসেবে নিচের নম্বরটি লিখুন:` : `প্রাপকের নম্বরটি এখনো সেট করা হয়নি — আগে Helpline থেকে নম্বরটি জেনে নিন।`,
    `টাকার পরিমাণ লিখুন: ৳${amt}`,
    `আপনার ${brand.label} PIN দিয়ে পাঠানো সম্পন্ন করুন।`,
    `পাঠানো হয়ে গেলে একটি confirmation SMS পাবেন — সেখানকার Transaction ID টি নিচের ঘরে লিখুন।`,
    `যে নম্বর থেকে টাকা পাঠিয়েছেন সেটিও লিখে "Submit Request" বাটনে চাপ দিন।`,
  ] : [
    `আপনার ব্যাংক অ্যাপ বা ইন্টারনেট ব্যাংকিং থেকে Send Money / Fund Transfer অপশনে যান।`,
    number ? `প্রাপক হিসেবে নিচের নম্বর / অ্যাকাউন্টটি ব্যবহার করুন:` : `প্রাপকের নম্বরটি এখনো সেট করা হয়নি — আগে Helpline থেকে নম্বরটি জেনে নিন।`,
    `টাকার পরিমাণ লিখুন: ৳${amt}`,
    `পাঠানো শেষ হলে প্রমাণ হিসেবে Transaction ID (বা reference নম্বর) টি সংরক্ষণ করুন এবং নিচের ঘরে লিখুন।`,
    `যে নম্বর / অ্যাকাউন্ট থেকে পাঠিয়েছেন সেটি লিখে "Submit Request" বাটনে চাপ দিন।`,
  ]
  return <div className="min-h-[100dvh] -mb-[76px] flex flex-col bg-[#f1f1f6]">
    <div className="bg-white shadow-sm">
      <div className="flex items-center gap-3 px-4 pt-3"><button onClick={()=>setStep('amount')} aria-label="Back"><I d={P.back} color="#333"/></button><span className="ml-auto">{logo ? <img src={logo} alt={method.name} className="h-9 w-auto max-w-[110px] object-contain"/> : <span className="font-extrabold" style={{color:brand.color}}>{brand.label}</span>}</span></div>
      <div className="flex items-center gap-3 px-4 py-3 border-t-4 mt-2" style={{borderColor:brand.color}}>
        <Logo size={44}/><span className="font-bold text-[17px]">DreamsTelecom</span><span className="ml-auto font-extrabold text-[20px]">৳{amt}</span>
      </div>
    </div>
    <div className="flex-1 px-4 py-5 text-white" style={{background:grad}}>
      <h2 className="text-center font-bold text-[18px]">Enter {brand.label} Transaction Id</h2>
      <div className="mt-4 space-y-2.5 text-[15px] leading-relaxed">
        {steps.map((s,i)=><p key={i} className="flex gap-2"><span className="shrink-0 font-bold">•</span><span>{s}</span></p>)}
      </div>
      {number
        ? <div className="mt-4 bg-white rounded-2xl px-4 py-3 flex items-center gap-3">
            <div className="min-w-0"><div className="text-[11px] font-bold text-gray-400 uppercase tracking-wide">Send money to</div><div className="text-[20px] font-extrabold text-[#222] tracking-wide">{number}</div></div>
            <button onClick={()=>copyText(number, say)} className="ml-auto shrink-0 text-white text-sm font-bold px-4 py-2.5 rounded-lg" style={{background:brand.color}}>Copy</button>
          </div>
        : <p className="mt-4 bg-white/15 border border-white/40 rounded-xl px-3.5 py-3 text-[15px] font-semibold text-center">নম্বর পেতে Helpline-এ যোগাযোগ করুন</p>}
      <div className="mt-5 space-y-3">
        <input value={trx} onChange={e=>setTrx(e.target.value)} placeholder="Enter Transaction Id" className="w-full bg-white text-[#222] text-center text-[17px] font-semibold rounded-xl px-4 py-3.5 placeholder:text-gray-400 placeholder:font-normal"/>
        <input value={sender} onChange={e=>setSender(e.target.value)} placeholder="যে নম্বর থেকে পাঠিয়েছেন (Sender number)" inputMode="tel" className="w-full bg-white text-[#222] text-center text-[16px] rounded-xl px-4 py-3.5 placeholder:text-gray-400"/>
      </div>
      <p className="text-white/85 text-[13px] mt-4 text-center">Submit করলেই আপনার transaction PIN চাওয়া হবে। আমাদের টিম যাচাই করে balance যোগ করে দেবে — কোনো automatic verification হয় না।</p>
    </div>
    <button onClick={()=>{
      const t = trx.trim(); const s = sender.trim()
      if(!t){ say('Transaction ID লিখুন'); return }
      if(!s){ say('Sender number লিখুন'); return }
      if(brand.ussd && !/^01[3-9]\d{8}$/.test(s)){ say('সঠিক sender mobile number লিখুন'); return }
      submit(+amt, s, t, ()=>setStep('done'))
    }} className="w-full bg-white text-[#222] font-extrabold tracking-wide py-4 text-[16px] shadow-[0_-2px_10px_rgba(0,0,0,0.12)]">Submit Request</button>
  </div>
}
// ── Shop — the owner's mini e-commerce (bottom-nav Shop tab) ───────────────
// Products + categories are an admin-managed catalogue (Dreams Desk →
// Manage → Products); only ON products show. Buying creates a held
// Level Shop: the four commission tiers (1 Normal · 2 Silver · 3 Gold ·
// 4 Diamond) with the admin-set price, per-৳1000 commission rate and
// benefits text (config/commission, streamed live). Buying a higher
// level sends a held 'Level Purchase' request through App.buyLevel
// (confirm sheet here → app-level PIN gate → request → success screen);
// the level itself only changes when the admin approves. No balance or
// hold wording appears anywhere on this page.
function LevelShopPage({ config, myLevel, avail, pending, buyLevel, back }: {
  config: LevelShopConfig; myLevel: number; avail: number; pending: boolean;
  buyLevel: (lv: number) => void; back: () => void
}) {
  const [confirmLv, setConfirmLv] = useState<number | null>(null)
  const levels = [1, 2, 3, 4]
  const priceOf = (lv: number) => config.prices[String(lv) as keyof LevelShopConfig['prices']] ?? 0
  const rateOf = (lv: number) => config.rates[String(lv) as keyof LevelShopConfig['rates']] ?? 0
  const descOf = (lv: number) => (config.descriptions[String(lv) as keyof LevelShopConfig['descriptions']] ?? '').trim()
  const confirmPrice = confirmLv !== null ? priceOf(confirmLv) : 0
  const short = confirmLv !== null && avail < confirmPrice
  return <div className="pb-10">
    <Head title="Level Shop" back={back} />
    <div className="px-4 mt-3 space-y-3">
      <p className="text-sm text-gray-500">Level যত বেশি, Recharge ও Regular Offer-এ commission তত বেশি। পছন্দের level কিনুন — request টি approve হলেই আপনার level বদলে যাবে।</p>
      {pending && <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm font-semibold rounded-xl px-3 py-2.5">একটি Level কেনার request pending আছে — সেটি সম্পন্ন হলে আবার কিনতে পারবেন।</div>}
      {levels.map(lv => {
        const tint = LEVEL_TINTS[lv] ?? LEVEL_TINTS[1]
        const price = priceOf(lv)
        const desc = descOf(lv)
        const isCurrent = lv === myLevel
        const isLower = lv < myLevel
        return <div key={lv} className={`bg-white rounded-2xl shadow-sm border ${isCurrent ? 'border-[#00b517]' : 'border-gray-100'} overflow-hidden`}>
          <div className="flex items-center gap-2 px-4 pt-3.5">
            <span className="text-lg font-extrabold text-[#1e3a5f]">{LEVEL_NAMES[lv]}</span>
            <LevelBadge level={lv} />
            <span className="ml-auto font-extrabold text-[#1e3a5f]">{lv === 1 ? 'ফ্রি' : price > 0 ? `৳${price}` : '—'}</span>
          </div>
          <div className="px-4 pb-4 pt-2 space-y-2">
            <p className="text-sm text-gray-600">Recharge ও Regular Offer-এ প্রতি ৳১০০০-এ <b style={{ color: tint.color }}>৳{rateOf(lv)}</b> commission</p>
            {desc && <p className="text-sm text-gray-600 whitespace-pre-wrap bg-gray-50 rounded-xl px-3 py-2.5">{desc}</p>}
            {isCurrent && <div className="text-sm font-bold text-[#009414] bg-[#e6f9e8] rounded-xl px-3 py-2.5 text-center">আপনার বর্তমান Level</div>}
            {isLower && <div className="text-center text-gray-300 font-bold select-none">—</div>}
            {lv > myLevel && (price > 0
              ? <button disabled={pending} onClick={() => setConfirmLv(lv)} className="w-full text-white font-bold rounded-xl py-3 disabled:opacity-50" style={{ background: G }}>কিনুন — ৳{price}</button>
              : <div className="text-sm font-semibold text-gray-400 bg-gray-50 rounded-xl px-3 py-2.5 text-center">এখনো কেনার জন্য available নয়</div>)}
            {lv > myLevel && pending && price > 0 && <p className="text-xs text-amber-700 font-semibold text-center">একটি Level কেনার request pending আছে</p>}
          </div>
        </div>
      })}
    </div>
    {confirmLv !== null && <div className="fixed inset-0 z-40 bg-black/50 flex items-end sm:items-center justify-center" onClick={() => setConfirmLv(null)}>
      <div className="bg-white w-full max-w-md rounded-t-3xl sm:rounded-3xl p-5 space-y-3" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-extrabold text-[#1e3a5f]">Level কিনুন</h3>
          <LevelBadge level={confirmLv} />
        </div>
        <div className="text-sm text-gray-600 space-y-1.5">
          <div className="flex justify-between"><span>Level</span><b className="text-slate-800">{LEVEL_NAMES[confirmLv]}</b></div>
          <div className="flex justify-between"><span>দাম</span><b className="text-slate-800">৳{confirmPrice}</b></div>
          <div className="flex justify-between"><span>আপনার available balance (Main)</span><b className="text-slate-800">৳{avail}</b></div>
        </div>
        {short && <p className="text-sm font-semibold text-red-500">{INSUFFICIENT_BALANCE_MSG}</p>}
        <p className="text-xs text-gray-400">Confirm করলে একটি request পাঠানো হবে — approve হলেই আপনার level {LEVEL_NAMES[confirmLv]} হয়ে যাবে।</p>
        <div className="flex gap-2">
          <button onClick={() => setConfirmLv(null)} className="flex-1 border border-gray-200 text-gray-600 font-bold rounded-xl py-3">বাতিল</button>
          <button disabled={short} onClick={() => { const lv = confirmLv; setConfirmLv(null); buyLevel(lv) }} className="flex-1 text-white font-bold rounded-xl py-3 disabled:opacity-50" style={{ background: G }}>Confirm করুন</button>
        </div>
      </div>
    </div>}
  </div>
}

// 'Order' request paid from the Main balance (App.placeOrder): the
// admin approves (delivered → settled) or rejects (hold released) from
// Dreams Desk, exactly like every other request. Views: grid → product
// detail → delivery form → review → PIN (App-level gate) → success page.

/** Product photo with a graceful fallback: no URL (or a URL that fails
 *  to load) renders the clean placeholder tile instead. */
function ProductImage({ p, className }: { p: ProductItem; className: string }) {
  const [broken, setBroken] = useState(false)
  if (!p.imageUrl || broken) return <div className={`${className} bg-[#e8f9ec] flex items-center justify-center`}><I d={P.pkg} size={44} color={G} /></div>
  return <img src={p.imageUrl} alt={p.name} onError={() => setBroken(true)} className={`${className} object-cover`} />
}

/** Price line for a product: effective price bold green, with the
 *  original price struck through when a discount price is set. */
function ProductPriceTag({ p, big }: { p: ProductItem; big?: boolean }) {
  const eff = productPrice(p)
  return <span className={big ? 'text-[22px]' : ''}>
    <b style={{ color: G }}>৳{eff}</b>
    {eff < p.price && <s className="text-gray-400 font-normal ml-1.5" style={{ fontSize: big ? 16 : 13 }}>৳{p.price}</s>}
  </span>
}

function ShopPage({ products, categories, userName, userPhone, avail, placeOrder, say }: {
  products: ProductItem[]; categories: ProductCategoryItem[]; userName: string; userPhone: string; avail: number
  placeOrder: (p: ProductItem, qty: number, dName: string, dPhone: string, dAddress: string) => void
  say: (m: string) => void
}) {
  const [q, setQ] = useState('')
  const [chip, setChip] = useState<string>('all') // 'all' | category id | '' (সাধারণ)
  const [sel, setSel] = useState<ProductItem | null>(null)
  const [qty, setQty] = useState(1)
  const [view, setView] = useState<'detail' | 'form' | 'review'>('detail')
  const [dName, setDName] = useState(userName)
  const [dPhone, setDPhone] = useState(userPhone)
  const [dAddress, setDAddress] = useState('')

  const visible = useMemo(() => products.filter(p => p.active !== false), [products])
  // A product's effective category: its category only while that
  // category exists AND is on — a deleted/off category falls back to
  // সাধারণ, so its products are never orphaned or hidden.
  const catOf = (p: ProductItem): ProductCategoryItem | null => {
    const c = categories.find(c => c.id === p.categoryId)
    return c && c.active !== false ? c : null
  }
  const chips = useMemo(() => {
    const out: { id: string; label: string }[] = [{ id: 'all', label: 'সব' }]
    for (const c of categories) {
      if (c.active === false) continue
      if (visible.some(p => catOf(p)?.id === c.id)) out.push({ id: c.id, label: c.name })
    }
    if (visible.some(p => !catOf(p))) out.push({ id: '', label: 'সাধারণ' })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, visible])
  const needle = q.trim().toLowerCase()
  const list = visible.filter(p => {
    if (chip !== 'all') {
      const c = catOf(p)
      if (chip === '' ? c !== null : c?.id !== chip) return false
    }
    return !needle || p.name.toLowerCase().includes(needle)
  })

  const openProduct = (p: ProductItem) => { setSel(p); setQty(1); setView('detail'); window.scrollTo(0, 0) }
  const tabCls = (on: boolean) => `px-3 py-1.5 rounded-full text-[13px] font-bold border whitespace-nowrap ${on ? 'text-white border-transparent' : 'bg-white border-gray-300 text-gray-600'}`

  if (sel && view !== 'detail') {
    const unit = productPrice(sel)
    const total = unit * qty
    const short = total > avail
    return <div><Head title="অর্ডার করুন" back={() => setView('detail')} />
      <div className="p-3 space-y-3">
        <div className="bg-white rounded-2xl shadow-sm p-3.5 flex gap-3 items-center">
          <ProductImage p={sel} className="w-16 h-16 rounded-xl shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-bold leading-snug">{sel.name}</div>
            <div className="text-sm text-gray-500">Qty {qty} × ৳{unit}</div>
            <div className="font-bold" style={{ color: G }}>মোট: ৳{total}</div>
          </div>
        </div>
        {view === 'form' && <div className="bg-white rounded-2xl shadow-sm p-4 space-y-3">
          <h3 className="font-bold">Delivery-র তথ্য দিন</h3>
          <div>
            <label className="text-[13px] font-semibold text-gray-500">নাম</label>
            <input value={dName} onChange={e => setDName(e.target.value)} placeholder="আপনার নাম" className="w-full border border-gray-300 rounded-xl px-3.5 py-2.5 mt-1 text-[16px]" />
          </div>
          <div>
            <label className="text-[13px] font-semibold text-gray-500">মোবাইল নম্বর</label>
            <input value={dPhone} onChange={e => setDPhone(e.target.value)} placeholder="01XXXXXXXXX" inputMode="tel" className="w-full border border-gray-300 rounded-xl px-3.5 py-2.5 mt-1 text-[16px]" />
          </div>
          <div>
            <label className="text-[13px] font-semibold text-gray-500">ঠিকানা</label>
            <textarea value={dAddress} onChange={e => setDAddress(e.target.value)} placeholder="বাসা/হোল্ডিং, রোড, এলাকা, জেলা" rows={3} className="w-full border border-gray-300 rounded-xl px-3.5 py-2.5 mt-1 text-[16px]" />
          </div>
          <button onClick={() => {
            if (!dName.trim()) { say('নাম দিন'); return }
            if (!/^01\d{9}$/.test(normalizeMobile(dPhone))) { say('সঠিক 11-digit মোবাইল নম্বর দিন'); return }
            if (!dAddress.trim()) { say('ঠিকানা দিন'); return }
            setView('review'); window.scrollTo(0, 0)
          }} style={{ background: G }} className="w-full text-white font-bold rounded-xl py-3">চালিয়ে যান</button>
        </div>}
        {view === 'review' && <div className="bg-white rounded-2xl shadow-sm p-4 space-y-2.5">
          <h3 className="font-bold">Review করুন</h3>
          <div className="text-[15px] space-y-1.5">
            <div className="flex justify-between gap-3"><span className="text-gray-500">Product</span><b className="text-right">{sel.name}</b></div>
            <div className="flex justify-between gap-3"><span className="text-gray-500">পরিমাণ</span><b>{qty} টি</b></div>
            <div className="flex justify-between gap-3"><span className="text-gray-500">একক দাম</span><b>৳{unit}</b></div>
            <div className="flex justify-between gap-3 border-t border-gray-100 pt-2"><span className="text-gray-500">সর্বমোট</span><b style={{ color: G }}>৳{total}</b></div>
            <div className="flex justify-between gap-3"><span className="text-gray-500">Payment</span><b>Main balance</b></div>
            <div className="border-t border-gray-100 pt-2">
              <div className="text-gray-500">Delivery</div>
              <b>{dName.trim()}</b>
              <div>{normalizeMobile(dPhone)}</div>
              <div className="text-gray-600">{dAddress.trim()}</div>
            </div>
          </div>
          <p className="text-sm text-gray-500">আপনার Main balance (available): <b>৳{avail}</b></p>
          {short && <p className="text-red-600 text-sm font-semibold">{INSUFFICIENT_BALANCE_MSG}</p>}
          <button disabled={short} onClick={() => placeOrder(sel, qty, dName.trim(), normalizeMobile(dPhone), dAddress.trim())} style={{ background: G }} className="w-full text-white font-bold rounded-xl py-3 disabled:opacity-50">কিনুন / অর্ডার করুন — ৳{total}</button>
          <button onClick={() => setView('form')} className="w-full text-gray-500 py-1">তথ্য বদলান</button>
        </div>}
      </div>
    </div>
  }

  if (sel) {
    const c = catOf(sel)
    return <div><Head title="Product" back={() => setSel(null)} />
      <div className="p-3 space-y-3">
        <ProductImage p={sel} className="w-full aspect-[4/3] rounded-2xl" />
        <div className="bg-white rounded-2xl shadow-sm p-4 space-y-2.5">
          <div className="flex items-start gap-2">
            <h2 className="font-bold text-lg leading-snug flex-1">{sel.name}</h2>
            {c && <span className="inline-block text-[11px] font-bold px-2.5 py-0.5 rounded-full text-white shrink-0 mt-1" style={{ background: '#8f97e8' }}>{c.name}</span>}
          </div>
          <ProductPriceTag p={sel} big />
          {!!sel.description && <p className="text-gray-600 text-[15px] leading-relaxed whitespace-pre-wrap">{sel.description}</p>}
          <div className="flex items-center gap-3 pt-1">
            <span className="text-sm font-semibold text-gray-500">পরিমাণ</span>
            <div className="flex items-center gap-2">
              <button onClick={() => setQty(q2 => Math.max(1, q2 - 1))} aria-label="কমান" className="w-9 h-9 rounded-full border border-gray-300 bg-white font-bold text-lg leading-none active:scale-95">−</button>
              <span className="w-8 text-center font-extrabold text-lg">{qty}</span>
              <button onClick={() => setQty(q2 => Math.min(10, q2 + 1))} aria-label="বাড়ান" className="w-9 h-9 rounded-full border border-gray-300 bg-white font-bold text-lg leading-none active:scale-95">+</button>
            </div>
            <span className="ml-auto font-bold">মোট: <span style={{ color: G }}>৳{productPrice(sel) * qty}</span></span>
          </div>
          <button onClick={() => { setDName(userName); setDPhone(userPhone); setView('form'); window.scrollTo(0, 0) }} style={{ background: G }} className="w-full text-white font-bold rounded-xl py-3.5">কিনুন / অর্ডার করুন</button>
        </div>
      </div>
    </div>
  }

  return <div>
    <div className="bg-white px-4 pt-4 pb-3 shadow-sm">
      <h1 className="font-extrabold text-xl flex items-center gap-2"><span style={{ color: G }}>🛍️</span> Shop</h1>
      <p className="text-sm text-gray-500 mt-0.5">আমাদের product — পছন্দের টা বেছে অর্ডার করুন</p>
      <div className="relative mt-3">
        <span className="absolute left-3.5 top-1/2 -translate-y-1/2"><I d={P.search} size={18} color="#9ca3af" /></span>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Product খুঁজুন…" className="w-full border border-gray-300 rounded-full pl-10 pr-4 py-2.5 bg-white text-[16px]" />
      </div>
    </div>
    {chips.length > 1 && <div className="flex gap-1.5 px-3 pt-3 overflow-x-auto no-scrollbar">{chips.map(c => <button key={c.id || 'uncat'} onClick={() => setChip(c.id)} className={tabCls(chip === c.id)} style={chip === c.id ? { background: G } : {}}>{c.label}</button>)}</div>}
    {!list.length && <p className="text-center text-gray-400 py-16 px-6 text-lg">{visible.length ? 'এই নামে কোনো product পাওয়া যায়নি' : 'এখনো কোনো product যোগ করা হয়নি — শীঘ্রই আসছে!'}</p>}
    <div className="grid grid-cols-2 gap-3 p-3">
      {list.map(p => <button key={p.id} onClick={() => openProduct(p)} className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden text-left active:scale-[0.98] transition-transform">
        <ProductImage p={p} className="w-full aspect-square" />
        <div className="p-3">
          <div className="font-semibold leading-snug line-clamp-2 min-h-[2.6em]">{p.name}</div>
          <div className="mt-1"><ProductPriceTag p={p} /></div>
        </div>
      </button>)}
    </div>
  </div>
}

// ── Khata (Tally) — customer-wise digital ledger (দিলাম/পেলাম) ─────────────
// Modelled on the reference khata app: shop-name gate → ledger home
// (মোট পাবো / মোট দেবো cards, search, customer list, Net Balance bar)
// → customer page (দিলাম/পেলাম entry form) → per-customer report with
// running balances and a CSV download. Pure হিসাব: it never touches the
// account's Main/Drive balance — no holds, no requests.
const BN_DIGITS = '০১২৩৪৫৬৭৮৯'
const bnNum = (v: string | number): string => String(v).replace(/\d/g, d => BN_DIGITS[Number(d)])
const BN_MONTHS = ['জানুয়ারি','ফেব্রুয়ারি','মার্চ','এপ্রিল','মে','জুন','জুলাই','আগস্ট','সেপ্টেম্বর','অক্টোবর','নভেম্বর','ডিসেম্বর']
/** Khata money format (reference style): ৳5,400.00 — sign prefix when negative. */
const fmtTk = (n: number): string => `${n < 0 ? '−' : ''}৳${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** Bangla relative time for last-activity labels: '১ ঘণ্টা আগে' style. */
function relTimeBn(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return 'এখনই'
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${bnNum(mins)} মিনিট আগে`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${bnNum(hrs)} ঘণ্টা আগে`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${bnNum(days)} দিন আগে`
  const weeks = Math.floor(days / 7)
  if (weeks < 5) return `${bnNum(weeks)} সপ্তাহ আগে`
  const months = Math.floor(days / 30.44)
  if (months < 12) return `${bnNum(months)} মাস আগে`
  return `${bnNum(Math.floor(months / 12))} বছর আগে`
}
function fmtDateBn(ts: number): string { const d = new Date(ts); return `${bnNum(d.getDate())} ${BN_MONTHS[d.getMonth()]}, ${bnNum(d.getFullYear())}` }
function fmtTimeEn(ts: number): string { return new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) }
const AVATAR_COLORS = ['#bbf7d0','#bfdbfe','#fef08a','#ddd6fe','#fbcfe8','#a7f3d0','#fde68a','#c7d2fe','#fecaca','#99f6e4']
function avatarColor(name: string): string { let h = 0; for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0; return AVATAR_COLORS[h % AVATAR_COLORS.length] }
function initialsOf(name: string): string { const w = name.trim().split(/\s+/).filter(Boolean); if (!w.length) return '?'; if (w.length === 1) return w[0].slice(0, 2).toUpperCase(); return (w[0][0] + w[1][0]).toUpperCase() }
function Avatar({ name, size = 48 }: { name: string; size?: number }) { return <span style={{ width: size, height: size, background: avatarColor(name), fontSize: Math.round(size * 0.36) }} className="rounded-full flex items-center justify-center font-bold text-gray-700 shrink-0 select-none">{initialsOf(name)}</span> }
function todayStr(): string { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
function dateStrToTs(s: string): number { const [y, m, d] = s.split('-').map(Number); return new Date(y || 1970, (m || 1) - 1, d || 1, 12).getTime() }

type CustView = { id: string; name: string; phone?: string; address?: string; pseudo: boolean; entries: TallyEntry[]; balance: number; lastAt: number }

function KhataPage({ shop, setShop, tally, customers, onAddCustomer, onEditCustomer, onDeleteCustomer, onAddEntry, onDeleteEntry, onMaterialize, say, userName, userPhone }: {
  shop: string; setShop: (s: string) => void; tally: TallyEntry[]; customers: KhataCustomer[];
  onAddCustomer: (d: { name: string; phone?: string; address?: string }) => KhataCustomer;
  onEditCustomer: (id: string, patch: Partial<KhataCustomer>) => void;
  onDeleteCustomer: (id: string) => void;
  onAddEntry: (d: Omit<TallyEntry, 'id' | 'at'>) => void;
  onDeleteEntry: (id: string) => void;
  onMaterialize: (name: string, phone: string | undefined, entryIds: string[]) => Promise<string>;
  say: (m: string) => void; userName: string; userPhone: string
}) {
  const [view, setView] = useState<'home' | 'form' | 'customer' | 'report'>('home')
  const [selId, setSelId] = useState('')
  const [query, setQuery] = useState('')
  const [shopDraft, setShopDraft] = useState(shop)
  const [shopEdit, setShopEdit] = useState(false)
  const [gateName, setGateName] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDelCust, setConfirmDelCust] = useState(false)
  const [delEntryId, setDelEntryId] = useState('')
  // Customer form (add / edit share it; editId '' = add mode)
  const [editId, setEditId] = useState('')
  const [fName, setFName] = useState(''); const [fPhone, setFPhone] = useState(''); const [fAddr, setFAddr] = useState('')
  // Entry form
  const [dilam, setDilam] = useState(''); const [pelam, setPelam] = useState(''); const [note, setNote] = useState(''); const [dateStr, setDateStr] = useState(todayStr())

  // Customers with their entries and computed balances. Entries that
  // still have no customerId (legacy data whose migration has not
  // landed, or writes blocked until the rules republish) are grouped
  // by entry name into pseudo-customers so they are NEVER hidden;
  // opening one materializes it into a real customer.
  const custViews = useMemo<CustView[]>(() => {
    const byCust = new Map<string, TallyEntry[]>()
    const orphans: TallyEntry[] = []
    for (const t of tally) {
      if (t.customerId) { const a = byCust.get(t.customerId) ?? []; a.push(t); byCust.set(t.customerId, a) }
      else orphans.push(t)
    }
    const balOf = (es: TallyEntry[]) => es.reduce((s, t) => s + (t.type === 'dilam' ? t.amount : -t.amount), 0)
    const lastOf = (es: TallyEntry[], fb: number) => es.reduce((m, t) => Math.max(m, t.at), fb)
    const views: CustView[] = customers.map(c => {
      const es = byCust.get(c.id) ?? []
      return { id: c.id, name: c.name, phone: c.phone, address: c.address, pseudo: false, entries: es, balance: balOf(es), lastAt: lastOf(es, c.updatedAt) }
    })
    const groups = new Map<string, TallyEntry[]>()
    for (const e of orphans) { const k = e.name.trim() ? e.name.trim() : 'আগের হিসাব'; const a = groups.get(k) ?? []; a.push(e); groups.set(k, a) }
    for (const [name, es] of groups) views.push({ id: 'legacy:' + name, name, phone: es.find(e => e.phone)?.phone, pseudo: true, entries: es, balance: balOf(es), lastAt: lastOf(es, 0) })
    return views.sort((a, b) => b.lastAt - a.lastAt)
  }, [tally, customers])

  const totalPabo = custViews.reduce((s, v) => s + Math.max(0, v.balance), 0)
  const totalDebo = custViews.reduce((s, v) => s + Math.max(0, -v.balance), 0)
  const net = totalPabo - totalDebo
  const sel = custViews.find(v => v.id === selId)
  const shownList = query.trim() ? custViews.filter(v => v.name.toLowerCase().includes(query.trim().toLowerCase()) || (v.phone ?? '').includes(query.trim())) : custViews

  // Report rows: running balance computed chronologically (date, then
  // creation order), displayed newest first like the reference.
  const reportRows = useMemo(() => {
    if (!sel) return [] as { e: TallyEntry; run: number }[]
    const asc = [...sel.entries].sort((a, b) => (a.date - b.date) || (a.at - b.at))
    let run = 0
    return asc.map(e => { run += e.type === 'dilam' ? e.amount : -e.amount; return { e, run } }).reverse()
  }, [sel])
  const totalDilam = sel ? sel.entries.filter(e => e.type === 'dilam').reduce((s, e) => s + e.amount, 0) : 0
  const totalPelam = sel ? sel.entries.filter(e => e.type === 'pelam').reduce((s, e) => s + e.amount, 0) : 0

  const resetEntryForm = () => { setDilam(''); setPelam(''); setNote(''); setDateStr(todayStr()); setDelEntryId('') }
  const openCustomer = async (v: CustView) => {
    setMenuOpen(false); resetEntryForm()
    if (v.pseudo) {
      const id = await onMaterialize(v.name, v.phone, v.entries.map(e => e.id))
      setSelId(id)
    } else setSelId(v.id)
    setView('customer')
  }
  const openAdd = () => { setEditId(''); setFName(''); setFPhone(''); setFAddr(''); setView('form') }
  const openEdit = (v: CustView) => { setMenuOpen(false); setEditId(v.id); setFName(v.name); setFPhone(v.phone ?? ''); setFAddr(v.address ?? ''); setView('form') }
  const saveCustomerForm = () => {
    if (!fName.trim()) { say('কাস্টমারের নাম দিন'); return }
    if (editId) {
      onEditCustomer(editId, { name: fName.trim(), phone: fPhone.trim() || undefined, address: fAddr.trim() || undefined })
      say('কাস্টমার আপডেট হয়েছে'); setView('customer')
    } else {
      const c = onAddCustomer({ name: fName.trim(), phone: fPhone.trim() || undefined, address: fAddr.trim() || undefined })
      setSelId(c.id); resetEntryForm(); say('কাস্টমার যুক্ত হয়েছে'); setView('customer')
    }
  }
  const saveEntry = () => {
    if (!sel) return
    const dAmt = parseFloat(dilam) || 0
    const pAmt = parseFloat(pelam) || 0
    const type = dAmt > 0 ? 'dilam' as const : 'pelam' as const
    const amount = dAmt > 0 ? dAmt : pAmt
    if (amount <= 0) { say('দিলাম বা পেলাম — যেকোনো একটিতে amount দিন'); return }
    onAddEntry({ customerId: sel.pseudo ? undefined : sel.id, name: sel.name, phone: sel.phone, amount, kind: type === 'dilam' ? 'Due' : 'Payment', type, note: note.trim() || undefined, date: dateStrToTs(dateStr) })
    resetEntryForm(); say('এন্ট্রি সেভ হয়েছে')
  }
  const statusLine = (b: number) => b > 0
    ? <span className="text-green-600 font-bold">পাবো {fmtTk(b)}</span>
    : b < 0
      ? <span className="text-red-500 font-bold">দিবো {fmtTk(Math.abs(b))}</span>
      : <span className="text-gray-400 font-bold">হিসাব সমান</span>

  const downloadReport = async () => {
    if (!sel) return
    const q = (s: string) => '"' + s.replace(/"/g, '""') + '"'
    const lines: string[] = ['তারিখ,সময়,বিবরণ,দিলাম,পেলাম,অবস্থা']
    const asc = [...sel.entries].sort((a, b) => (a.date - b.date) || (a.at - b.at))
    let run = 0
    for (const e of asc) {
      run += e.type === 'dilam' ? e.amount : -e.amount
      const st = run > 0 ? `পাবো ${Math.abs(run)}` : run < 0 ? `দিবো ${Math.abs(run)}` : 'হিসাব সমান'
      lines.push([q(fmtDateBn(e.date)), q(fmtTimeEn(e.at)), q(e.note ?? ''), e.type === 'dilam' ? String(e.amount) : '', e.type === 'pelam' ? String(e.amount) : '', q(st)].join(','))
    }
    lines.push(['মোট', '', '', String(totalDilam), String(totalPelam), ''].join(','))
    const csv = '\ufeff' + `${shop} — খাতা রিপোর্ট\nকাস্টমার: ${sel.name}${sel.phone ? ' (' + sel.phone + ')' : ''}\n\n` + lines.join('\n')
    const fileName = `khata-${sel.name.replace(/[^\w\u0980-\u09FF]+/g, '_') || 'customer'}.csv`
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    try {
      const file = new File([csv], fileName, { type: 'text/csv' })
      if (nav.canShare && nav.canShare({ files: [file] })) { await nav.share({ files: [file], title: `${sel.name} — খাতা রিপোর্ট` }); return }
      throw new Error('share-unavailable')
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
      const a = document.createElement('a'); a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    }
  }
  // ── Shop-name gate (first entry) ──────────────────────────────────
  if (!shop) return <div>
    <div className="bg-white px-4 py-3 flex items-center gap-2 shadow-sm"><Logo size={40} /><div><div className="text-[#2f80ed] font-semibold">{userName || userPhone}</div><div className="text-sm text-gray-500">Tally / খাতা</div></div></div>
    <div className="p-4">
      <p className="text-gray-600 mb-3">আপনার দোকানের নাম দিন — এই নামেই আপনার হিসাবের খাতা তৈরি হবে।</p>
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><I d={P.cart} /><input value={gateName} onChange={e => setGateName(e.target.value)} placeholder="দোকানের নাম" className="flex-1 min-w-0 text-[16px]" /></label>
      <button onClick={() => { if (!gateName.trim()) { say('দোকানের নাম দিন'); return } setShop(gateName.trim()) }} style={{ background: G }} className="block mx-auto mt-5 text-white rounded-full px-16 py-3.5 font-bold shadow">সেভ করুন</button>
    </div>
  </div>

  // ── Add / edit customer ───────────────────────────────────────────
  if (view === 'form') return <div>
    <Head title={editId ? 'কাস্টমার এডিট' : 'কাস্টমার যুক্ত করুন'} back={() => setView(editId ? 'customer' : 'home')} />
    <div className="p-4 space-y-3">
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><I d={P.user} color="#2563eb" /><input value={fName} onChange={e => setFName(e.target.value)} placeholder="কাস্টমারের নাম" className="flex-1 min-w-0 text-[16px]" /></label>
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><I d={P.phone} color="#374151" /><input value={fPhone} onChange={e => setFPhone(e.target.value)} placeholder="মোবাইল নাম্বার" inputMode="tel" className="flex-1 min-w-0 text-[16px]" /></label>
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><I d={P.pin} color="#dc2626" /><input value={fAddr} onChange={e => setFAddr(e.target.value)} placeholder="ঠিকানা" className="flex-1 min-w-0 text-[16px]" /></label>
      <button onClick={saveCustomerForm} style={{ background: G }} className="w-full text-white rounded-full py-4 font-bold text-[17px] shadow">সেভ করুন</button>
    </div>
  </div>

  // ── Per-customer report ───────────────────────────────────────────
  if (view === 'report' && sel) return <div>
    <Head title="রিপোর্ট" back={() => setView('customer')} right={<button onClick={downloadReport} className="flex flex-col items-center gap-0.5 text-[#2f80ed] font-bold text-[11px]"><I d={P.download} size={20} color="#2f80ed" />ডাউনলোড</button>} />
    <div className="bg-white px-4 py-3 flex items-center gap-3 border-b border-gray-100">
      <Avatar name={sel.name} size={44} />
      <div className="min-w-0"><div className="font-bold text-[17px] truncate">{sel.name}</div><div className="text-sm">{statusLine(sel.balance)}</div></div>
    </div>
    <div className="grid grid-cols-[1fr_86px_86px] bg-gray-100 px-4 py-2.5 text-sm font-bold text-gray-600"><span>লেনদেনের বিবরণ</span><span className="text-right">দিলাম</span><span className="text-right">পেলাম</span></div>
    {!reportRows.length && <p className="text-center text-gray-400 py-10">কোনো লেনদেন নেই</p>}
    <div className="divide-y divide-gray-100">
      {reportRows.map(({ e, run }) => <div key={e.id} className="grid grid-cols-[1fr_86px_86px]">
        <div className="px-4 py-3 min-w-0">
          <div className="font-semibold text-[15px]">{fmtDateBn(e.date)}</div>
          <div className="text-xs text-gray-400">{fmtTimeEn(e.at)}</div>
          {!!e.note && <div className="text-sm text-gray-500 truncate mt-0.5">{e.note}</div>}
          <div className="text-[13px] mt-0.5">{run > 0 ? <span className="text-green-600 font-bold">পাবো {fmtTk(run)}</span> : run < 0 ? <span className="text-red-500 font-bold">দিবো {fmtTk(Math.abs(run))}</span> : <span className="text-gray-400 font-bold">হিসাব সমান</span>}</div>
          {delEntryId === e.id
            ? <div className="flex gap-3 mt-1 text-[13px] font-bold"><span className="text-red-500">মুছে ফেলবেন?</span><button onClick={() => { onDeleteEntry(e.id); setDelEntryId(''); say('এন্ট্রি মুছে ফেলা হয়েছে') }} className="text-red-600 underline">হ্যাঁ</button><button onClick={() => setDelEntryId('')} className="text-gray-500 underline">না</button></div>
            : <button onClick={() => setDelEntryId(e.id)} className="text-red-400 text-xs underline mt-1">এন্ট্রি মুছুন</button>}
        </div>
        <div className="bg-green-50/60 px-2 py-3 text-right font-bold text-green-600">{e.type === 'dilam' ? e.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''}</div>
        <div className="bg-red-50/60 px-2 py-3 text-right font-bold text-red-500">{e.type === 'pelam' ? e.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''}</div>
      </div>)}
    </div>
    <div className="grid grid-cols-[1fr_86px_86px] border-t-2 border-gray-200 px-4 py-3 font-extrabold text-[16px] bg-white sticky bottom-[76px]">
      <span>মোট</span>
      <span className="text-right text-green-600">{totalDilam.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
      <span className="text-right text-red-500">{totalPelam.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
    </div>
  </div>

  // ── Customer page (entry form) ────────────────────────────────────
  if (view === 'customer' && sel) return <div>
    <div className="bg-white px-3 py-3 flex items-center gap-2.5 shadow-sm sticky top-0 z-20">
      <button onClick={() => setView('home')} aria-label="Back"><I d={P.back} color="#333" /></button>
      <Avatar name={sel.name} size={42} />
      <div className="font-bold text-[17px] truncate flex-1 min-w-0">{sel.name}</div>
      <div className="relative shrink-0">
        <button onClick={() => setMenuOpen(o => !o)} aria-label="Menu" className="w-9 h-9 rounded-full hover:bg-gray-100 flex items-center justify-center"><I d={P.dots} size={24} color="#374151" /></button>
        {menuOpen && <>
          <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
          <div className="absolute right-0 top-10 z-40 bg-white border border-gray-100 shadow-xl rounded-xl w-44 py-1.5 overflow-hidden">
            <button onClick={() => { setMenuOpen(false); setView('report') }} className="w-full flex items-center gap-3 px-4 py-2.5 text-left font-semibold text-gray-700 hover:bg-gray-50"><I d={P.file} size={19} color="#374151" />রিপোর্ট</button>
            {!sel.pseudo && <button onClick={() => openEdit(sel)} className="w-full flex items-center gap-3 px-4 py-2.5 text-left font-semibold text-gray-700 hover:bg-gray-50"><I d={P.edit} size={19} color="#374151" />এডিট</button>}
            {!sel.pseudo && <button onClick={() => { setMenuOpen(false); setConfirmDelCust(true) }} className="w-full flex items-center gap-3 px-4 py-2.5 text-left font-semibold text-red-500 hover:bg-red-50"><I d={P.trash} size={19} color="#dc2626" />ডিলিট</button>}
          </div>
        </>}
      </div>
    </div>
    <div className="p-4 space-y-4">
      <div className="flex items-end justify-between gap-3">
        <div className="text-[17px]">{statusLine(sel.balance)}</div>
        <div className="text-sm text-gray-400 shrink-0">{relTimeBn(sel.lastAt)}</div>
      </div>
      {!!sel.phone && <div className="text-sm text-gray-500 -mt-2">{sel.phone}{sel.address ? ` • ${sel.address}` : ''}</div>}
      <div className="grid grid-cols-2 gap-3">
        <label className="flex items-center gap-2 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><span className="font-bold text-gray-500">৳</span><input value={dilam} onChange={e => { setDilam(e.target.value); if (e.target.value) setPelam('') }} placeholder="দিলাম" inputMode="decimal" className="flex-1 min-w-0 text-[16px]" /></label>
        <label className="flex items-center gap-2 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><span className="font-bold text-gray-500">৳</span><input value={pelam} onChange={e => { setPelam(e.target.value); if (e.target.value) setDilam('') }} placeholder="পেলাম" inputMode="decimal" className="flex-1 min-w-0 text-[16px]" /></label>
      </div>
      <label className="flex items-center gap-3 border border-gray-300 rounded-xl px-4 py-3.5 bg-white"><I d={P.notes} color="#374151" /><input value={note} onChange={e => setNote(e.target.value)} placeholder="বিবরণ" className="flex-1 min-w-0 text-[16px]" /></label>
      <div className="flex items-center justify-between">
        <label className="relative inline-flex items-center gap-2 bg-gray-100 rounded-xl px-3.5 py-2.5 font-semibold text-[15px] cursor-pointer">
          <I d={P.calendar} size={19} color="#374151" />{fmtDateBn(dateStrToTs(dateStr))}
          <input type="date" value={dateStr} onChange={e => { if (e.target.value) setDateStr(e.target.value) }} className="absolute inset-0 opacity-0 cursor-pointer" aria-label="তারিখ" />
        </label>
        <span className="text-xs text-gray-400">তারিখ বদলাতে চাপ দিন</span>
      </div>
      <button onClick={saveEntry} style={{ background: G }} className="w-full text-white rounded-full py-4 font-bold text-[17px] shadow">সেভ করুন</button>
      {sel.entries.length > 0 && <div className="bg-white rounded-2xl shadow-sm divide-y divide-gray-50">
        {[...sel.entries].sort((a, b) => b.at - a.at).slice(0, 5).map(e => <div key={e.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="min-w-0"><div className="text-sm font-semibold truncate">{e.note || (e.type === 'dilam' ? 'দিলাম' : 'পেলাম')}</div><div className="text-xs text-gray-400">{fmtDateBn(e.date)} • {fmtTimeEn(e.at)}</div></div>
          <div className={`font-bold shrink-0 ${e.type === 'dilam' ? 'text-green-600' : 'text-red-500'}`}>{e.type === 'dilam' ? '+' : '−'}{fmtTk(e.amount)}</div>
        </div>)}
        <button onClick={() => setView('report')} className="w-full py-3 font-bold text-[15px]" style={{ color: G }}>সম্পূর্ণ রিপোর্ট দেখুন</button>
      </div>}
    </div>
    {confirmDelCust && <div className="fixed inset-0 z-[70] flex items-center justify-center px-4"><div className="absolute inset-0 bg-black/50" onClick={() => setConfirmDelCust(false)} />
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-[360px] p-5 space-y-3">
        <h2 className="font-bold text-lg">কাস্টমার ডিলিট করবেন?</h2>
        <p className="text-sm text-gray-600"><b>{sel.name}</b>-এর সব হিসাবের এন্ট্রি ({bnNum(sel.entries.length)}টি) সহ পুরো কাস্টমার মুছে যাবে। এটা ফেরত আনা যাবে না।</p>
        <button onClick={() => { onDeleteCustomer(sel.id); setConfirmDelCust(false); setView('home'); say('কাস্টমার ডিলিট হয়েছে') }} className="w-full bg-red-500 text-white font-bold rounded-xl py-3">হ্যাঁ, ডিলিট করুন</button>
        <button onClick={() => setConfirmDelCust(false)} className="w-full text-gray-500 py-1">বাতিল</button>
      </div></div>}
  </div>

  // ── Ledger home ───────────────────────────────────────────────────
  return <div>
    <div className="bg-white px-4 py-3 flex items-center gap-2 shadow-sm sticky top-0 z-20">
      <Logo size={40} />
      <div className="min-w-0 flex-1"><div className="text-[#2f80ed] font-semibold truncate">{shop}</div><div className="text-sm text-gray-500">{userPhone}</div></div>
      <button onClick={() => { setShopDraft(shop); setShopEdit(e => !e) }} aria-label="দোকানের নাম এডিট" className="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center shrink-0"><I d={P.edit} size={16} color="#374151" /></button>
    </div>
    {shopEdit && <div className="bg-white px-4 pb-3 pt-1 flex gap-2 shadow-sm">
      <input value={shopDraft} onChange={e => setShopDraft(e.target.value)} placeholder="দোকানের নাম" className="flex-1 min-w-0 border border-gray-300 rounded-xl px-3.5 py-2.5 text-[16px]" />
      <button onClick={() => { if (!shopDraft.trim()) { say('দোকানের নাম দিন'); return } setShop(shopDraft.trim()); setShopEdit(false) }} style={{ background: G }} className="text-white font-bold rounded-xl px-5">সেভ</button>
      <button onClick={() => setShopEdit(false)} className="border border-gray-300 font-bold rounded-xl px-4 text-gray-600">বাতিল</button>
    </div>}
    <div className="p-3 pb-28 space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white rounded-2xl shadow-sm p-4 border-2 border-green-500 text-center"><div className="text-gray-500 font-semibold">মোট পাবো</div><div className="text-green-600 font-extrabold text-[22px] mt-1">{fmtTk(totalPabo)}</div></div>
        <div className="bg-white rounded-2xl shadow-sm p-4 text-center"><div className="text-gray-500 font-semibold">মোট দেবো</div><div className="text-red-500 font-extrabold text-[22px] mt-1">{fmtTk(totalDebo)}</div></div>
      </div>
      <label className="flex items-center gap-2.5 bg-white border border-gray-200 rounded-full px-4 py-3 shadow-sm"><I d={P.search} size={19} color="#9ca3af" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="খুঁজুন…" className="flex-1 min-w-0 text-[16px]" /></label>
      <div className="text-sm text-gray-500 px-1">কাস্টমার: {bnNum(custViews.length)}</div>
      {!custViews.length && <p className="text-center text-gray-400 py-10">কোনো কাস্টমার নেই — নতুন কাস্টমার যুক্ত করুন</p>}
      {!!custViews.length && !shownList.length && <p className="text-center text-gray-400 py-10">কিছু পাওয়া যায়নি</p>}
      {shownList.length > 0 && <div className="bg-white rounded-2xl shadow-sm divide-y divide-gray-50 overflow-hidden">
        {shownList.map(v => <button key={v.id} onClick={() => openCustomer(v)} className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-gray-50">
          <Avatar name={v.name} size={46} />
          <div className="flex-1 min-w-0"><div className="font-semibold truncate">{v.name}</div><div className="text-xs text-gray-400">{relTimeBn(v.lastAt)}</div></div>
          <div className={`font-bold shrink-0 ${v.balance < 0 ? 'text-red-500' : 'text-green-600'}`}>{fmtTk(v.balance)}</div>
          <I d={P.chevR} size={18} color="#9ca3af" />
        </button>)}
      </div>}
    </div>
    <div className="fixed bottom-[76px] left-1/2 -translate-x-1/2 w-full max-w-[430px] z-20 px-3 pb-2">
      <div className="flex gap-2 items-stretch">
        <div className={`rounded-2xl px-4 py-2 shadow-md border ${net >= 0 ? 'bg-green-50 border-green-100' : 'bg-red-50 border-red-100'}`}><div className="text-[11px] text-gray-500 font-semibold whitespace-nowrap">Net Balance</div><div className={`font-extrabold whitespace-nowrap ${net >= 0 ? 'text-green-600' : 'text-red-500'}`}>{fmtTk(net)}</div></div>
        <button onClick={openAdd} style={{ background: G }} className="flex-1 text-white font-bold rounded-2xl py-3 shadow-md flex items-center justify-center gap-1.5 text-[16px]"><I d={P.plus} size={20} color="#fff" />কাস্টমার যুক্ত করুন</button>
      </div>
    </div>
  </div>
}

function HistoryPage({hist, back, onRepeat, onRefresh, refreshing}:{hist:Hist[]; back:()=>void; onRepeat:(h:Hist)=>void; onRefresh:()=>void; refreshing:boolean}){
  const [typeF,setTypeF]=useState('All'); const [statusF,setStatusF]=useState('All')
  const typeChips:[string,(h:Hist)=>boolean][]=[['All',()=>true],['Recharge',h=>h.type==='Recharge'],['Drive',h=>h.type==='Drive'],['Offer',h=>h.type==='Regular Offer'||h.type==='Offer'],['Billpay',h=>h.type==='Billpay'],['Order',h=>h.type==='Order'],['Level',h=>h.type==='Level Purchase'],['Add Balance',h=>h.type==='Add Balance'],['Transfer',h=>h.type==='Transfer']]
  const statusChips=['All','Pending','Success','Rejected']
  const matchType = (typeChips.find(([l])=>l===typeF) ?? typeChips[0])[1]
  // Old localStorage entries carry no real status, so a specific status
  // filter shows live requests only; they reappear under "All".
  const shown = hist.filter(h=> matchType(h) && (statusF==='All' ? true : (!h.local && h.status===statusF)))
  const chipCls = (on:boolean)=>`px-3 py-1.5 rounded-full text-[13px] font-bold border whitespace-nowrap ${on?'bg-gray-900 text-white border-gray-900':'bg-white border-gray-300 text-gray-600'}`
  return <div><Head title="History" back={back} right={<button onClick={onRefresh} disabled={refreshing} aria-label="Refresh" title="Refresh" className="w-10 h-10 rounded-full bg-gray-100 border border-gray-200 flex items-center justify-center active:scale-95 disabled:opacity-70"><span className={refreshing ? 'animate-spin inline-flex' : 'inline-flex'}><I d={P.refresh} size={20} color={G}/></span></button>}/>
    <div className="flex gap-1.5 px-3 pt-3 overflow-x-auto no-scrollbar">{typeChips.map(([l])=><button key={l} onClick={()=>setTypeF(l)} className={chipCls(typeF===l)}>{l}</button>)}</div>
    <div className="flex gap-1.5 px-3 pt-2 pb-3 overflow-x-auto no-scrollbar">{statusChips.map(s=><button key={s} onClick={()=>setStatusF(s)} className={chipCls(statusF===s)}>{s}</button>)}</div>
    <HistList hist={shown} onRepeat={onRepeat}/>
  </div>
}
/** Notification feed (drawer "Notification" + top-bar bell): the user's
 *  finished requests as outcome entries (Success ✓ / Rejected ✗, with the
 *  reject reason when the admin gave one) plus admin notices as visually
 *  distinct announcements. Opening this page marks everything as seen
 *  (handled by the App-level effect on the 'notice' route). */
function NotificationPage({entries, back, sndOn, onToggleSound}:{entries:NotifEntry[]; back:()=>void; sndOn:boolean; onToggleSound:()=>void}){
  return <div className="bg-[#cfd4da] min-h-[100dvh] -mb-[76px] pb-6"><div className="bg-white py-3 px-12 relative flex items-center justify-center"><span className="font-semibold text-xl" style={{color:G}}>Notification</span><button onClick={onToggleSound} aria-label={sndOn ? 'Notification sound on' : 'Notification sound off'} title={sndOn ? 'Sound on' : 'Sound off'} className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full hover:bg-gray-100 flex items-center justify-center text-[19px] leading-none">{sndOn ? '🔔' : '🔕'}</button></div>
    {!entries.length && <p className="text-center text-gray-500 py-14">কোনো notification নেই</p>}
    {entries.map(e=> e.kind==='notice'
      ? <div key={e.key} className="m-2 bg-amber-50 border border-amber-200 rounded-2xl p-4 shadow"><div className="flex gap-3"><span className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 bg-amber-400 text-[20px]">📢</span><div className="min-w-0 flex-1"><div className="flex items-center gap-2 flex-wrap"><span className="font-bold text-[16px]">{e.title}</span><span className="text-[10px] font-extrabold uppercase tracking-wide bg-amber-400 text-white px-2 py-0.5 rounded-full">Notice</span></div>{!!e.detail && <p className="text-gray-600 text-sm mt-1 break-words">{e.detail}</p>}<div className="text-gray-400 text-xs mt-1">{e.when}</div></div></div></div>
      : <div key={e.key} className="m-2 bg-white rounded-2xl p-4 shadow"><div className="flex gap-3"><span className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${e.kind==='success' || (e.kind==='adjustment' && e.pos) ? 'bg-green-100' : 'bg-red-100'}`}><I d={e.kind==='adjustment' ? (e.pos ? P.plus : 'M5 12h14') : e.kind==='success' ? P.check : P.x} color={e.kind==='success' || (e.kind==='adjustment' && e.pos) ? G : '#dc2626'} size={22}/></span><div className="min-w-0 flex-1"><div className="font-bold text-[16px] leading-snug">{e.title}</div>{!!e.detail && <p className="text-gray-500 text-sm mt-0.5 break-words">{e.detail}</p>}<div className="text-gray-400 text-xs mt-1">{e.when}</div></div></div></div>)}
    <button onClick={back} className="block mx-auto mt-3 bg-white rounded-full px-8 py-2.5 font-semibold shadow">Back</button></div>
}
/** wa.me wants the number in international format with no '+': a BD local
 *  01… number becomes 8801…; a number already starting 880 is kept as-is. */
function waLink(raw:string): string {
  let d = raw.replace(/\D/g,'')
  if(d.startsWith('0')) d = '880' + d.slice(1)
  return d ? `https://wa.me/${d}` : ''
}
/** Accepts a full t.me URL, a t.me/name link, or a plain @username. */
function tgLink(raw:string): string {
  const v = raw.trim()
  if(!v) return ''
  if(/^https?:\/\//i.test(v)) return v
  const name = v.replace(/^@+/,'').replace(/^t\.me\//i,'')
  return name ? `https://t.me/${name}` : ''
}
/** Facebook / YouTube: use the stored URL as-is; add https:// when a bare
 *  domain was pasted. */
function webLink(raw:string): string {
  const v = raw.trim()
  if(!v) return ''
  return /^https?:\/\//i.test(v) ? v : `https://${v}`
}
/** Official brand glyphs (simple-icons style, fill paths) in their real
 *  brand colours for the Helpline channels; Call and Chat have no brand,
 *  so they use the app's clean stroke icons in brand green. */
const BRAND_PATHS: Record<string,{d:string; fill:string}> = {
  whatsapp:{ fill:'#25D366', d:'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z' },
  telegram:{ fill:'#229ED9', d:'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z' },
  facebook:{ fill:'#1877F2', d:'M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z' },
  youtube:{ fill:'#FF0000', d:'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z' },
}
function BrandLogo({kind, size=30}:{kind:string; size?:number}){
  if(kind==='call') return <I d={P.phone} size={size-4} color={G}/>
  if(kind==='chat') return <I d={P.headset} size={size-4} color={G}/>
  const b = BRAND_PATHS[kind]
  if(!b) return <I d={P.headset} size={size-4} color={G}/>
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={b.fill} aria-hidden="true"><path d={b.d}/></svg>
}
function HelplinePage({back, support, loggedIn}:{back:()=>void; support:SupportContacts; loggedIn:boolean}){
  const wa = waLink(support.whatsapp)
  const tg = tgLink(support.telegram)
  const callHref = support.call.trim() ? `tel:${support.call.trim()}` : ''
  // Chat goes to the richest staffed channel available: WhatsApp first,
  // then Telegram, then a plain phone call.
  const rows: {label:string; logo:string; href:string}[] = [
    { label:'Call Support', logo:'call', href: callHref },
    { label:'Whatsapp', logo:'whatsapp', href: wa },
    { label:'Telegram', logo:'telegram', href: tg },
    { label:'Facebook', logo:'facebook', href: webLink(support.facebook) },
    { label:'Youtube', logo:'youtube', href: webLink(support.youtube) },
    { label:'Chat', logo:'chat', href: wa || tg || callHref },
  ]
  return <div className="bg-[#f1f2f4] min-h-[100dvh] -mb-[76px]"><div className="p-4"><h1 className="text-2xl font-extrabold mb-4" style={{color:G}}>Helpline</h1>
    {!loggedIn
      ? <div className="bg-white rounded-2xl shadow-sm p-5 text-center space-y-2">
          <p className="text-[17px] font-bold text-gray-700">Login-এর পর Helpline পাবেন</p>
          <p className="text-sm text-gray-500 leading-relaxed">সাপোর্টের সাথে যোগাযোগ করতে আগে Login করুন। Login-এর পর এই Helpline থেকেই Call, WhatsApp, Telegram — সব মাধ্যমে আমাদের সাথে কথা বলতে পারবেন।</p>
        </div>
      : <div className="space-y-3">{rows.map(r=> r.href
          ? <a key={r.label} href={r.href} {...(r.href.startsWith('tel:') ? {} : { target:'_blank', rel:'noreferrer' })} className="group cursor-pointer w-full bg-white rounded-full flex items-center gap-4 py-2 pl-2 pr-4 shadow-sm text-left"><CircleBadge size={52}><BrandLogo kind={r.logo} size={30}/></CircleBadge><span className="text-[19px]">{r.label}</span></a>
          : <div key={r.label} className="w-full bg-white rounded-full flex items-center gap-4 py-2 pl-2 pr-4 text-left shadow-sm"><span className="w-[52px] h-[52px] rounded-full bg-white border border-gray-200 shadow-sm flex items-center justify-center shrink-0"><span style={{opacity:.45}} className="flex"><BrandLogo kind={r.logo} size={30}/></span></span><span className="text-[19px] text-gray-500">{r.label}</span><span className="ml-auto text-sm font-semibold text-gray-400 shrink-0">শীঘ্রই আসছে</span></div>)}</div>}
    <button onClick={back} className="mt-6 text-gray-500 underline">Back</button></div></div>
}
function SearchPage({query, setQuery, hist, buyOffer, back, offers: allOffers}:{query:string; setQuery:(s:string)=>void; hist:Hist[]; buyOffer:(o:Offer)=>void; back:()=>void; offers:Offer[]}){
  const needle = query.trim().toLowerCase()
  const offers = allOffers.filter(o=>`${o.title} ${o.op} ${o.kind} ${o.validity} ${o.price} ${effectiveCategory(o) ?? ''}`.toLowerCase().includes(needle))
  const hs = hist.filter(h=>(h.title+h.detail).toLowerCase().includes(needle))
  const empty = needle && !offers.length && !hs.length
  return <div><div style={{background:G}} className="p-3 sticky top-0 z-20"><div className="bg-white rounded-xl flex items-center px-4 py-3 gap-2"><input autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search" className="flex-1 min-w-0 text-[17px]"/><I d={P.search} size={28}/></div></div>
    <button onClick={back} className="m-3 text-sm text-gray-500 underline">← পেছনে</button>
    {(!needle) && <p className="text-center text-gray-400 pt-16 text-xl">Offer ও history খুঁজতে লিখুন</p>}
    {empty && <p className="text-center pt-24 text-[32px]">কিছু পাওয়া যায়নি</p>}
    {!!needle && offers.length>0 && <div className="px-3 space-y-2">{offers.map(o=><button key={o.id} onClick={()=>buyOffer(o)} className="w-full bg-white rounded-xl p-4 text-left shadow-sm"><b>{o.title}</b><div className="text-sm text-gray-500">{o.op} • ৳{effPrice(o)} • {o.validity}{effectiveCategory(o)?` • ${effectiveCategory(o)}`:''}</div></button>)}</div>}
    {!!needle && hs.length>0 && <div className="mt-3"><HistList hist={hs}/></div>}
  </div>
}
function AddUser({back, add, exists}:{back:()=>void; add:(u:UserT)=>void; exists:(normalized:string)=>boolean}){
  const [n,setN]=useState(''); const [m,setM]=useState(''); const [err,setErr]=useState('')
  const save = ()=>{
    if(!n.trim()){ setErr('নাম দিন'); return }
    const num = normalizeMobile(m)
    if(!/^01[3-9]\d{8}$/.test(num)){ setErr('সঠিক বাংলাদেশি মোবাইল নম্বর দিন।'); return }
    if(exists(num)){ setErr('এই নম্বরটি আগেই saved contacts-এ আছে।'); return }
    add({ name: n.trim(), mobile: num })
  }
  return <div><Head title="Add user" back={back}/><div className="m-3 bg-white rounded-2xl shadow p-5 space-y-3"><input value={n} onChange={e=>setN(e.target.value)} placeholder="User name" className="w-full border border-gray-300 rounded-xl px-4 py-3"/><input value={m} onChange={e=>setM(e.target.value)} placeholder="Mobile number" inputMode="tel" className="w-full border border-gray-300 rounded-xl px-4 py-3"/>{!!err && <p className="text-red-600 text-sm font-semibold">{err}</p>}<button onClick={save} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3.5">Save User</button></div></div>
}
function MyUser({back, users, pick}:{back:()=>void; users:UserT[]; pick:(u:UserT)=>void}){ return <div><Head title="My user" back={back}/>{!users.length && <p className="text-center text-gray-400 py-14">No items to display</p>}<div className="p-3 space-y-2">{users.map((u,i)=><button key={i} onClick={()=>pick(u)} className="w-full text-left bg-white rounded-xl p-4 shadow-sm"><b>{u.name}</b><div className="text-sm text-gray-500">{u.mobile}</div><div className="text-[13px] font-bold mt-1" style={{color:G}}>Recharge করতে tap করুন</div></button>)}</div></div> }
function SuccessPage({go}:{go:(r:string,t?:string)=>void}){ return <div className="flex flex-col items-center pt-24 px-6 text-center"><span className="w-20 h-20 rounded-full flex items-center justify-center" style={{background:'#e8f9ec'}}><I d={P.check} size={44} color={G}/></span><h1 className="text-2xl font-extrabold mt-4">Request পাঠানো হয়েছে!</h1><p className="text-gray-500 mt-1">আপনার request টি এখন <b className="text-orange-500">Pending</b> আছে। সম্পন্ন হলে History-তে <b className="text-green-600">Success</b> দেখতে পারবেন।</p><button onClick={()=>go('home','home')} style={{background:G}} className="text-white font-bold rounded-full px-10 py-3 mt-6">Home-এ যান</button><button onClick={()=>go('history')} className="mt-3 text-[#2f80ed] font-semibold">History দেখুন</button></div> }
function TransferPage({back, bal, done}:{back:()=>void; bal:Bal; done:(amt:number,from:string)=>void}){
  const [amt,setAmt]=useState(''); const [from,setFrom]=useState('main')
  return <div><Head title="Transfer" back={back}/><div className="m-3 bg-white rounded-2xl shadow p-5 space-y-3"><p className="text-sm text-gray-500">Main: ৳{availMain(bal)} • Drive: ৳{availDrive(bal)}</p>
  <div className="grid grid-cols-2 gap-2">{[['main','Main → Drive'],['drive','Drive → Main']].map(([v,l])=><button key={v} onClick={()=>setFrom(v)} className={`rounded-xl py-3 font-semibold border ${from===v?'text-white border-transparent':'border-gray-300'}`} style={from===v?{background:G}:{}}>{l}</button>)}</div>
  <input value={amt} onChange={e=>setAmt(e.target.value)} placeholder="টাকার পরিমাণ (৳)" inputMode="numeric" className="w-full border border-gray-300 rounded-xl px-4 py-3"/>
  <button onClick={()=>{ if(amt&&+amt>0) done(+amt,from)}} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3.5">Transfer</button></div></div>
}
const PRIVACY_POLICY_BN: string[] = [
  'DreamsTelecom ব্যবহার করার সময় আপনার কোন তথ্য কীভাবে রাখা হয়, তা এখানে সহজভাবে বলা হলো।',
  'যা যা সংরক্ষণ করা হয়: আপনার নাম, মোবাইল নম্বর, আপনার balance, আর আপনি যেসব request পাঠান তার বিবরণ ও ইতিহাস (history)।',
  'এই তথ্য একটি নিরাপদ cloud database-এ রাখা হয়, যাতে আপনি যেকোনো ফোন বা browser থেকে login করে নিজের হিসাব দেখতে পারেন। তথ্য শুধু আপনার phone-এর browser-এ থাকে না।',
  'আপনার login password একটি নিরাপদ login ব্যবস্থার মাধ্যমে যাচাই করা হয় — password টি কেউ দেখতে পারে না, সেবা পরিচালনাকারীও না। আপনার transaction PIN শুধু একমুখী hash আকারে রাখা হয়, তাই আসল PIN কারো পক্ষে জানা সম্ভব নয়।',
  'প্রতিটি request সেবা পরিচালনাকারী নিজে হাতে সম্পন্ন করেন। তাই আপনার balance ও request-এর তথ্য তিনি দেখতে পারেন — সেবা দেওয়ার জন্যই এটি দরকার।',
  'আপনার তথ্য কখনো কারো কাছে বিক্রি করা হয় না।',
  'আপনি চাইলে যেকোনো সময় আপনার account ও সব তথ্য মুছে ফেলতে বলতে পারেন। এজন্য Helpline-এ যোগাযোগ করুন — আপনার অনুরোধ অনুযায়ী account মুছে দেওয়া হবে।'
]
/** Short human summary of this device/browser from the user agent, shown
 *  on the My Device page next to the real device id. */
function deviceSummary(): string {
  const ua = navigator.userAgent
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Unknown device'
  const br = /Edg\//i.test(ua) ? 'Edge' : /OPR\//i.test(ua) ? 'Opera' : /Chrome/i.test(ua) ? 'Chrome' : /Firefox/i.test(ua) ? 'Firefox' : /Safari/i.test(ua) ? 'Safari' : 'Browser'
  return `${os} • ${br}`
}
function DetailPage({title, back, say, logout, bal, phone, verifyPinFn, setPinFn, onComplain}:{title:string; back:()=>void; say:(m:string)=>void; logout:()=>void; bal:Bal; phone:string; verifyPinFn:(pin:string)=>Promise<boolean>; setPinFn:(pin:string)=>Promise<void>; onComplain:(text:string)=>Promise<boolean>}){
  const [v,setV]=useState('')
  const [curPin,setCurPin]=useState(''); const [newPin,setNewPin]=useState(''); const [busy,setBusy]=useState(false)
  const [confirmLogout,setConfirmLogout]=useState(false)
  const [complainBusy,setComplainBusy]=useState(false); const [complainDone,setComplainDone]=useState(false)
  const referCode = `DREAMS${phone.replace(/\D/g,'').slice(-6)}`
  const info:Record<string,string>={ 'Two Step':'নতুন device বা browser থেকে login করলে আপনার transaction PIN দিয়ে অতিরিক্ত যাচাই করা হয় — এই সুরক্ষা সবসময় চালু আছে। চেনা device থেকে login করলে এই যাচাই লাগে না, তাই অন্য কারো হাতে আপনার password গেলেও নতুন device থেকে সে ঢুকতে পারবে না।','Share':'বন্ধুদের সাথে DreamsTelecom share করুন।','Complain':'কোনো সমস্যা বা অভিযোগ থাকলে নিচে লিখে পাঠান — আমাদের টিম দেখে ব্যবস্থা নেবে।','My shop History':'আপনার দোকানের tally হিসাব Tally tab-এ দেখা যাবে।','Live recharge':'Live recharge হলো Recharge tab — নম্বর লিখলেই operator নিজে থেকে চেনা হয়ে যায়, তারপর topup request পাঠান। সম্পন্ন না হওয়া পর্যন্ত request টি Pending থাকে।','Notification':'আপনার request-এর ফলাফল (সফল / হয়নি) আর সর্বশেষ ঘোষণা Notification page-এ দেখুন।','Change Pin':'আপনার 4-digit transaction PIN বদলান।','Change Password':'পাসওয়ার্ড বা PIN ভুলে গেছেন? Helpline-এ যোগাযোগ করুন — যাচাইয়ের পর আপনার access reset করে দেওয়া হবে।'}
  const submitComplain = async ()=>{
    if(complainBusy) return
    const text = v.trim()
    if(!text){ say('আগে আপনার অভিযোগটি লিখুন'); return }
    setComplainBusy(true)
    const ok = await onComplain(text)
    setComplainBusy(false)
    if(ok){ setComplainDone(true); setV('') } else { say('অভিযোগ পাঠানো যায়নি — আবার চেষ্টা করুন') }
  }
  const shareRefer = async ()=>{
    const text = `DreamsTelecom-এ আমার referral code: ${referCode}`
    const nav = navigator as Navigator & { share?: (d:{title?:string; text?:string})=>Promise<void> }
    if(typeof nav.share==='function'){ try{ await nav.share({ title:'DreamsTelecom', text }) }catch{ /* user closed the share sheet */ } return }
    void copyText(referCode, say)
  }
  const savePin = async ()=>{
    if(busy) return
    if(!/^\d{4}$/.test(curPin)){ say('আপনার বর্তমান 4-digit PIN দিন'); return }
    if(!/^\d{4}$/.test(newPin)){ say('নতুন PIN ঠিক 4 digit হতে হবে'); return }
    setBusy(true)
    try{
      const ok = await verifyPinFn(curPin)
      if(!ok){ say('ভুল PIN'); setBusy(false); return }
      await setPinFn(newPin); say('PIN বদলানো হয়েছে'); setCurPin(''); setNewPin('')
    }catch(e){ console.error(e); say('PIN বদলানো যায়নি — আবার চেষ্টা করুন।') }
    setBusy(false)
  }
  return <div><Head title={title||'Details'} back={back}/><div className="m-3 bg-white rounded-2xl shadow-sm p-5 space-y-4">
    {title==='Privacy Policy'
      ? <div className="space-y-3">{PRIVACY_POLICY_BN.map((para,i)=><p key={i} className="text-gray-700 leading-relaxed">{para}</p>)}</div>
      : title==='My Device'
      ? <div className="space-y-2"><p className="text-gray-700 leading-relaxed">এই device থেকেই আপনার account-এ login করা আছে।</p><p className="text-gray-700">Device: <b>{deviceSummary()}</b></p><p className="text-gray-700">Device ID: <span className="font-mono text-[13px] break-all">{getDeviceId()}</span></p><p className="text-sm text-gray-500 leading-relaxed">নতুন device থেকে login করলে আপনার transaction PIN দিয়ে অতিরিক্ত যাচাই করা হয়।</p></div>
      : title==='Refer'
      ? <div className="space-y-3"><p className="text-gray-700 leading-relaxed">বন্ধুদের DreamsTelecom-এ আনুন — আপনার নিজের referral code:</p><div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-center font-extrabold text-xl tracking-widest">{referCode}</div><div className="flex gap-2"><button onClick={()=>void copyText(referCode, say)} style={{background:G}} className="flex-1 text-white font-bold rounded-xl py-3">Copy</button><button onClick={()=>void shareRefer()} className="flex-1 border border-gray-300 font-bold rounded-xl py-3">Share</button></div></div>
      : title==='Logout'
      ? <p className="text-gray-700 leading-relaxed">Logout করবেন?</p>
      : <p className="text-gray-700 leading-relaxed">{info[title]||''}</p>}
    {title==='Change Pin' && <><input value={curPin} onChange={e=>setCurPin(e.target.value.replace(/\D/g,'').slice(0,4))} type="password" inputMode="numeric" placeholder="বর্তমান PIN (4 digit)" className="w-full border border-gray-300 rounded-xl px-4 py-3"/><input value={newPin} onChange={e=>setNewPin(e.target.value.replace(/\D/g,'').slice(0,4))} type="password" inputMode="numeric" placeholder="নতুন PIN (4 digit)" className="w-full border border-gray-300 rounded-xl px-4 py-3"/><button onClick={savePin} disabled={busy} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3 disabled:opacity-60">{busy?'সেভ হচ্ছে…':'সেভ করুন'}</button></>}
    {title==='Complain' && (complainDone
      ? <div className="text-center space-y-2 py-2"><span className="inline-flex w-14 h-14 rounded-full items-center justify-center" style={{background:'#e8f9ec'}}><I d={P.check} size={30} color={G}/></span><p className="font-bold text-gray-700">অভিযোগ পৌঁছেছে</p><p className="text-sm text-gray-500">ধন্যবাদ — আমাদের টিম আপনার অভিযোগটি দেখবে।</p></div>
      : <><textarea value={v} onChange={e=>setV(e.target.value)} placeholder="আপনার অভিযোগ লিখুন…" className="w-full border border-gray-300 rounded-xl px-4 py-3" rows={4}/><button onClick={()=>void submitComplain()} disabled={complainBusy} style={{background:G}} className="w-full text-white font-bold rounded-xl py-3 disabled:opacity-60">{complainBusy?'পাঠানো হচ্ছে…':'পাঠান'}</button></>)}
    {title==='Logout' && (confirmLogout
      ? <div className="flex gap-2"><button onClick={logout} className="flex-1 bg-red-500 text-white font-bold rounded-xl py-3">হ্যাঁ, Logout করুন</button><button onClick={()=>setConfirmLogout(false)} className="flex-1 border border-gray-300 font-bold rounded-xl py-3">থাক</button></div>
      : <button onClick={()=>setConfirmLogout(true)} className="w-full bg-red-500 text-white font-bold rounded-xl py-3">Logout</button>)}
  </div></div>
}
/** Commission tier names for the user-doc `level` field (1–4), assigned
 *  by the admin only. Mirrors LEVEL_NAMES in Dreams Desk. */
const LEVEL_NAMES:Record<number,string>={1:'Normal',2:'Silver',3:'Gold',4:'Diamond'}
const LEVEL_TINTS:Record<number,{bg:string;color:string}>={1:{bg:'#e6f9e8',color:'#009414'},2:{bg:'#e2e8f0',color:'#475569'},3:{bg:'#fef3c7',color:'#b45309'},4:{bg:'#cffafe',color:'#0e7490'}}
function LevelBadge({level}:{level:number}){
  const lv = level===2||level===3||level===4 ? level : 1
  const t = LEVEL_TINTS[lv]
  return <span className="inline-block text-[11px] font-extrabold px-2 py-0.5 rounded-full tracking-wide" style={{background:t.bg,color:t.color}}>{LEVEL_NAMES[lv]}</span>
}
function Drawer({phone, name, level, close, go, setDetail, logout, notifUnread}:{phone:string; name:string; level:number; close:()=>void; go:(r:string,t?:string)=>void; setDetail:(s:string)=>void; logout:()=>void; notifUnread?:number}){
  const [confirmLogout,setConfirmLogout]=useState(false)
  const items:[string,string][]=[['Home','home'],['Live recharge','topup'],['History','history'],['My shop History','tally'],['Level Shop','levels'],['Notification','notice'],['My Device','detail'],['Two Step','detail'],['Change Pin','detail'],['Change Password','detail'],['Logout','detail']]
  const others:[string,string][]=[['Refer','detail'],['Share','detail'],['Complain','detail'],['Helpline','helpline'],['Privacy Policy','detail']]
  const tap=(label:string, r:string)=>{ if(label==='Logout'){ setConfirmLogout(true); return } if(r==='detail'){ setDetail(label); go('detail') } else if(r==='home') go('home','home'); else if(r==='topup') go('topup','recharge'); else if(r==='tally') go('tally','tally'); else go(r) }
  const ICONS:Record<string,string>={'Home':P.home,'Live recharge':P.send,'History':P.clock,'My shop History':P.cart,'Level Shop':P.gem,'Notification':P.bell,'My Device':P.smartphone,'Two Step':P.shield,'Change Pin':P.key,'Change Password':P.lock,'Logout':P.logout,'Refer':P.gift,'Share':P.share,'Complain':P.message,'Helpline':P.headset,'Privacy Policy':P.file}
  const Row=({label,r}:{label:string;r:string})=><button onClick={()=>tap(label,r)} className="group w-full flex items-center gap-3 px-5 py-[10px] text-left hover:bg-gray-50"><span className={`w-9 h-9 rounded-full bg-white border border-gray-200 flex items-center justify-center shrink-0 ${CIRCLE_FX}`}><I d={ICONS[label]||P.file} size={18} color={G}/></span><span className="text-[16px]">{label}</span>{label==='Notification' && !!notifUnread && notifUnread>0 && <span className="ml-auto bg-red-500 text-white text-[11px] font-bold min-w-[20px] h-5 px-1.5 rounded-full flex items-center justify-center shrink-0">{notifUnread>99?'99+':notifUnread}</span>}</button>
  return <div className="fixed inset-0 z-40 flex justify-end"><div className="absolute inset-0 bg-black/50 dt-fade" onClick={close}/>
    <div className="dt-drawer relative bg-white w-[78%] max-w-[320px] h-full overflow-y-auto shadow-xl">
      <div style={{background:G}} className="p-5 pt-8 relative"><button onClick={close} aria-label="Close menu" className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center"><I d={P.x} size={18} color="#fff"/></button><Logo size={64}/><div className="text-white font-extrabold text-xl mt-2">{phone}</div>{name && <div className="text-white/85 font-semibold text-[15px] mt-0.5">{name}</div>}<div className="mt-2"><button onClick={()=>go('levels')} aria-label="Level Shop" className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"><LevelBadge level={level}/></button></div></div>
      <div className="py-2">{items.map(([l,r])=><Row key={l} label={l} r={r}/>)}</div>
      <div className="border-t px-5 pt-3 pb-1 text-gray-400 font-semibold">Others</div>
      <div className="pb-6">{others.map(([l,r])=> l==='Helpline'? <button key={l} onClick={()=>go('helpline')} className="group w-full flex items-center gap-3 px-5 py-[10px] text-left hover:bg-gray-50"><span className={`w-9 h-9 rounded-full bg-white border border-gray-200 flex items-center justify-center shrink-0 ${CIRCLE_FX}`}><I d={P.headset} size={18} color={G}/></span><span className="text-[16px]">{l}</span></button> : <Row key={l} label={l} r={r}/>)}</div>
    </div>
    {confirmLogout && <div className="fixed inset-0 z-50 flex items-center justify-center px-6">
      <div className="absolute inset-0 bg-black/50" onClick={()=>setConfirmLogout(false)}/>
      <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-[320px] p-6 text-center">
        <p className="text-[17px] font-bold text-gray-800">আপনি কি আসলেই Logout করতে চান?</p>
        <div className="flex gap-2 mt-5">
          <button onClick={()=>setConfirmLogout(false)} className="flex-1 border border-gray-300 font-bold rounded-xl py-3">না, থাক</button>
          <button onClick={()=>{ setConfirmLogout(false); logout() }} className="flex-1 bg-red-500 text-white font-bold rounded-xl py-3">হ্যাঁ, Logout করুন</button>
        </div>
      </div>
    </div>}
  </div>
}
function BottomNav({tab, go, openDrawer, setTab}:{tab:string; go:(r:string,t?:string)=>void; openDrawer:()=>void; setTab:(t:string)=>void}){
  const items=[{id:'home',label:'Home',d:P.home,r:'home'},{id:'recharge',label:'Recharge',d:P.send,r:'topup'},{id:'shop',label:'Shop',d:P.cart,r:'shop'},{id:'tally',label:'Tally',d:P.book,r:'tally'},{id:'menu',label:'Menu',d:P.menu,r:'menu'}]
  return <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[430px] bg-white border-t border-gray-200 z-30 flex" style={{paddingBottom:'env(safe-area-inset-bottom)'}}>
    {items.map(it=>{ const active=tab===it.id; return <button key={it.id} onClick={()=>{ if(it.id==='menu'){openDrawer(); return} setTab(it.id); go(it.r, it.id)}} className="flex-1 flex flex-col items-center py-2 gap-0.5" style={active?{background:'#e6f9e8',borderRadius:10}:{}}><I d={it.d} size={26} color={G}/>{it.label && <span className="text-[13px] font-medium" style={{color:G}}>{it.label}</span>}</button>})}
  </nav>
}
