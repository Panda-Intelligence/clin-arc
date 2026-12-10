import { cn } from '@/lib/utils'

/** Quiet pill tab: muted text, a soft surface behind the selected tab, no borders. */
export const tabClass = (selected: boolean): string =>
  cn(
    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors duration-150 focus-visible:keyboard-focus motion-reduce:transition-none',
    selected
      ? 'bg-hairline/70 font-medium text-foreground'
      : 'text-ink-muted hover:bg-hairline/40 hover:text-foreground'
  )
