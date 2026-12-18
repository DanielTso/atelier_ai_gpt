// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { ArtifactSummary } from '@/types'
import { ArtifactThumbnail } from '@/components/chat/ArtifactThumbnail'

// The thumbnail renders lazily once it scrolls into view: report every
// observed card as visible straight away.
beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private cb: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { this.cb([{ isIntersecting: true }]) }
    disconnect() {}
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const artifact = (over: Partial<ArtifactSummary>): ArtifactSummary => ({
  id: 7, chatId: 1, type: 'pdf', title: 'Plan', status: 'ready', downloadUrl: 'https://x.supabase.co/sign/plan.pdf?token=t',
  createdAt: null, format: 'markdown', content: '# Plan', version: 1, ...over,
})

describe('ArtifactThumbnail', () => {
  // F19: browsers block a cross-origin PDF in an iframe; the card embeds the
  // same-origin proxy like ArtifactPreview does, never the signed URL.
  it('embeds a PDF through the same-origin proxy, not the signed URL', () => {
    const { container } = render(<ArtifactThumbnail artifact={artifact({})} />)
    const src = container.querySelector('iframe')?.getAttribute('src') ?? ''
    expect(src.startsWith('/api/artifacts/7/raw')).toBe(true)
    expect(src).not.toContain('supabase')
  })

  it('still shows a type tile for a PDF with no stored file', () => {
    const { container } = render(<ArtifactThumbnail artifact={artifact({ downloadUrl: null })} />)
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('svg')).toBeTruthy()
  })

  it('does not throw on malformed sheet rows', () => {
    const content = JSON.stringify([{ name: 'S', rows: ['not a row', null, ['A', 1]] }])
    const { container } = render(<ArtifactThumbnail artifact={artifact({ type: 'xlsx', format: 'sheets', content })} />)
    expect(container.querySelector('table')?.textContent).toContain('A')
  })

  // Phase E review D5: a null cell read "null"; the preview shows it empty.
  it('shows an empty cell for a null cell, like the preview', () => {
    const content = JSON.stringify([{ name: 'S', rows: [['A', null, 0, false]] }])
    const { container } = render(<ArtifactThumbnail artifact={artifact({ type: 'xlsx', format: 'sheets', content })} />)
    expect([...container.querySelectorAll('td')].map(td => td.textContent)).toEqual(['A', '', '0', 'false'])
  })

  it.each([
    ['html', { type: 'html', content: '<p>Hi</p>', format: 'html' }, 'iframe[srcdoc]'],
    ['xlsx', { type: 'xlsx', content: '[{"name":"S","rows":[["A","B"]]}]', format: 'sheets' }, 'table'],
    ['docx', { type: 'docx', content: 'Some **text**' }, 'div.p-3'],
  ] as const)('renders a %s thumbnail as before (no proxy)', (_type, over, selector) => {
    const { container } = render(<ArtifactThumbnail artifact={artifact(over as Partial<ArtifactSummary>)} />)
    expect(container.querySelector(selector)).toBeTruthy()
    expect(container.querySelector('iframe[src]')).toBeNull()
  })
})
