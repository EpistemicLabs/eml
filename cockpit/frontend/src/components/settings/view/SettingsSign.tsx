import { cn } from '@/lib/utils';

/** The Inbox's sign, small: green with a count for something waiting on you, red "!" for something that stopped. */
export default function SettingsSign({ tone, children, label, className }: { tone: 'you' | 'stopped'; children: string | number; label?: string; className?: string }) {
  return (
    <span
      {...(label ? { role: 'img' as const, 'aria-label': label, title: label } : { 'aria-hidden': true })}
      className={cn(
        'inline-grid h-4 min-w-4 flex-shrink-0 place-items-center rounded-md px-1 text-caption leading-none font-semibold tabular-nums',
        tone === 'you' ? 'bg-(--color-v2-you-tint) text-you-ink' : 'bg-(--color-v2-stopped-tint) text-stopped-ink',
        className,
      )}
    >
      {children}
    </span>
  );
}
