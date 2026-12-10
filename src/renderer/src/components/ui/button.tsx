import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'

import { cn } from '@/lib/utils'

// Colours follow the shared ClinArc tokens (see assets/main.css): ink for the primary action,
// paper and hairlines for everything else, the conflict tone for destructive actions.
const buttonVariants = cva(
  "inline-flex shrink-0 touch-manipulation items-center justify-center rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-colors duration-150 outline-none select-none motion-reduce:transition-none focus-visible:keyboard-focus disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-ink text-primary-foreground hover:bg-ink-hover',
        outline:
          'border-hairline-strong bg-card text-foreground hover:bg-paper-subtle aria-expanded:bg-paper-subtle',
        secondary: 'bg-paper-subtle text-foreground hover:bg-hairline',
        ghost:
          'text-ink-muted hover:bg-paper-subtle hover:text-foreground aria-expanded:bg-paper-subtle aria-expanded:text-foreground',
        destructive: 'tone-conflict border hover:brightness-[0.97] dark:hover:brightness-110',
        link: 'text-foreground underline underline-offset-4 decoration-hairline-strong hover:decoration-current'
      },
      size: {
        default: 'h-8 gap-1.5 px-3',
        xs: "h-6 gap-1 rounded px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 px-2.5 text-[0.8125rem] [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-10 gap-2 px-4',
        icon: 'size-8',
        'icon-xs': "size-6 rounded [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': "size-7 [&_svg:not([class*='size-'])]:size-3.5",
        'icon-lg': 'size-10'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }): React.JSX.Element {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button }
