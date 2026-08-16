// @vitest-environment jsdom
// The login gate component: shows a full-screen form exactly while the
// surface is gated and unauthenticated, hides it otherwise, drives the login
// verb through the inject face, and swaps to the security-question recovery
// form through the "forgot password" link when questions are configured.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import { AuthGate, type AuthGateProps } from '../src/client/AuthGate.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

/** Seat stub mirroring the real lookup chain: package dictionary, then the key. */
const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

function props(overrides: Partial<AuthGateProps> = {}): AuthGateProps {
  return {
    t: t as AuthGateProps['t'],
    check: vi.fn(async () => false),
    login: vi.fn(async () => true),
    questions: vi.fn(async () => []),
    recover: vi.fn(async () => true),
    subscribeState: vi.fn(() => () => {}),
    ...overrides,
  }
}

describe('AuthGate', () => {
  it('renders nothing while the surface is ungated or already authenticated', async () => {
    const { container } = render(<AuthGate {...props({ check: vi.fn(async () => true) })} />)
    await waitFor(() => { expect(screen.queryByRole('heading')).toBeNull() })
    expect(container.firstChild).toBeNull()
  })

  it('covers the frame with the login card when access is required', async () => {
    render(<AuthGate {...props()} />)
    await waitFor(() => { expect(screen.getByRole('heading', { name: zh['title'] })).toBeDefined() })
    expect(screen.getByLabelText(zh['password.label'])).toBeDefined()
    expect(screen.getByRole('button', { name: zh['action.login'] })).toBeDefined()
    // No questions configured: no recovery link.
    expect(screen.queryByRole('button', { name: zh['forgot.link'] })).toBeNull()
  })

  it('exchanges the password and hides the card on acceptance', async () => {
    const login = vi.fn(async () => true)
    const { container } = render(<AuthGate {...props({ login })} />)
    await waitFor(() => { expect(screen.getByLabelText(zh['password.label'])).toBeDefined() })
    fireEvent.change(screen.getByLabelText(zh['password.label']), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.login'] }))
    await waitFor(() => { expect(login).toHaveBeenCalledWith('secret') })
    await waitFor(() => { expect(screen.queryByRole('heading')).toBeNull() })
    expect(container.firstChild).toBeNull()
  })

  it('shows an inline error and keeps the card on a rejected password', async () => {
    const login = vi.fn(async () => false)
    render(<AuthGate {...props({ login })} />)
    await waitFor(() => { expect(screen.getByLabelText(zh['password.label'])).toBeDefined() })
    fireEvent.change(screen.getByLabelText(zh['password.label']), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: zh['action.login'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['error.invalid']) })
    expect(screen.getByRole('heading', { name: zh['title'] })).toBeDefined()
    expect(screen.getByRole('button', { name: zh['action.login'] })).toBeDefined()
  })

  it('re-checks when the connection reports auth-required', async () => {
    let listener: ((state: ConnectionState | undefined) => void) | undefined
    const check = vi.fn(async () => false)
    const subscribeState = vi.fn((fn: (state: ConnectionState | undefined) => void) => {
      listener = fn
      return () => { listener = undefined }
    })
    render(<AuthGate {...props({ check, subscribeState })} />)
    await waitFor(() => { expect(check).toHaveBeenCalledTimes(1) })
    listener?.('auth-required')
    await waitFor(() => { expect(check).toHaveBeenCalledTimes(2) })
  })

  it('renders English copy when the seat is bound to the English dictionary', async () => {
    const enT = (key: string): string => (en as Record<string, string>)[key] ?? key
    render(<AuthGate {...props({ t: enT as AuthGateProps['t'] })} />)
    await waitFor(() => { expect(screen.getByRole('heading', { name: en['title'] })).toBeDefined() })
  })

  it('answers the configured security questions through the forgot-password flow', async () => {
    const questions = vi.fn(async () => ['First pet name?', 'City of birth?'])
    const recover = vi.fn(async () => true)
    const { container } = render(<AuthGate {...props({ questions, recover })} />)
    await waitFor(() => { expect(screen.getByRole('button', { name: zh['forgot.link'] })).toBeDefined() })
    fireEvent.click(screen.getByRole('button', { name: zh['forgot.link'] }))
    expect(screen.getByRole('heading', { name: zh['recover.title'] })).toBeDefined()
    expect(screen.getByLabelText('First pet name?')).toBeDefined()
    expect(screen.getByLabelText('City of birth?')).toBeDefined()

    fireEvent.change(screen.getByLabelText('First pet name?'), { target: { value: 'Rex' } })
    fireEvent.change(screen.getByLabelText('City of birth?'), { target: { value: 'Ningbo' } })
    fireEvent.click(screen.getByRole('button', { name: zh['recover.action'] }))
    await waitFor(() => { expect(recover).toHaveBeenCalledWith(['Rex', 'Ningbo']) })
    await waitFor(() => { expect(screen.queryByRole('heading')).toBeNull() })
    expect(container.firstChild).toBeNull()
  })

  it('shows an inline error and stays on the recovery form for wrong answers', async () => {
    const recover = vi.fn(async () => false)
    render(<AuthGate {...props({ questions: vi.fn(async () => ['First pet name?']), recover })} />)
    await waitFor(() => { fireEvent.click(screen.getByRole('button', { name: zh['forgot.link'] })) })
    fireEvent.change(screen.getByLabelText('First pet name?'), { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: zh['recover.action'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['error.recover']) })
    expect(screen.getByRole('heading', { name: zh['recover.title'] })).toBeDefined()
  })

  it('returns to the password form from the recovery form', async () => {
    render(<AuthGate {...props({ questions: vi.fn(async () => ['First pet name?']) })} />)
    await waitFor(() => { fireEvent.click(screen.getByRole('button', { name: zh['forgot.link'] })) })
    fireEvent.click(screen.getByRole('button', { name: zh['recover.back'] }))
    await waitFor(() => { expect(screen.getByRole('heading', { name: zh['title'] })).toBeDefined() })
  })
})
