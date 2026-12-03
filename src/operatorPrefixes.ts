// ── Operator prefix validation for target mobile numbers ────────────────────
// Shared by Topup/Recharge, Drive packs and Regular Offers: the number the
// user sends money/packs TO must be exactly 11 digits and its prefix must
// belong to the operator the user selected. Billpay account/meter numbers
// are NOT mobile numbers and never come through here.

// Strip spaces/dashes and fold an international +880 number back to the
// local 01… form so both writings validate the same way.
export function normalizeMobile(raw: string): string {
  let d = (raw || '').replace(/\D/g, '')
  if (d.length === 13 && d.startsWith('880')) d = '0' + d.slice(3)
  return d
}

type OpRule = { label: string; prefixes: string[]; match: (name: string) => boolean }
const word = (n: string, w: string) => n.split(/[^a-z]+/).includes(w)

// Matched against the catalogue operator name (lower-cased). The combined
// Robi+Airtel entry must be tested before the single-operator rules.
const OPERATOR_RULES: OpRule[] = [
  { label: 'Robi+Airtel', prefixes: ['016', '018'], match: n => n.includes('robi') && n.includes('airtel') },
  { label: 'GP',          prefixes: ['013', '017'], match: n => n.includes('grameen') || word(n, 'gp') },
  { label: 'Robi',        prefixes: ['018'],        match: n => n.includes('robi') },
  { label: 'Airtel',      prefixes: ['016'],        match: n => n.includes('airtel') },
  { label: 'Banglalink',  prefixes: ['014', '019'], match: n => n.includes('banglalink') },
  { label: 'Teletalk',    prefixes: ['015'],        match: n => n.includes('teletalk') },
  { label: 'Skitto',      prefixes: ['013', '017'], match: n => n.includes('skitto') },
  { label: 'Brilliant',   prefixes: ['096'],        match: n => n.includes('brilliant') },
  { label: 'RYZE',        prefixes: ['014', '019'], match: n => n.includes('ryze') },
]

// Which operator a prefix belongs to (for the "this looks like X" message).
// Shared prefixes resolve to their primary owner (013/017 → GP, 014/019 →
// Banglalink); they are only consulted after the selected operator's own
// prefix list has already rejected the number.
const PREFIX_OWNER: Record<string, string> = {
  '013': 'GP', '017': 'GP',
  '018': 'Robi',
  '016': 'Airtel',
  '014': 'Banglalink', '019': 'Banglalink',
  '015': 'Teletalk',
  '096': 'Brilliant',
}

/** Best-effort operator label for a number, from its prefix alone
 *  ('GP', 'Robi', …) — used to pre-pick the operator when a saved
 *  contact is tapped. '' when the prefix is unknown. */
export function detectOperatorLabel(raw: string): string {
  const num = normalizeMobile(raw)
  if (num.length < 3) return ''
  return PREFIX_OWNER[num.slice(0, 3)] ?? ''
}

export type NumberCheck = { ok: true; number: string } | { ok: false; error: string }

export function validateTargetNumber(raw: string, operatorName?: string): NumberCheck {
  const num = normalizeMobile(raw)
  if (num.length !== 11) return { ok: false, error: 'মোবাইল নম্বর ঠিক 11 digit হতে হবে।' }
  const rule = OPERATOR_RULES.find(r => r.match((operatorName || '').toLowerCase()))
  if (!rule) {
    // Unknown / auto-detect operator: generic Bangladeshi mobile check.
    if (!/^01[3-9]\d{8}$/.test(num)) return { ok: false, error: 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন — নম্বরটি 01 দিয়ে শুরু হয়ে 11 digit হতে হবে।' }
    return { ok: true, number: num }
  }
  const prefix = num.slice(0, 3)
  if (rule.prefixes.includes(prefix)) return { ok: true, number: num }
  const owner = PREFIX_OWNER[prefix]
  if (owner && owner !== rule.label) {
    return { ok: false, error: `এই নম্বরটি ${owner} (${prefix})-এর মনে হচ্ছে, কিন্তু আপনি ${rule.label} বেছে নিয়েছেন।` }
  }
  return { ok: false, error: `এই নম্বরটি ${rule.label}-এর নয় — ${rule.label} নম্বর শুরু হয় ${rule.prefixes.join(' / ')} দিয়ে।` }
}
