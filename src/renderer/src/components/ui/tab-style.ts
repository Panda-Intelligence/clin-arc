import { cn } from '@/lib/utils'

/** Underline tab used by the review panes: ink text and a 2px ink rule on the selected tab. */
export const tabClass = (selected: boolean): string =>
  cn(
    '-mb-px inline-flex h-11 items-center gap-1.5 border-b-2 px-1 text-sm transition-colors duration-150 focus-visible:keyboard-focus motion-reduce:transition-none',
    selected
      ? 'border-ink font-medium text-foreground'
      : 'border-transparent text-ink-muted hover:text-foreground'
  )
