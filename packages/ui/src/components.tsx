import type { ComponentPropsWithRef, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { cn } from './cn';

/* ------------------------------------------------------------------ */
/* Button                                                              */
/* ------------------------------------------------------------------ */
export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'soft'
  | 'danger'
  | 'outline-danger'
  | 'warning';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: 'md' | 'sm' | 'icon';
  block?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  block = false,
  className,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'ui-btn',
        `ui-btn--${variant}`,
        size === 'sm' && 'ui-btn--sm',
        size === 'icon' && 'ui-btn--icon',
        block && 'ui-btn--block',
        className
      )}
      {...rest}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Badge                                                               */
/* ------------------------------------------------------------------ */
export type BadgeTone = 'neutral' | 'accent' | 'amber' | 'blue' | 'green' | 'red' | 'outline' | 'solid-accent';

export interface BadgeProps extends ComponentPropsWithRef<'span'> {
  tone?: BadgeTone;
  dot?: boolean;
  icon?: ReactNode;
}

export function Badge({ tone = 'neutral', dot = false, icon, className, children, ...rest }: BadgeProps) {
  return (
    <span className={cn('ui-badge', tone !== 'neutral' && `ui-badge--${tone}`, className)} {...rest}>
      {dot ? <span className="ui-badge__dot" aria-hidden="true" /> : null}
      {icon}
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Card                                                                */
/* ------------------------------------------------------------------ */
export interface CardProps extends ComponentPropsWithRef<'div'> {
  flat?: boolean;
}

export function Card({ flat = false, className, ...rest }: CardProps) {
  return <div className={cn('ui-card', flat && 'ui-card--flat', className)} {...rest} />;
}

/* ------------------------------------------------------------------ */
/* Avatar                                                              */
/* ------------------------------------------------------------------ */
export type AvatarTone = 'jade' | 'ochre' | 'slate' | 'plum' | 'teal' | 'rose';

export interface AvatarProps {
  glyph: string;
  tone?: AvatarTone;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/** Geometric letter mark used instead of cartoon avatars (proposal §4.6.1 / §4.6.3). */
export function Avatar({ glyph, tone = 'slate', size = 'md', className }: AvatarProps) {
  return (
    <span
      className={cn('ui-avatar', size === 'sm' && 'ui-avatar--sm', size === 'lg' && 'ui-avatar--lg', className)}
      data-tone={tone}
      aria-hidden="true"
    >
      {glyph}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Segmented control                                                   */
/* ------------------------------------------------------------------ */
export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  title?: string;
}

export interface SegmentedProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  accent?: boolean;
  className?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  accent = false,
  className
}: SegmentedProps<T>) {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (
      key !== 'ArrowRight' &&
      key !== 'ArrowDown' &&
      key !== 'ArrowLeft' &&
      key !== 'ArrowUp' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.ui-seg__item'));
    const currentIndex = buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
    if (currentIndex < 0 || buttons.length === 0) {
      return;
    }
    event.preventDefault();
    let nextIndex = currentIndex;
    if (key === 'ArrowRight' || key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % buttons.length;
    } else if (key === 'ArrowLeft' || key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    } else if (key === 'Home') {
      nextIndex = 0;
    } else if (key === 'End') {
      nextIndex = buttons.length - 1;
    }
    buttons[nextIndex]?.focus();
    const nextOption = options[nextIndex];
    if (nextOption && nextOption.value !== value) {
      onChange(nextOption.value);
    }
  };

  return (
    <div
      className={cn('ui-segmented', size === 'sm' && 'ui-segmented--sm', accent && 'ui-segmented--accent', className)}
      role="group"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="ui-seg__item"
          aria-pressed={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          title={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Switch                                                              */
/* ------------------------------------------------------------------ */
export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  tone?: 'default' | 'warning';
  id?: string;
}

export function Switch({ checked, onChange, label, disabled = false, tone = 'default', id }: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cn('ui-switch', tone === 'warning' && 'ui-switch--warning')}
      onClick={() => {
        onChange(!checked);
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Meter                                                               */
/* ------------------------------------------------------------------ */
export interface MeterProps {
  value: number;
  max?: number;
  tone?: 'accent' | 'amber' | 'red' | 'blue';
  label: string;
  className?: string;
}

export function Meter({ value, max = 100, tone = 'accent', label, className }: MeterProps) {
  const safeMax = max <= 0 ? 1 : max;
  const clamped = Math.max(0, Math.min(safeMax, value));
  const pct = (clamped / safeMax) * 100;
  return (
    <div
      className={cn('ui-meter', tone !== 'accent' && `ui-meter--${tone}`, className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-valuenow={clamped}
    >
      <span className="ui-meter__fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Empty state                                                         */
/* ------------------------------------------------------------------ */
export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('ui-empty', className)}>
      {icon ? <span className="ui-empty__icon">{icon}</span> : null}
      <div className="ui-empty__title">{title}</div>
      {description ? <div className="ui-empty__desc">{description}</div> : null}
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Kbd                                                                 */
/* ------------------------------------------------------------------ */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn('ui-kbd', className)}>{children}</kbd>;
}
