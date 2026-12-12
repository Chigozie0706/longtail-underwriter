import type { ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

export type StateVariant = 'empty' | 'loading' | 'error' | 'insufficient' | 'upcoming'

const defaultIcon: Record<Exclude<StateVariant, 'loading'>, IconName> = {
  empty: 'search',
  error: 'x',
  insufficient: 'layers',
  upcoming: 'spark',
}

/** Reusable empty / loading / error / insufficient-data / upcoming state. */
export function StateCard({
  variant,
  title,
  description,
  icon,
  action,
  children,
}: {
  variant: StateVariant
  title: string
  description: string
  icon?: IconName
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <article className="card state-card" role={variant === 'error' ? 'alert' : undefined}>
      <div className={`state-illustration ${variant}`}>
        {variant === 'loading' ? <span className="spinner" /> : <Icon name={icon ?? defaultIcon[variant]} size={variant === 'insufficient' ? 27 : 28} />}
        <i /><i />
      </div>
      <h3>{title}</h3>
      <p>{description}</p>
      {children}
      {action}
    </article>
  )
}
