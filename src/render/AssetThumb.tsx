import { useEffect, useMemo, useRef, useState } from 'react';
import type { AssetDef } from '../core/types';
import { peekThumb, renderThumb, thumbKey } from './thumbs';

const reducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Data URL of the asset's rendered 3D thumbnail, or null while it is being made.
 * Pass `enabled = false` to defer rendering (e.g. until the thumbnail scrolls into view).
 */
export function useAssetThumb(asset: AssetDef, enabled = true): string | null {
  const key = thumbKey(asset);
  // The key captures everything that changes the image.
  const cached = useMemo(() => peekThumb(asset), [key]);
  const [done, setDone] = useState<{ key: string; url: string } | null>(null);
  const url = cached ?? (done?.key === key ? done.url : null);

  useEffect(() => {
    if (!enabled || url) return;
    let alive = true;
    renderThumb(asset).then(u => { if (alive) setDone({ key, url: u }); }, () => {});
    return () => { alive = false; };
  }, [key, enabled, url]);

  return url;
}

/** A real 3D render of the asset's model, rendered only once the thumbnail is on screen. */
export default function AssetThumb({ asset, size }: { asset: AssetDef; size: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver(
      entries => { if (entries.some(e => e.isIntersecting)) { setVisible(true); io.disconnect(); } },
      { rootMargin: '160px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const url = useAssetThumb(asset, visible);
  const [instant] = useState(() => !!url || reducedMotion());
  const [loaded, setLoaded] = useState(false);
  const radius = Math.min(12, Math.round(size * 0.28));

  return (
    <span
      ref={ref}
      aria-hidden="true"
      style={{
        display: 'inline-block', position: 'relative', flex: 'none', width: size, height: size,
        borderRadius: radius, overflow: 'hidden',
        background: url && (loaded || instant) ? 'transparent' : 'var(--hover, rgba(127, 127, 127, .12))',
        transition: instant ? undefined : 'background-color 150ms ease-out',
      }}
    >
      {url && (
        <img
          src={url}
          alt=""
          width={size}
          height={size}
          draggable={false}
          decoding="async"
          ref={img => { if (img?.complete && img.naturalWidth) setLoaded(true); }}
          onLoad={() => setLoaded(true)}
          style={{
            display: 'block', width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none',
            opacity: instant || loaded ? 1 : 0,
            transition: instant ? undefined : 'opacity 150ms ease-out',
          }}
        />
      )}
    </span>
  );
}
