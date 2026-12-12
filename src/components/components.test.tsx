// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/' }))

import { GuardrailForm } from './GuardrailForm'
import { TokenSearch } from './TokenSearch'
import { WalletModal } from './WalletModal'

const MINT = 'Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump'

describe('TokenSearch', () => {
  it('shows an accessible error and does not navigate on invalid input', async () => {
    push.mockClear()
    const user = userEvent.setup()
    render(<TokenSearch />)
    const input = screen.getByLabelText(/mint address or paste a token url/i)
    await user.type(input, 'definitely-not-a-mint')
    await user.click(screen.getByRole('button', { name: /analyze token/i }))
    expect(screen.getByRole('alert')).toHaveTextContent(/doesn’t look like a Solana mint address/i)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(push).not.toHaveBeenCalled()
  })

  it('navigates to /analyze/<mint> on valid input via Enter, and clears the error while typing', async () => {
    push.mockClear()
    const user = userEvent.setup()
    render(<TokenSearch />)
    const input = screen.getByLabelText(/mint address or paste a token url/i)
    await user.type(input, 'x{Enter}')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await user.clear(input)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.type(input, `${MINT}{Enter}`)
    expect(push).toHaveBeenCalledWith(`/analyze/${MINT}`)
  })

  it('prefills the example mint without submitting', async () => {
    push.mockClear()
    const user = userEvent.setup()
    render(<TokenSearch />)
    await user.click(screen.getByRole('button', { name: /try example token/i }))
    expect(screen.getByLabelText(/mint address or paste a token url/i)).toHaveValue(MINT)
    expect(push).not.toHaveBeenCalled()
  })
})

function Harness({ Modal }: { Modal: typeof WalletModal }) {
  const [open, setOpen] = useState(true)
  return <Modal open={open} onOpenChange={setOpen} />
}

describe('dialogs (Radix wiring)', () => {
  it('WalletModal is a labelled dialog, offers no working connect, and closes on Escape', async () => {
    const user = userEvent.setup()
    render(<Harness Modal={WalletModal} />)
    const dialog = await screen.findByRole('dialog', { name: /connect wallet/i })
    expect(dialog).toHaveAccessibleDescription(/isn’t available yet/i)
    for (const name of ['Phantom', 'Solflare', 'Backpack']) {
      expect(screen.getByRole('button', { name: new RegExp(name) })).toBeDisabled()
    }
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('GuardrailForm cannot be submitted and changes the threshold unit with the condition', async () => {
    const user = userEvent.setup()
    render(<Harness Modal={GuardrailForm} />)
    await screen.findByRole('dialog', { name: /create guardrail/i })
    expect(screen.getByRole('button', { name: /save guardrail/i })).toBeDisabled()
    expect(screen.getByText('USD')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText(/condition/i), 'top10_above')
    expect(screen.getByText('%')).toBeInTheDocument()
    expect(screen.queryByText('USD')).not.toBeInTheDocument()
  })
})
