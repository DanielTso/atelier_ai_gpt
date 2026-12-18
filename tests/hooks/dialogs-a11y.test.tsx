// @vitest-environment jsdom
//
// Every Radix dialog is described and has a named close button (audit
// 2026-11-12: F12), and the documents dialog's upload zone is reachable from
// the keyboard (F11).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import type { ReactElement } from 'react'

vi.mock('@/app/actions', () =>
  new Proxy({} as Record<string, unknown>, {
    has: (_t, key) => key !== 'then',
    get: (_t, key) => {
      if (typeof key !== 'string' || key === 'then') return undefined
      if (key === 'getProjectDefaults') return vi.fn(async () => ({}))
      if (key === 'getApiKeyStatus') return vi.fn(async () => ({ gemini: false, anthropic: false, tavily: false }))
      if (key === 'getProjectPersonaStats' || key === 'getDocumentChunks') return vi.fn(async () => [])
      return vi.fn(async () => null)
    },
  }),
)
vi.mock('@/hooks/useWebIngest', () => ({
  useWebIngest: () => ({ mapSite: vi.fn(), ingestUrl: vi.fn(), ingestUrls: vi.fn(), busy: false }),
}))

import { AddFromWebDialog } from '@/components/ui/AddFromWebDialog'
import { CreateProjectDialog } from '@/components/ui/CreateProjectDialog'
import { DeleteConfirmDialog } from '@/components/ui/DeleteConfirmDialog'
import { DocumentPreviewDialog } from '@/components/ui/DocumentPreviewDialog'
import { ProjectDefaultsDialog } from '@/components/ui/ProjectDefaultsDialog'
import { ProjectDocumentsDialog as DocumentsDialog } from '@/components/ui/ProjectDocumentsDialog'
import { useProjectDocuments } from '@/hooks/useProjectDocuments'
import { RenameDialog } from '@/components/ui/RenameDialog'
import { SettingsDialog } from '@/components/ui/SettingsDialog'
import { SystemPromptDialog } from '@/components/ui/SystemPromptDialog'
import type { DocumentSummary } from '@/types'

const doc: DocumentSummary = {
  id: 1, filename: 'plan.pdf', mimeType: 'application/pdf', fileSize: 10, chunkCount: 1,
  status: 'ready', errorMessage: null, url: 'signed:plan', thumbnailUrl: null, extractionMethod: 'text',
  revision: 1, updatedAt: null, failedPages: null,
}

const noop = () => {}

// The dialog reads the project's document list from the page's shared store (U13).
function ProjectDocumentsDialog(props: Omit<React.ComponentProps<typeof DocumentsDialog>, 'docs'>) {
  const docs = useProjectDocuments(props.projectId)
  return <DocumentsDialog {...props} docs={docs} />
}

const DIALOGS: Array<[string, () => ReactElement]> = [
  ['AddFromWebDialog', () => <AddFromWebDialog open onOpenChange={noop} projectId={1} onIngested={noop} />],
  ['CreateProjectDialog', () => <CreateProjectDialog open onOpenChange={noop} onCreate={noop} />],
  ['DeleteConfirmDialog', () => <DeleteConfirmDialog open onOpenChange={noop} title="Delete chat" description="This cannot be undone." onConfirm={noop} />],
  ['DocumentPreviewDialog', () => <DocumentPreviewDialog open onOpenChange={noop} document={doc} />],
  ['ProjectDefaultsDialog', () => <ProjectDefaultsDialog open onOpenChange={noop} projectId={1} projectName="Tower" models={[]} />],
  ['ProjectDocumentsDialog', () => <ProjectDocumentsDialog open onOpenChange={noop} projectId={1} projectName="Tower" />],
  ['RenameDialog', () => <RenameDialog open onOpenChange={noop} currentTitle="Old" onRename={noop} />],
  ['SettingsDialog', () => (
    <SettingsDialog
      open onOpenChange={noop} models={[]}
      fontSize="medium" onFontSizeChange={noop}
      messageDensity="comfortable" onMessageDensityChange={noop}
      displayName="" onDisplayNameChange={noop}
    />
  )],
  ['SystemPromptDialog', () => <SystemPromptDialog open onOpenChange={noop} currentPrompt={null} onSave={noop} />],
]

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ documents: [] }), { status: 200 })))
  Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Radix always points the content's aria-describedby at a description id; the
// installed @radix-ui/react-dialog (1.1.19) no longer logs a warning when no
// Dialog.Description renders that id, so the check is that the reference resolves.
describe('Radix dialogs are described and their close buttons named (F12)', () => {
  it.each(DIALOGS)('%s has the description its aria-describedby names', async (_name, make) => {
    await act(async () => { render(make()) })
    const dialog = screen.getByRole('dialog')
    const describedBy = dialog.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const description = document.getElementById(describedBy!)
    expect(description?.textContent?.trim()).toBeTruthy()
  })

  it.each(DIALOGS)('%s has a named close button', async (_name, make) => {
    await act(async () => { render(make()) })
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy()
  })
})

describe('ProjectDocumentsDialog upload zone (F11)', () => {
  it('is reachable from the keyboard and opens the file picker on Enter and Space', async () => {
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    try {
      await act(async () => {
        render(<ProjectDocumentsDialog open onOpenChange={noop} projectId={1} projectName="Tower" />)
      })
      const zone = screen.getByRole('button', { name: /drop a file here or click to upload/i })
      expect(zone.tabIndex).toBe(0)
      zone.focus()
      expect(document.activeElement).toBe(zone)
      fireEvent.keyDown(zone, { key: 'Enter' })
      fireEvent.keyDown(zone, { key: ' ' })
      expect(click).toHaveBeenCalledTimes(2)
      // A mouse click still opens it once.
      fireEvent.click(zone)
      expect(click).toHaveBeenCalledTimes(3)
    } finally {
      click.mockRestore()
    }
  })
})
