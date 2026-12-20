import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

type MenuProps<T extends string> = {
  label: string;
  value: T;
  options: readonly { id: T; label: string; lang?: string }[];
  onChange: (id: T) => void;
  disabled?: boolean;
  children: ReactNode;
};

export function ParkMenu<T extends string>({ label, value, options, onChange, disabled, children }: MenuProps<T>) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    const menu = panel.current!;
    (menu.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menu.querySelector('button'))?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return <div className="park-menu" ref={root}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        close();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      if (!open) return setOpen(true);
      const items = Array.from(panel.current!.querySelectorAll('button'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }}>
    <button type="button" ref={trigger} className="park-menu-trigger" disabled={disabled}
      aria-label={label + ' · ' + options.find(option => option.id === value)?.label}
      aria-expanded={open} aria-haspopup="menu" aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}>
      {children}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="m2 4 4 4 4-4" />
      </svg>
    </button>
    {open && <div id={id} ref={panel} className="park-menu-panel" role="menu" aria-label={label}>
      {options.map(option => <button key={option.id} type="button" role="menuitemradio" tabIndex={-1}
        aria-checked={option.id === value} onClick={() => { close(); onChange(option.id); }}>
        <span lang={option.lang} dir="auto">{option.label}</span>
        {option.id === value && <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="m3 8 3.3 3.3L13 4.7" />
        </svg>}
      </button>)}
    </div>}
  </div>;
}
