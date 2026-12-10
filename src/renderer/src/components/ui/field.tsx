import * as React from 'react'
import { cn } from '@/lib/utils'

/** Shared look for text inputs, selects and text areas: paper field, hairline border, ink focus. */
export const controlClass =
  'w-full min-w-0 rounded-md border border-hairline-strong bg-paper px-2.5 text-sm text-foreground outline-none transition-colors duration-150 placeholder:text-ink-faint hover:border-ink-faint focus-visible:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/10 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive motion-reduce:transition-none'

export function Textarea({
  className,
  ...props
}: React.ComponentProps<'textarea'>): React.JSX.Element {
  return <textarea className={cn(controlClass, 'min-h-20 py-2', className)} {...props} />
}

export function NativeSelect({
  className,
  ...props
}: React.ComponentProps<'select'>): React.JSX.Element {
  return <select className={cn(controlClass, 'h-8 cursor-pointer pr-7', className)} {...props} />
}

/** Label + control + optional hint, with the hint wired to the control for screen readers. */
export function Field({
  label,
  hint,
  htmlFor,
  children
}: {
  label: string
  hint?: string
  htmlFor: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${htmlFor}-hint`} className="text-xs leading-relaxed text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
