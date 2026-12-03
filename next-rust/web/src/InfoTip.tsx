import { useId, useRef, useState } from 'react';
import { Info } from 'lucide-react';
export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  const id = useId(),
    root = useRef<HTMLSpanElement>(null),
    [open, setOpen] = useState(false);
  return (
    <span
      className="info-tip"
      ref={root}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        if (!root.current?.contains(document.activeElement)) setOpen(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          setOpen(false);
          e.stopPropagation();
        }
      }}
    >
      <button
        type="button"
        className="info-button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
      >
        <Info size={15} />
      </button>
      {open && (
        <span id={id} role="tooltip" className="info-tooltip">
          {children}
        </span>
      )}
    </span>
  );
}
