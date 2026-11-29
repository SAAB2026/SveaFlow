import { useEffect, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab and Shift+Tab inside a modal while it is open; focus that slipped out comes back in. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current;
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || !root) return;
      const list = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => !el.hidden && el.getClientRects().length > 0);
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1], at = document.activeElement;
      const inside = !!at && root.contains(at);
      if (e.shiftKey ? !inside || at === first || at === root : !inside || at === last) {
        e.preventDefault();
        e.stopPropagation();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [ref, open]);
}
