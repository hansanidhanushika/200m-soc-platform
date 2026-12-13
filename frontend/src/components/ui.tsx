import * as Dialog from '@radix-ui/react-dialog';
import { CheckCircle2, Eye, EyeOff, Search, X, XCircle } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { titleCase } from '../lib/format';

export const Sev = ({ v }: { v: string }) => <span className={`badge sev-${v}`}>{v}</span>;
export const Status = ({ v }: { v: string }) => <span className={`badge st-${v}`}>{titleCase(v)}</span>;

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="modal" onCloseAutoFocus={(event) => { if (returnFocus.current?.isConnected) { event.preventDefault(); returnFocus.current.focus({ preventScroll: true }); } }} aria-describedby={undefined} style={wide ? { width: 'min(760px, 94vw)' } : undefined}>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close className="close" aria-label="Close">×</Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Drawer({ title, children, onClose, wide }: { title: ReactNode; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className={wide ? "drawer drawer-wide" : "drawer"} onCloseAutoFocus={(event) => { if (returnFocus.current?.isConnected) { event.preventDefault(); returnFocus.current.focus({ preventScroll: true }); } }} aria-describedby={undefined}>
          <span className="eyebrow">DETAILS</span>
          <Dialog.Close className="close" aria-label="Close details">×</Dialog.Close>
          <Dialog.Title>{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Password field with an eye button that shows or hides what is typed. */
export function PasswordInput({ id, value, onChange, autoComplete = 'new-password', maxLength, placeholder, secretLabel = 'password' }: { secretLabel?: string; id: string; value: string; onChange: (v: string) => void; autoComplete?: string; maxLength?: number; placeholder?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="password-input">
      <input id={id} type={show ? 'text' : 'password'} autoComplete={autoComplete} maxLength={maxLength} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="eye" aria-label={`${show ? 'Hide' : 'Show'} ${secretLabel}`} aria-pressed={show} title={`${show ? 'Hide' : 'Show'} ${secretLabel}`} onClick={() => setShow((v) => !v)}>
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

export function Field({ label, hint, children, id }: { label: string; hint?: string; children: ReactNode; id?: string }) {
  return <div className="field"><label htmlFor={id}>{label}</label>{children}{hint && <span className="hint">{hint}</span>}</div>;
}

export function PageHead({ title, sub, children, eyebrow }: { title: string; sub?: string; children?: ReactNode; eyebrow?: string }) {
  return <div className="heading"><div>{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{sub && <p className="subtitle">{sub}</p>}</div><div className="actions">{children}</div></div>;
}

export function Pager({ page, limit, total, set }: { page: number; limit: number; total: number; set: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="pager"><span>{total} total</span><button className="btn small" disabled={page <= 1} onClick={() => set(page - 1)}>Prev</button><span>{page} / {pages}</span><button className="btn small" disabled={page >= pages} onClick={() => set(page + 1)}>Next</button></div>
  );
}

export function SearchBox({ value, onChange, placeholder = 'Search…', label = 'Search', id, expanded }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string; id?: string; expanded?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(expanded === true);
  const isCollapsible = expanded === undefined;
  function clear() {
    onChange('');
    ref.current?.focus();
  }
  function toggle() {
    if (isCollapsible) {
      setOpen(!open);
      if (!open) requestAnimationFrame(() => ref.current?.focus());
    }
  }
  const showInput = !isCollapsible || open;
  return (
    <div className={`search-box${isCollapsible ? ' collapsible' : ''}${showInput ? ' search-open' : ''}`}>
      <button type="button" className="search-box-icon" aria-label={label} onClick={toggle} tabIndex={isCollapsible ? 0 : -1}>
        <Search size={17} aria-hidden="true" />
      </button>
      {showInput && (
        <input
          ref={ref} id={id} type="search" value={value} placeholder={placeholder} aria-label={label} maxLength={200}
          autoFocus={isCollapsible}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => { if (isCollapsible && !value) setOpen(false); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (value) { clear(); } else if (isCollapsible) { setOpen(false); }
            }
          }}
        />
      )}
      {showInput && value && <button type="button" className="search-box-clear" aria-label={`Clear ${label.toLowerCase()}`} onClick={clear}><X size={16} aria-hidden="true" /></button>}
    </div>
  );
}

export const Empty = ({ children = 'Nothing here yet.', action, onAction }: { children?: ReactNode; action?: string; onAction?: () => void }) => <div className="empty"><p>{children}</p>{onAction && <button className="btn small" onClick={onAction}>{action ?? 'Clear filters'}</button>}</div>;
export const Loading = () => <div className="loading-state" role="status"><span className="loading-indicator" aria-hidden="true" />Loading…</div>;
export const ErrorBox = ({ error, onRetry, retrying = false }: { error: unknown; onRetry?: () => void; retrying?: boolean }) => <div className="error" role="alert"><span>{error instanceof Error ? error.message : 'Something went wrong'}</span>{onRetry && <button className="btn small" disabled={retrying} onClick={onRetry}>{retrying ? 'Retrying…' : 'Try again'}</button>}</div>;

type ToastAction = { label: string; run: () => void | Promise<void> };
type ToastFn = (msg: string, err?: boolean, action?: ToastAction) => void;
const ToastCtx = createContext<ToastFn>(() => {});
export const useToast = () => useContext(ToastCtx);
const TOAST_MS = 6000;
function ToastItem({ item, dismiss }: { item: { id: number; msg: string; err: boolean; action?: ToastAction }; dismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [exiting, setExiting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const remaining = useRef(TOAST_MS);
  const started = useRef(Date.now());
  const exit = () => { setExiting(true); setTimeout(dismiss, 200); };
  const pause = () => { clearTimeout(timer.current); remaining.current -= Date.now() - started.current; };
  const resume = () => { started.current = Date.now(); timer.current = setTimeout(exit, remaining.current); };
  useEffect(() => {
    if (item.action) return;
    timer.current = setTimeout(exit, TOAST_MS);
    return () => clearTimeout(timer.current);
  }, []);
  return <div className={`toast${item.err ? ' err' : ''}${exiting ? ' exit' : ''}`} onMouseEnter={item.action ? undefined : pause} onMouseLeave={item.action ? undefined : resume}>
    <span className="toast-icon">{item.err ? <XCircle size={16} /> : <CheckCircle2 size={16} />}</span>
    <span className="toast-msg">{failure || item.msg}</span>
    {item.action && <button className="toast-action" disabled={busy} onClick={async () => { setBusy(true); try { await item.action!.run(); exit(); } catch (e) { setFailure(e instanceof Error ? e.message : 'Could not undo the change'); setBusy(false); } }}>{busy ? 'Working…' : item.action.label}</button>}
    <button className="toast-close" aria-label="Dismiss notification" onClick={exit}><X size={14} /></button>
    {!item.action && <div className="toast-progress"><div className="toast-bar" /></div>}
  </div>;
}
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; err: boolean; action?: ToastAction }[]>([]);
  const push = useCallback<ToastFn>((msg, err = false, action) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, msg, err, action }]);
  }, []);
  return <ToastCtx.Provider value={push}>{children}<div className="toast-wrap" aria-live="polite">{items.map((i) => <ToastItem key={i.id} item={i} dismiss={() => setItems((x) => x.filter((v) => v.id !== i.id))} />)}</div></ToastCtx.Provider>;
}
