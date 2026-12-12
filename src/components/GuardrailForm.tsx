'use client'

import { useState } from 'react'
import { Icon } from './Icon'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'

/** Conditions map 1:1 to checks the Phase 3 risk engine will compute. */
const conditions = [
  { id: 'liquidity_below', label: 'Liquidity falls below', unit: 'USD', placeholder: '3000000' },
  { id: 'price_deviation_above', label: 'Cross-venue price deviation above', unit: '%', placeholder: '4' },
  { id: 'top10_above', label: 'Top-10 holder concentration above', unit: '%', placeholder: '45' },
  { id: 'venues_below', label: 'Active venues fall below', unit: 'venues', placeholder: '5' },
] as const

export function GuardrailForm({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [conditionId, setConditionId] = useState<(typeof conditions)[number]['id']>('liquidity_below')
  const condition = conditions.find((c) => c.id === conditionId)!

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="guardrail-modal">
        <div className="modal-head">
          <div>
            <span className="kicker">NEW AUTOMATION</span>
            <DialogTitle>Create guardrail</DialogTitle>
            <DialogDescription>Get notified when market conditions cross a threshold you set.</DialogDescription>
          </div>
          <DialogClose asChild>
            <button aria-label="Close"><Icon name="x" /></button>
          </DialogClose>
        </div>
        <label>Token mint address<input placeholder="Solana mint address" autoComplete="off" spellCheck={false} disabled /></label>
        <label>
          Condition
          <select value={conditionId} onChange={(e) => setConditionId(e.target.value as typeof conditionId)}>
            {conditions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <div className="form-row">
          <label>Threshold<div className="input-suffix"><input inputMode="decimal" placeholder={condition.placeholder} disabled /><span>{condition.unit}</span></div></label>
          <label>Notification<select disabled><option>In-app</option></select></label>
        </div>
        <p className="form-note">Saving guardrails needs the database layer, which isn’t connected yet, so this form can’t be submitted.</p>
        <div className="modal-actions">
          <DialogClose asChild><button className="button secondary">Cancel</button></DialogClose>
          <button className="button primary" disabled>Save guardrail</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
