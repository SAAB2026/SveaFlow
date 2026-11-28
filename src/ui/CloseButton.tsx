import { useEffect, useRef, type CSSProperties, type MouseEvent, type Ref } from 'react';
import { X } from 'lucide-react';

/** The one close button every card, panel and dialog uses: a 28px round target with an X, top right. */
export default function CloseButton({ onClick, label = 'Close', className, style, btnRef }: {
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  label?: string;
  className?: string;
  style?: CSSProperties;
  btnRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={btnRef} type="button" className={className ? `x-close ${className}` : 'x-close'} style={style}
      aria-label={label} title={label} onClick={onClick}
    >
      <X size={16} strokeWidth={2.2} aria-hidden />
    </button>
  );
}

/** Esc closes the pop-up while it is open. Keys a field already handled (stopPropagation) are left alone. */
export function useEscClose(open: boolean, onClose: () => void) {
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      cb.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
}
