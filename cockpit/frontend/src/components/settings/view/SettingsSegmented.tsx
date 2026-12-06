// A pill-shaped segmented control for a value you set, one of a few (theme, the CLI new sessions start with,
// permissions, reasoning effort, update channel, how a custom MCP runs). Views you switch between are SettingsTabs.
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { TAB, TRACK } from '@/shared/view/ui';

export type SegmentedOption<T extends string> = { value: T; label: ReactNode; disabled?: boolean };

type SettingsSegmentedProps<T extends string> = {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
};

export default function SettingsSegmented<T extends string>({ value, options, onChange, ariaLabel, disabled }: SettingsSegmentedProps<T>) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn(TRACK, 'inline-flex max-w-full flex-wrap bg-muted')}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled || option.disabled}
          onClick={() => { if (option.value !== value) onChange(option.value); }}
          className={cn(TAB, 'h-(--target-min) cursor-pointer text-ui disabled:cursor-default disabled:text-muted-foreground aria-checked:bg-card aria-checked:text-foreground aria-checked:shadow-(--shadow-pill)')}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
