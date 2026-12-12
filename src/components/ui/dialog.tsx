'use client'

/**
 * shadcn/ui-style Dialog primitive, built on Radix and styled with this project's
 * existing modal classes (.modal-backdrop etc.) so it matches the current design.
 * Radix provides the focus trap, Escape-to-close, scroll lock and ARIA wiring.
 */
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from 'react'
import { cn } from '@/lib/utils'

const Dialog = DialogPrimitive.Root
const DialogClose = DialogPrimitive.Close
const DialogTitle = DialogPrimitive.Title
const DialogDescription = DialogPrimitive.Description

const DialogContent = forwardRef<
  ElementRef<typeof DialogPrimitive.Content>,
  ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, ...props }, ref) => (
  <DialogPrimitive.Portal>
    {/* Content nested in Overlay is Radix's documented pattern for a centered, scrollable modal. */}
    <DialogPrimitive.Overlay className="modal-backdrop">
      <DialogPrimitive.Content ref={ref} className={cn('outline-none', className)} {...props}>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Overlay>
  </DialogPrimitive.Portal>
))
DialogContent.displayName = 'DialogContent'

export { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle }
