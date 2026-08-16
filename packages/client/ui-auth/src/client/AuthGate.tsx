/**
 * Full-screen login gate component. Renders nothing while the surface is
 * ungated or already authenticated; when access is required it covers the
 * whole frame with a password form, or the recovery-question form behind the
 * "forgot password" link when the deployment configured security questions.
 * The check runs on mount and again whenever the connection reports
 * `auth-required` (a session that lapsed mid-use puts the gate back up
 * without a reload).
 */
import { useEffect, useState, type FormEvent } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import css from './AuthGate.module.css'

/** Composed props: the framework `t` seat plus the inject face from apply. */
export interface AuthGateProps {
  /** Translate a key of the `auth` namespace. */
  t: TranslateNS<typeof NS>
  /** Whether this browser may enter the surface (ungated or already authenticated). */
  check: () => Promise<boolean>
  /** Exchange the password (daily or super) for a session cookie; resumes the connection on success. */
  login: (token: string) => Promise<boolean>
  /** The configured recovery question texts, or [] when recovery is not configured. */
  questions: () => Promise<string[]>
  /** Answer every security question for a session; resumes the connection on success. */
  recover: (answers: string[]) => Promise<boolean>
  /** Observe connection state; a later `auth-required` transition re-checks the gate. */
  subscribeState: (listener: (state: ConnectionState | undefined) => void) => () => void
}

type GatePhase = 'checking' | 'required' | 'authenticated'
type GateMode = 'login' | 'recover'

/**
 * The login gate (see module doc).
 * @param props - the framework `t` seat and the inject face.
 */
export function AuthGate({ t, check, login, questions, recover, subscribeState }: AuthGateProps) {
  const [phase, setPhase] = useState<GatePhase>('checking')
  const [mode, setMode] = useState<GateMode>('login')
  const [token, setToken] = useState('')
  const [questionTexts, setQuestionTexts] = useState<readonly string[]>([])
  const [answers, setAnswers] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void check().then((ok) => {
        if (active) setPhase(ok ? 'authenticated' : 'required')
      })
    }
    void refresh()
    // The recovery link only exists when the deployment configured questions.
    void questions().then((texts) => {
      if (active) setQuestionTexts(texts)
    })
    const off = subscribeState((state) => {
      if (state === 'auth-required') refresh()
    })
    return () => {
      active = false
      off()
    }
  }, [check, questions, subscribeState])

  if (phase !== 'required') return null

  const enterRecover = (): void => {
    setMode('recover')
    setAnswers(questionTexts.map(() => ''))
    setInvalid(false)
  }

  const submitLogin = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy || token === '') return
    setBusy(true)
    setInvalid(false)
    const accepted = await login(token)
    setBusy(false)
    if (accepted) {
      setPhase('authenticated')
      setToken('')
    } else {
      setInvalid(true)
    }
  }

  const submitRecover = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy || answers.some(answer => answer === '')) return
    setBusy(true)
    setInvalid(false)
    const accepted = await recover(answers)
    setBusy(false)
    if (accepted) {
      setPhase('authenticated')
      setMode('login')
      setAnswers([])
    } else {
      setInvalid(true)
    }
  }

  return (
    <div className={css.gate}>
      {mode === 'login' ? (
        <form className={css.card} onSubmit={submitLogin}>
          <h1 className={css.title}>{t('title')}</h1>
          <p className={css.subtitle}>{t('subtitle')}</p>
          <label className={css.field}>
            <span className={css.label}>{t('password.label')}</span>
            <Input
              type="password"
              value={token}
              onChange={(event) => {
                setToken(event.target.value)
                setInvalid(false)
              }}
              placeholder={t('password.placeholder')}
              autoFocus
              autoComplete="current-password"
            />
          </label>
          {invalid && <p className={css.error} role="alert">{t('error.invalid')}</p>}
          <Button variant="primary" type="submit" disabled={busy || token === ''}>
            {busy ? t('action.checking') : t('action.login')}
          </Button>
          {questionTexts.length > 0 && (
            <button type="button" className={css.link} onClick={enterRecover}>
              {t('forgot.link')}
            </button>
          )}
        </form>
      ) : (
        <form className={css.card} onSubmit={submitRecover}>
          <h1 className={css.title}>{t('recover.title')}</h1>
          <p className={css.subtitle}>{t('recover.subtitle')}</p>
          {questionTexts.map((question, index) => (
            <label key={index} className={css.field}>
              <span className={css.label}>{question}</span>
              <Input
                type="text"
                value={answers[index] ?? ''}
                onChange={(event) => {
                  setAnswers(current => current.map((value, at) => (at === index ? event.target.value : value)))
                  setInvalid(false)
                }}
                placeholder={t('answer.placeholder')}
                autoComplete="off"
              />
            </label>
          ))}
          {invalid && <p className={css.error} role="alert">{t('error.recover')}</p>}
          <Button variant="primary" type="submit" disabled={busy || answers.some(answer => answer === '')}>
            {busy ? t('recover.checking') : t('recover.action')}
          </Button>
          <button
            type="button"
            className={css.link}
            onClick={() => {
              setMode('login')
              setInvalid(false)
            }}
          >
            {t('recover.back')}
          </button>
        </form>
      )}
    </div>
  )
}
