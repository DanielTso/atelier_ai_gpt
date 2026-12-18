import { describe, it, expect, vi } from 'vitest'

// Importing the modules must not open a database connection.
vi.mock('@/db', () => ({ db: {} }))

import * as actions from '@/app/actions'
import * as chatTurnDb from '@/lib/chatTurnDb'
import * as embeddingRows from '@/lib/embeddingRows'
import * as memorySuggestionRows from '@/lib/memorySuggestionRows'
import * as imageRows from '@/lib/image/imageRows'
import * as artifactRows from '@/lib/artifacts/artifactRows'

// Every export of the 'use server' actions module is a network endpoint any
// browser can call. These writes are made only by route handlers and server
// modules, so they live in server-only modules instead (the document-ingest
// writes have the same guard in document-ingest-commit.test.ts).
describe('the route-only writes are not server actions', () => {
  it.each([
    ['saveMessage', chatTurnDb],
    ['updateChatSummary', chatTurnDb],
    ['saveMessageEmbedding', embeddingRows],
    ['createMemorySuggestions', memorySuggestionRows],
    ['createGeneratedImage', imageRows],
    ['createArtifact', artifactRows],
    ['addArtifactVersion', artifactRows],
  ] as const)('%s is not exported from @/app/actions', (name, home) => {
    expect(Object.keys(actions)).not.toContain(name)
    expect(typeof (home as Record<string, unknown>)[name]).toBe('function')
  })
})
