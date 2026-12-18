// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { HomeGreeting } from '@/components/chat/HomeGreeting'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('HomeGreeting', () => {
  it('shows a time-of-day greeting with the name when provided', () => {
    vi.spyOn(Date.prototype, 'getHours').mockReturnValue(14) // afternoon
    render(<HomeGreeting displayName="Daniel Tso" />)
    expect(screen.getByText(/Good afternoon, Daniel Tso/)).toBeTruthy()
  })
  it('omits the comma/name when no name is provided', () => {
    vi.spyOn(Date.prototype, 'getHours').mockReturnValue(8) // morning
    render(<HomeGreeting />)
    expect(screen.getByText('Good morning')).toBeTruthy()
  })
  // F16: the server's clock (and time zone) is not the browser's, so a greeting
  // computed during the server render could differ from the hydrating client's —
  // a hydration mismatch. The greeting is the browser's, after mount.
  it('renders no time-of-day greeting on the server', () => {
    vi.spyOn(Date.prototype, 'getHours').mockReturnValue(14)
    const html = renderToString(<HomeGreeting displayName="Daniel Tso" />)
    expect(html).not.toMatch(/Good (morning|afternoon|evening)/)
  })
})
