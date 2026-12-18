import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mocks declared before importRoute so vi.doMock captures them
const m = {
  getGeminiApiKey: vi.fn(),
  isStorageConfigured: vi.fn(),
  uploadBuffer: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
  removeObjects: vi.fn(),
  generateImageBytes: vi.fn(),
  createGeneratedImage: vi.fn(),
  isImagePathSaved: vi.fn(),
}

async function importRoute() {
  vi.resetModules()
  vi.doMock('@/lib/settings', () => ({ getGeminiApiKey: m.getGeminiApiKey }))
  vi.doMock('@/lib/storage', () => ({
    isStorageConfigured: m.isStorageConfigured,
    uploadBuffer: m.uploadBuffer,
    createSignedDownloadUrl: m.createSignedDownloadUrl,
    removeObjects: m.removeObjects,
  }))
  vi.doMock('@/lib/image/generate', () => ({ generateImageBytes: m.generateImageBytes }))
  vi.doMock('@/app/actions', () => ({ createGeneratedImage: m.createGeneratedImage }))
  vi.doMock('@/lib/image/imageRows', () => ({ isImagePathSaved: m.isImagePathSaved }))
  const { POST } = await import('@/app/api/images/generate/route')
  return POST
}

function req(body: object) {
  return new Request('http://localhost/api/images/generate', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
}

describe('POST /api/images/generate', () => {
  beforeEach(() => {
    Object.values(m).forEach(f => f.mockReset())
    // Default: storage configured, key set, happy generation
    m.isStorageConfigured.mockReturnValue(true)
    m.getGeminiApiKey.mockResolvedValue('gemini-key')
    m.generateImageBytes.mockResolvedValue({
      bytes: Buffer.from('fake-image'),
      mediaType: 'image/png',
      ext: 'png',
    })
    m.uploadBuffer.mockResolvedValue(undefined)
    m.removeObjects.mockResolvedValue(undefined)
    m.isImagePathSaved.mockResolvedValue(false)
    m.createSignedDownloadUrl.mockResolvedValue('https://storage.example.com/signed-url')
    m.createGeneratedImage.mockResolvedValue({
      id: 42,
      projectId: null,
      prompt: 'a sunset',
      aspectRatio: null,
      mediaType: 'image/png',
      storagePath: 'images/standalone/uuid.png',
      fileSize: 10,
      createdAt: new Date('2026-06-28T00:00:00Z'),
    })
  })

  // Audit C5: the generation is recorded (inside generateImageBytes) against this project.
  it('passes the project to generateImageBytes so the usage row is attributed to it', async () => {
    const POST = await importRoute()
    await POST(req({ prompt: 'a sunset', aspectRatio: '16:9', projectId: 5 }))
    expect(m.generateImageBytes).toHaveBeenCalledWith('a sunset', '16:9', { chatId: null, projectId: 5 })
  })

  it('returns 503 when no Gemini API key is configured', async () => {
    m.getGeminiApiKey.mockResolvedValue(null)
    const POST = await importRoute()
    const res = await POST(req({ prompt: 'a sunset' }))
    expect(res.status).toBe(503)
    const body = await res.json() as { error: string; reason?: string }
    expect(body.error).toMatch(/Gemini API key/i)
    // The Images view tells the two 503s apart by this, not by the wording.
    expect(body.reason).toBe('no-gemini-key')
  })

  it('returns 503 when storage is not configured', async () => {
    m.isStorageConfigured.mockReturnValue(false)
    const POST = await importRoute()
    const res = await POST(req({ prompt: 'a sunset' }))
    expect(res.status).toBe(503)
    const body = await res.json() as { error: string; reason?: string }
    expect(body.error).toMatch(/storage/i)
    expect(body.reason).toBe('storage-not-configured')
  })

  it('returns 400 for invalid request body (empty prompt)', async () => {
    const POST = await importRoute()
    const res = await POST(req({ prompt: '' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 for invalid request body (missing prompt)', async () => {
    const POST = await importRoute()
    const res = await POST(req({ aspectRatio: '16:9' }))
    expect(res.status).toBe(400)
  })

  it('returns 502 when generateImageBytes throws', async () => {
    m.generateImageBytes.mockRejectedValue(new Error('Model refused'))
    const POST = await importRoute()
    const res = await POST(req({ prompt: 'a sunset' }))
    expect(res.status).toBe(502)
    const body = await res.json() as { error: string }
    expect(body.error).toMatch(/Image generation failed/)
  })

  it('happy path: returns 200 with image.url and calls uploadBuffer + createGeneratedImage', async () => {
    const POST = await importRoute()
    const res = await POST(req({ prompt: 'a sunset', aspectRatio: '16:9' }))
    expect(res.status).toBe(200)

    const body = await res.json() as { image: { id: number; url: string } }
    expect(body.image.id).toBe(42)
    expect(body.image.url).toBe('https://storage.example.com/signed-url')

    // uploadBuffer called with a path under images/
    expect(m.uploadBuffer).toHaveBeenCalledOnce()
    const [uploadPath] = m.uploadBuffer.mock.calls[0] as [string, ...unknown[]]
    expect(uploadPath).toMatch(/^images\/standalone\//)

    // createGeneratedImage called with correct data
    expect(m.createGeneratedImage).toHaveBeenCalledOnce()
    const [imgData] = m.createGeneratedImage.mock.calls[0] as [{ prompt: string; aspectRatio: string | null }]
    expect(imgData.prompt).toBe('a sunset')
    expect(imgData.aspectRatio).toBe('16:9')
  })

  it('happy path: scopes storage path to projectId when provided', async () => {
    m.createGeneratedImage.mockResolvedValue({
      id: 7, projectId: 3, prompt: 'test', aspectRatio: null,
      mediaType: 'image/png', storagePath: 'images/3/uuid.png',
      fileSize: 10, createdAt: new Date(),
    })
    const POST = await importRoute()
    await POST(req({ prompt: 'test', projectId: 3 }))

    const [uploadPath] = m.uploadBuffer.mock.calls[0] as [string, ...unknown[]]
    expect(uploadPath).toMatch(/^images\/3\//)
  })

  // Audit B20: the image is uploaded before its row exists, so a failed insert
  // must take the object with it — no row would ever name it again.
  it('insert-failure-removes-the-object: a throwing insert removes the upload and returns a 500', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      m.createGeneratedImage.mockRejectedValue(new Error('db down'))
      const POST = await importRoute()
      const res = await POST(req({ prompt: 'a sunset' }))

      expect(res.status).toBe(500)
      const [uploadPath] = m.uploadBuffer.mock.calls[0] as [string, ...unknown[]]
      expect(m.removeObjects).toHaveBeenCalledExactlyOnceWith([uploadPath])
      expect(m.createSignedDownloadUrl).not.toHaveBeenCalled()
    } finally {
      err.mockRestore()
    }
  })

  it('insert-failure-removes-the-object: an insert that returns no row removes the upload too', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      m.createGeneratedImage.mockResolvedValue(null)
      const POST = await importRoute()
      const res = await POST(req({ prompt: 'a sunset', projectId: 3 }))

      expect(res.status).toBe(500)
      const [uploadPath] = m.uploadBuffer.mock.calls[0] as [string, ...unknown[]]
      expect(m.removeObjects).toHaveBeenCalledExactlyOnceWith([uploadPath])
    } finally {
      err.mockRestore()
    }
  })

  it('still answers 500 when removing the orphan fails too', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      m.createGeneratedImage.mockRejectedValue(new Error('db down'))
      m.removeObjects.mockRejectedValue(new Error('storage down'))
      const POST = await importRoute()
      const res = await POST(req({ prompt: 'a sunset' }))
      expect(res.status).toBe(500)
    } finally {
      err.mockRestore()
      warn.mockRestore()
    }
  })

  it('removes nothing on success', async () => {
    const POST = await importRoute()
    await POST(req({ prompt: 'a sunset' }))
    expect(m.removeObjects).not.toHaveBeenCalled()
  })

  // Review fix round 1, Important 1: an insert whose COMMIT landed but whose
  // acknowledgement was lost throws here too — the gallery row then names the
  // object, and removing it would break the image.
  it('keeps-the-object-when-its-row-was-written: a throwing insert whose row exists removes nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      m.createGeneratedImage.mockRejectedValue(new Error('connection reset after COMMIT'))
      m.isImagePathSaved.mockResolvedValue(true)
      const POST = await importRoute()
      const res = await POST(req({ prompt: 'a sunset' }))

      expect(res.status).toBe(500)
      const [uploadPath] = m.uploadBuffer.mock.calls[0] as [string, ...unknown[]]
      expect(m.isImagePathSaved).toHaveBeenCalledExactlyOnceWith(uploadPath)
      expect(m.removeObjects).not.toHaveBeenCalled()
    } finally {
      err.mockRestore()
    }
  })

  it('keeps the object when the row check itself fails', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      m.createGeneratedImage.mockRejectedValue(new Error('db down'))
      m.isImagePathSaved.mockRejectedValue(new Error('db down'))
      const POST = await importRoute()
      const res = await POST(req({ prompt: 'a sunset' }))

      expect(res.status).toBe(500)
      expect(m.removeObjects).not.toHaveBeenCalled()
    } finally {
      err.mockRestore()
      warn.mockRestore()
    }
  })
})
