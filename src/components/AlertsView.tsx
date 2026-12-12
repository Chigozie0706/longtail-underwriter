'use client'

import { useState } from 'react'
import { GuardrailForm } from './GuardrailForm'
import { Icon } from './Icon'
import { StateCard } from './StateCard'

/** No guardrails or alert history are shown: none exist until persistence (Phase 5) is connected. */
export function AlertsView() {
  const [open, setOpen] = useState(false)
  return (
    <main className="app-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow compact"><Icon name="bell" size={14} /> MARKET MONITORING · UPCOMING</span>
          <h1>Pre-trade guardrails</h1>
          <p>Stay ahead of material changes in the markets you’re watching.</p>
        </div>
        <button className="button primary" onClick={() => setOpen(true)}><Icon name="plus" size={17} /> Create guardrail</button>
      </div>
      <div className="alerts-grid">
        <section>
          <div className="list-heading"><div><h2>Active guardrails</h2><span>None yet</span></div></div>
          <div className="state-grid single">
            <StateCard
              variant="upcoming"
              icon="bell"
              title="Guardrails arrive with the database layer"
              description="A guardrail watches one metric of one token and records a check only when it actually ran. Saving them requires storage, which isn’t connected yet."
            />
          </div>
        </section>
        <aside>
          <div className="list-heading"><div><h2>Alert history</h2><span>Nothing recorded</span></div></div>
          <section className="card history"><p className="muted">History will list only checks that actually ran, each with its evidence and timestamp.</p></section>
        </aside>
      </div>
      <GuardrailForm open={open} onOpenChange={setOpen} />
    </main>
  )
}
