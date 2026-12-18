'use client'
import { useEffect, useRef, useState } from 'react'
import { motion, easeOut } from 'framer-motion'
import type { Variants } from 'framer-motion'
import { ImageIcon, Loader2, Camera, PenTool, Sparkles, Network } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import type { GeneratedImageSummary } from '@/types'
import { getGeneratedImages, deleteGeneratedImage } from '@/app/actions'
import { ImageCard } from '@/components/chat/ImageCard'
import { ImageGridSkeleton } from '@/components/chat/LoadingSkeletons'
import { Lightbox } from '@/components/ui/Lightbox'
import { downloadFile, imageExt } from '@/lib/download'

interface ImagesViewProps {
  projects: { id: number; name: string }[]
}

// Starter "templates" shown as tiles under the prompt (Gemini-style). Clicking one
// seeds the prompt box so you can fill in the rest — no stock images required.
const TEMPLATES: { label: string; seed: string; icon: typeof Camera; grad: string; color: string }[] = [
  { label: 'Photoreal', seed: 'A photorealistic photo of ', icon: Camera, grad: 'from-primary/15 to-primary/5', color: 'text-primary' },
  { label: 'Logo', seed: 'A minimal flat vector logo of ', icon: PenTool, grad: 'from-success/15 to-success/5', color: 'text-success' },
  { label: 'Concept art', seed: 'Cinematic concept art of ', icon: Sparkles, grad: 'from-warning/15 to-warning/5', color: 'text-warning' },
  { label: 'Diagram', seed: 'A clean labeled diagram of ', icon: Network, grad: 'from-stone-sage/20 to-stone-sage/5', color: 'text-stone-sage' },
]

type ImageFilter = 'all' | 'standalone' | number

function matchesFilter(image: { projectId: number | null }, filter: ImageFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'standalone') return image.projectId == null
  return image.projectId === filter
}

const containerVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.04 } },
}

const itemVariants: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: easeOut } },
}

export function ImagesView({ projects }: ImagesViewProps) {
  const [images, setImages] = useState<GeneratedImageSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [aspectRatio, setAspectRatio] = useState('1:1')
  const [genProjectId, setGenProjectId] = useState<number | null>(null)
  const [filter, setFilter] = useState<ImageFilter>('all')
  const [lightboxImage, setLightboxImage] = useState<GeneratedImageSummary | null>(null)
  const [noKey, setNoKey] = useState(false)
  const promptRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading flag raised just before the async gallery fetch and lowered in its finally; the effect reruns only when the filter changes
    setLoading(true)
    const arg = filter === 'all' ? undefined : filter === 'standalone' ? null : filter
    getGeneratedImages(arg)
      .then(setImages)
      .catch(() => setImages([]))
      .finally(() => setLoading(false))
  }, [filter])

  function seedPrompt(seed: string) {
    setPrompt(seed)
    promptRef.current?.focus()
  }

  async function handleGenerate() {
    if (!prompt.trim() || generating) return
    setGenerating(true)
    try {
      const res = await fetch('/api/images/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: prompt.trim(), aspectRatio, projectId: genProjectId ?? undefined }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string; reason?: string }
        // Two different 503s: no Gemini key (the hint below says where to add
        // one) and no image storage (a deployment setting, not the user's key).
        if (res.status === 503 && body.reason !== 'storage-not-configured') {
          setNoKey(true)
          toast.error('Set a Gemini API key in Settings to generate images.')
          return
        }
        toast.error(body.error ?? 'Image generation failed.')
        return
      }
      const { image } = await res.json() as { image: GeneratedImageSummary }
      // Only into the grid the active filter shows (it is still saved either way).
      if (matchesFilter(image, filter)) setImages(prev => [image, ...prev])
      setPrompt('')
      setNoKey(false)
      toast.success('Image generated.')
    } catch {
      toast.error('Image generation failed.')
    } finally {
      setGenerating(false)
    }
  }

  function handleDelete(id: number) {
    deleteGeneratedImage(id)
      .then(() => {
        setImages(prev => prev.filter(img => img.id !== id))
        toast.success('Image deleted.')
      })
      .catch(() => toast.error('Delete failed.'))
  }

  // Only a gallery with no images at all (under "All") is the bare hero. A
  // filter that matches nothing keeps the filter row, so "All" stays reachable (F17).
  const heroOnly = images.length === 0 && !loading && filter === 'all'

  return (
    <div className="relative isolate flex-1 overflow-y-auto">
      {/* Warm ambient glow behind the hero */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-120 -z-10 bg-[radial-gradient(ellipse_55%_45%_at_50%_16%,color-mix(in_oklab,var(--primary)_13%,transparent),transparent_72%)]"
      />

      {/* Hero — centered "Create images" prompt (Gemini-style). When there are no
          images yet, the hero floats to the vertical center of the view. */}
      <div
        className={cn(
          'max-w-3xl mx-auto w-full px-6 flex flex-col items-center text-center',
          heroOnly ? 'min-h-full justify-center pt-6 pb-12' : 'pt-12',
        )}
      >
        <motion.div
          className="flex flex-col items-center w-full"
          variants={containerVariants}
          initial="hidden"
          animate="show"
        >
          {/* Icon tile with idle float */}
          <motion.div variants={itemVariants}>
            <motion.div
              className="flex items-center justify-center w-12 h-12 rounded-2xl bg-linear-to-br from-primary/20 to-primary/5 ring-1 ring-primary/20"
              animate={{ y: [0, -4, 0] }}
              transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}
            >
              <ImageIcon className="h-6 w-6 text-primary" />
            </motion.div>
          </motion.div>

          {/* Heading with warm gradient clip */}
          <motion.h2
            variants={itemVariants}
            className="mt-3 text-4xl font-serif font-medium bg-linear-to-br from-foreground via-foreground to-primary bg-clip-text text-transparent"
          >
            Create images
          </motion.h2>

          {/* Subtitle */}
          <motion.p variants={itemVariants} className="mt-1.5 text-sm text-muted-foreground">
            Try a template or describe an idea. Created with Nano Banana 2.
          </motion.p>

          {/* no-key hint */}
          {noKey && (
            <motion.div
              variants={itemVariants}
              className="mt-4 w-full rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground"
            >
              No Gemini API key configured.{' '}
              <span className="text-foreground">Add one in Settings → API Keys to enable image generation.</span>
            </motion.div>
          )}

          {/* Prompt bar */}
          <motion.div
            variants={itemVariants}
            className="mt-6 w-full rounded-2xl border border-border bg-card p-3 text-left shadow-sm"
          >
            <textarea
              ref={promptRef}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="Describe your image"
              rows={2}
              className="w-full resize-none bg-transparent px-2 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
              onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) handleGenerate() }}
            />
            <div className="mt-1 flex items-center gap-2 flex-wrap">
              <select
                aria-label="Aspect ratio"
                value={aspectRatio}
                onChange={e => setAspectRatio(e.target.value)}
                className="rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground focus:border-ring focus:outline-none"
              >
                {['1:1', '16:9', '9:16', '4:3', '3:4'].map(r => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
              <select
                aria-label="Target project"
                value={genProjectId ?? ''}
                onChange={e => setGenProjectId(e.target.value === '' ? null : Number(e.target.value))}
                className="rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground focus:border-ring focus:outline-none"
              >
                <option value="">Standalone</option>
                {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <span className="hidden sm:inline text-xs text-muted-foreground">Nano Banana 2</span>
              <button
                onClick={handleGenerate}
                disabled={!prompt.trim() || generating}
                className="ml-auto flex items-center gap-1.5 rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />}
                Generate
              </button>
            </div>
          </motion.div>

          {/* Template tiles */}
          <motion.div
            variants={itemVariants}
            className="mt-5 flex gap-3 overflow-x-auto pb-1 max-w-full justify-center"
          >
            {TEMPLATES.map(t => (
              <motion.button
                key={t.label}
                onClick={() => seedPrompt(t.seed)}
                whileHover={{ y: -3 }}
                whileTap={{ scale: 0.97 }}
                className={cn(
                  'group shrink-0 w-32 h-24 rounded-2xl border border-border bg-linear-to-br p-3 flex flex-col justify-between text-left transition-colors hover:border-primary/30',
                  t.grad,
                )}
              >
                <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-background/60">
                  <t.icon className={cn('h-4 w-4', t.color)} />
                </div>
                <span className="text-xs font-medium text-foreground">{t.label}</span>
              </motion.button>
            ))}
          </motion.div>
        </motion.div>
      </div>

      {/* Gallery — your generated images (hidden in the empty hero state) */}
      {!heroOnly && (
        <div className="max-w-5xl mx-auto w-full px-6 pb-12 pt-8">
          {/* Filter row */}
          <div className="mb-5 flex items-center justify-center gap-2 flex-wrap">
            {(['all', 'standalone'] as const).map(val => (
              <button
                key={val}
                onClick={() => setFilter(val)}
                className={cn(
                  'rounded-full px-3 py-1 text-sm transition-colors',
                  filter === val ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >{val === 'all' ? 'All' : 'Standalone'}</button>
            ))}
            {projects.map(p => (
              <button
                key={p.id}
                onClick={() => setFilter(p.id)}
                className={cn(
                  'rounded-full px-3 py-1 text-sm transition-colors',
                  filter === p.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >{p.name}</button>
            ))}
          </div>

          {loading ? (
            <ImageGridSkeleton />
          ) : images.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">No images here yet.</p>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {images.map(img => (
                <ImageCard
                  key={img.id}
                  image={img}
                  onOpen={setLightboxImage}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <Lightbox
        url={lightboxImage?.url ?? null}
        onClose={() => setLightboxImage(null)}
        onDownload={lightboxImage?.url ? () => downloadFile(lightboxImage.url!, `atelier-image-${lightboxImage.id}.${imageExt(lightboxImage.mediaType)}`) : undefined}
      />
    </div>
  )
}
