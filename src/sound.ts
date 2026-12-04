// New-notification chime, generated with the WebAudio API — no audio
// files. Browsers refuse to run audio before the user's first
// interaction, so the AudioContext is created/resumed lazily on the
// first pointer or key press, and the chime only plays once the
// context is actually running (a tab the user has never touched stays
// silent instead of bursting later). Every failure is swallowed: a
// sound problem must never break the app.

const PREF_KEY = 'dt_sound_on'

/** Sound preference: ON unless the user explicitly turned it off. */
export function soundOn(): boolean {
  try { return localStorage.getItem(PREF_KEY) !== '0' } catch { return true }
}
export function setSoundOn(on: boolean): void {
  try { localStorage.setItem(PREF_KEY, on ? '1' : '0') } catch { /* storage unavailable */ }
}

let ctx: AudioContext | null = null

function ensureCtx(): AudioContext | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AC) return null
      ctx = new AC()
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    return ctx
  } catch { return null }
}

// Warm the context up inside the first real gesture — that is the only
// moment the browser lets audio start.
if (typeof window !== 'undefined') {
  const unlock = () => { ensureCtx() }
  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock)
}

let lastPlay = 0

/** Pleasant two-tone "ding-ding" (~880Hz → ~1318Hz, ~0.35s total, soft
 *  envelope). One call = one chime, however many items arrived
 *  together; calls within 800ms of the previous chime are folded into
 *  it. Never throws. */
export function playNotifChime(): void {
  try {
    if (!soundOn()) return
    const nowMs = Date.now()
    if (nowMs - lastPlay < 800) return
    const ac = ensureCtx()
    if (!ac || ac.state !== 'running') return
    lastPlay = nowMs
    const t0 = ac.currentTime
    const tone = (freq: number, start: number, dur: number) => {
      const osc = ac.createOscillator()
      const gain = ac.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur)
      osc.connect(gain)
      gain.connect(ac.destination)
      osc.start(start)
      osc.stop(start + dur + 0.05)
    }
    tone(880, t0, 0.16)
    tone(1318.5, t0 + 0.14, 0.21)
  } catch { /* sound must never break the app */ }
}
