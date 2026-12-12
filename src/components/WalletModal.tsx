'use client'

import { Icon } from './Icon'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'

const wallets = ['Phantom', 'Solflare', 'Backpack']

/**
 * Honest placeholder: real Solana Wallet Adapter integration ships in Phase 5.
 * Nothing here pretends to connect a wallet.
 */
export function WalletModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="wallet-modal">
        <div className="modal-head">
          <div>
            <span className="kicker">SOLANA WALLET</span>
            <DialogTitle>Connect wallet</DialogTitle>
            <DialogDescription>Wallet connection isn’t available yet. You don’t need a wallet to analyze a token.</DialogDescription>
          </div>
          <DialogClose asChild>
            <button aria-label="Close"><Icon name="x" /></button>
          </DialogClose>
        </div>
        {wallets.map((w, i) => (
          <button className="wallet-option" key={w} disabled aria-disabled="true">
            <i className={`wallet-logo w${i}`}>{w[0]}</i>
            <span>{w}</span>
            <small>Coming soon</small>
          </button>
        ))}
        <small>When enabled, connecting will be read-only: you’ll sign a message to prove ownership and will never be asked to approve a transaction.</small>
      </DialogContent>
    </Dialog>
  )
}
