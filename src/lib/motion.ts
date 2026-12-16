// House motion vocabulary — shared durations, easing, and variants for the view
// crossfade, list stagger and Radix dialog recipes. Many components still pass
// their own one-off values inline; only what is exported here is shared.
import type { Variants } from 'framer-motion'

const DUR = { fast: 0.15, base: 0.22, view: 0.2, slow: 0.35 } as const

// Ease-out-quint feel — fast start, soft settle. Matches the premium read of the
// existing easeOut usage while giving new work a slightly crisper landing.
const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1]

const STAGGER = 0.04
// Long lists must not crawl: total accumulated stagger delay is capped.
const STAGGER_CAP = 0.3
export const staggerDelay = (i: number) => Math.min(i * STAGGER, STAGGER_CAP)

// Top-level view crossfade: enter rises, exit is a faster pure fade so the swap
// reads as one motion instead of two.
export const viewVariants: Variants = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0, transition: { duration: DUR.view, ease: EASE_OUT } },
  exit: { opacity: 0, transition: { duration: 0.12, ease: 'easeIn' } },
}

// tailwindcss-animate recipes for Radix dialogs — one copy so retiming them is a
// single edit. Tailwind's scanner reads the full strings from this
// file, so consumers can interpolate them into className template literals.
export const DIALOG_OVERLAY_ANIM =
  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-200'
export const DIALOG_CONTENT_ANIM =
  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-top-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-200'
