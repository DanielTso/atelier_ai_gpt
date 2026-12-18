import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockGenerateText = vi.fn()
const mockUpload = vi.fn()
const mockSigned = vi.fn()
const mockGetKey = vi.fn()
const mockIsConfigured = vi.fn(() => true)
const mockGoogle = vi.fn((m: string) => ({ modelId: m }))
const mockRecordUsage = vi.fn<(...a: unknown[]) => Promise<undefined>>(async () => undefined)
const mockRemoveObjects = vi.fn<(paths: string[]) => Promise<void>>(async () => {})

async function load() {
  vi.resetModules()
  // Provide a pass-through `tool` so the real definition (with .execute) comes back.
  vi.doMock('ai', () => ({ tool: (def: unknown) => def, generateText: mockGenerateText }))
  vi.doMock('@ai-sdk/google', () => ({ createGoogleGenerativeAI: () => mockGoogle }))
  vi.doMock('@/lib/settings', () => ({ getGeminiApiKey: mockGetKey }))
  vi.doMock('@/lib/usage', () => ({ recordUsage: mockRecordUsage }))
  vi.doMock('@/lib/storage', () => ({
    isStorageConfigured: mockIsConfigured,
    uploadBuffer: mockUpload,
    createSignedDownloadUrl: mockSigned,
    removeObjects: mockRemoveObjects,
    ARTIFACT_URL_TTL_SECONDS: 86400,
  }))
  return (await import('@/lib/image/tool')).createGenerateImageTool
}

/** The turn's collector (src/lib/image/turnImages.ts): accepts unless told the turn has ended. */
const turn = (accepts = true) => ({ add: vi.fn(() => accepts) })

describe('generate_image tool', () => {
  beforeEach(() => {
    [mockGenerateText, mockUpload, mockSigned, mockGetKey, mockRemoveObjects].forEach(f => f.mockReset())
    mockRemoveObjects.mockResolvedValue(undefined)
    mockIsConfigured.mockReturnValue(true)
    mockGetKey.mockResolvedValue('gkey')
    mockUpload.mockResolvedValue(undefined)
    mockSigned.mockResolvedValue('signed:url')
    mockGenerateText.mockResolvedValue({ files: [{ mediaType: 'image/png', uint8Array: new Uint8Array([1, 2, 3]) }], text: '' })
  })

  it('records the image generation against the chat it ran in', async () => {
    mockRecordUsage.mockClear()
    const make = await load()
    await make({ chatId: 7, projectId: 3, turnImages: turn() }).execute!({ prompt: 'a red barn at dusk' }, {} as never)
    expect(mockRecordUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      chatId: 7, projectId: 3, purpose: 'image-generate', model: 'gemini-3.1-flash-image',
    }))
  })

  it('generates, uploads, and returns a small descriptor (no base64)', async () => {
    const make = await load()
    const out = await make({ chatId: 7, projectId: null, turnImages: turn() }).execute!({ prompt: 'a red barn at dusk' }, {} as never)
    expect(mockGenerateText).toHaveBeenCalled()
    expect(mockUpload).toHaveBeenCalled()
    expect(out).toEqual({
      storagePath: expect.stringMatching(/^attachments\/7\/generated\/.+\.png$/),
      url: 'signed:url',
      // Stable same-origin proxy form for embedding in HTML artifacts (signed url
      // expires). sig is empty when the auth gate is off (test env), hex otherwise.
      embedUrl: expect.stringMatching(/^\/api\/files\/raw\?path=attachments%2F7%2Fgenerated%2F.+\.png&sig=[0-9a-f]*$/),
      mediaType: 'image/png',
      filename: 'generated-image.png',
      fileSize: 3, // byteLength of the mocked image (Uint8Array([1,2,3]))
    })
    // tiny result — no base64 image bytes leak into the conversation
    expect(JSON.stringify(out).length).toBeLessThan(400)
  })

  it('returns an error and skips upload when no Gemini key', async () => {
    mockGetKey.mockResolvedValue(null)
    const make = await load()
    const out = await make({ chatId: 7, projectId: null, turnImages: turn() }).execute!({ prompt: 'x' }, {} as never)
    expect(out).toEqual({ error: expect.stringContaining('unavailable') })
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('returns an error when the model produced no image', async () => {
    mockGenerateText.mockResolvedValue({ files: [], text: 'sorry' })
    const make = await load()
    const out = await make({ chatId: 7, projectId: null, turnImages: turn() }).execute!({ prompt: 'x' }, {} as never)
    expect(out).toEqual({ error: expect.stringContaining('No image') })
    expect(mockUpload).not.toHaveBeenCalled()
  })

  // The server links the image to the reply at turn end (audit B20): the tool
  // hands every uploaded image to the turn instead of leaving it to the client.
  it('reports-upload-to-the-turn: the uploaded image is handed to the turn for linking', async () => {
    const make = await load()
    const turnImages = turn()
    const out = await make({ chatId: 7, projectId: null, turnImages }).execute!({ prompt: 'a red barn at dusk' }, {} as never) as { storagePath: string }
    expect(turnImages.add).toHaveBeenCalledExactlyOnceWith({
      storagePath: out.storagePath, mediaType: 'image/png', filename: 'generated-image.png', fileSize: 3,
    })
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })

  it('late-upload-removed: an image that finishes after the turn ended is removed and reported as an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const make = await load()
      const out = await make({ chatId: 7, projectId: null, turnImages: turn(false) }).execute!({ prompt: 'x' }, {} as never)
      const [path] = mockUpload.mock.calls[0] as unknown as [string]
      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith([path])
      expect(out).toEqual({ error: expect.any(String) })
    } finally {
      warn.mockRestore()
    }
  })

  it('failure-after-upload-removes-the-object: a signing failure leaves no orphan and links nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mockSigned.mockRejectedValue(new Error('sign failed'))
      const make = await load()
      const turnImages = turn()
      const out = await make({ chatId: 7, projectId: null, turnImages }).execute!({ prompt: 'x' }, {} as never)
      const [path] = mockUpload.mock.calls[0] as unknown as [string]
      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith([path])
      expect(turnImages.add).not.toHaveBeenCalled()
      expect(out).toEqual({ error: expect.any(String) })
    } finally {
      warn.mockRestore()
    }
  })
})
