// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'

const { mockUpload } = vi.hoisted(() => ({ mockUpload: vi.fn(async () => {}) }))
vi.mock('@/hooks/useDocumentUpload', () => ({
  useDocumentUpload: () => ({ upload: mockUpload, replace: vi.fn(), uploading: false }),
}))
vi.mock('@/app/actions', () => ({ refreshSignedUrls: vi.fn(async () => []), getDocumentChunks: vi.fn(async () => []) }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { ProjectDocumentsDialog as DocumentsDialog } from '@/components/ui/ProjectDocumentsDialog'
import { useProjectDocuments } from '@/hooks/useProjectDocuments'

function ProjectDocumentsDialog(props: Omit<React.ComponentProps<typeof DocumentsDialog>, 'docs'>) {
  const docs = useProjectDocuments(props.projectId)
  return <DocumentsDialog {...props} docs={docs} />
}

beforeEach(() => {
  mockUpload.mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ documents: [] }), { status: 200 })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const pdf = (name: string) => new File(['%PDF-'], name, { type: 'application/pdf' })

describe('ProjectDocumentsDialog uploads (§2.5 low)', () => {
  it('uploads every file picked, not just the first', async () => {
    render(<ProjectDocumentsDialog open onOpenChange={() => {}} projectId={1} projectName="Tower" />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.multiple).toBe(true)
    await act(async () => { fireEvent.change(input, { target: { files: [pdf('a.pdf'), pdf('b.pdf')] } }) })
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(2))
    expect(mockUpload.mock.calls.map(c => (c as unknown as [File])[0].name)).toEqual(['a.pdf', 'b.pdf'])
  })

  it('uploads every file dropped, not just the first', async () => {
    render(<ProjectDocumentsDialog open onOpenChange={() => {}} projectId={1} projectName="Tower" />)
    const zone = screen.getByRole('button', { name: /drop a file here or click to upload/i })
    await act(async () => { fireEvent.drop(zone, { dataTransfer: { files: [pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf')] } }) })
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(3))
  })
})
