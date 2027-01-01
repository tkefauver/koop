// Small shared UI primitives: icons, icon buttons, popovers, menus, modals.
import { ReactNode, useEffect, useLayoutEffect, useRef, useState, forwardRef, ButtonHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';

export function Icon({ path, size = 24, className }: { path: string; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className ?? ''}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string; size?: number; small?: boolean; active?: boolean };

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ icon, label, size, small, active, className, ...rest }, ref) {
  return (
    <button ref={ref} type="button" className={`icon-btn ${small ? 'small' : ''} ${active ? 'active' : ''} ${className ?? ''}`} aria-label={label} title={label} {...rest}>
      <Icon path={icon} size={size ?? (small ? 18 : 24)} />
    </button>
  );
});

export function usePopover() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return { ref, open, setOpen, toggle: () => setOpen((o) => !o), close: () => setOpen(false) };
}

export function Popover({ anchor, open, onClose, children, className, placement = 'bottom-start' }: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  placement?: 'bottom-start' | 'bottom-end' | 'top-start';
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor || !box.current) return;
    const place = () => {
      if (!box.current) return;
      const a = anchor.getBoundingClientRect();
      const b = box.current.getBoundingClientRect();
      const vw = window.innerWidth;
      const vv = window.visualViewport; // excludes the on-screen keyboard
      const vh = vv ? Math.min(window.innerHeight, vv.offsetTop + vv.height) : window.innerHeight;
      let left = placement === 'bottom-end' ? a.right - b.width : a.left;
      let top = placement === 'top-start' ? a.top - b.height - 4 : a.bottom + 4;
      if (left + b.width > vw - 8) left = vw - b.width - 8;
      if (left < 8) left = 8;
      if (top + b.height > vh - 8) top = Math.max(8, a.top - b.height - 4);
      if (top < 8) top = 8;
      setPos({ left, top });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchor, placement]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor?.contains(t)) return;
      // Clicks inside a nested popover belong to it.
      if ((t as Element).closest?.('.popover')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, anchor, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      ref={box}
      className={`popover ${className ?? ''}`}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

export function MenuItem({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="menu-item" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export function Modal({ children, onClose, className, label }: { children: ReactNode; onClose: () => void; className?: string; label?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.popover')) {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className ?? ''}`} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** Auto-growing textarea. */
export const AutoTextarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function AutoTextarea(props, ref) {
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const resize = () => {
    const el = inner.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  };
  useLayoutEffect(resize, [props.value]);
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => resize());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <textarea
      rows={1}
      {...props}
      ref={(el) => {
        inner.current = el;
        if (typeof ref === 'function') ref(el);
        else if (ref) ref.current = el;
      }}
    />
  );
});
