'use client'

import { useId, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { EXAMPLE_MINT } from '@/lib/constants'
import { parseMintInput } from '@/lib/validation'
import { Icon } from './Icon'

/** Mint-address / token-URL input. Validates before navigating; makes no API calls. */
export function TokenSearch({ initialValue = '' }: { initialValue?: string }) {
  const router = useRouter()
  const inputId = useId()
  const errorId = `${inputId}-error`
  const [value, setValue] = useState(initialValue)
  const [error, setError] = useState<string | null>(null)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const result = parseMintInput(value)
    if (!result.ok) {
      setError(result.message)
      return
    }
    setError(null)
    router.push(`/analyze/${result.mint}`)
  }

  return (
    <div className="search-wrap">
      <label htmlFor={inputId}>Enter Solana token mint address or paste a token URL</label>
      <form className="search-box" onSubmit={submit} noValidate>
        <Icon name="search" size={21} />
        <input
          id={inputId}
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            if (error) setError(null)
          }}
          placeholder="Paste a Solana token mint address or token link"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={300}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
        <button type="submit" className="button primary">Analyze token <Icon name="arrow" size={17} /></button>
      </form>
      {error && <p id={errorId} className="field-error" role="alert">{error}</p>}
      <div className="search-foot">
        <span><Icon name="shield" size={14} /> Read-only analysis. We never request transaction permissions.</span>
        <button type="button" onClick={() => { setValue(EXAMPLE_MINT); setError(null) }}>Try example token</button>
      </div>
    </div>
  )
}
