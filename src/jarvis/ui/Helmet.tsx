/** Pilot helmet glyph, drawn on the same 24px grid and stroke as the app's other icons. */
export default function Helmet({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      <path d="M4 15.5a8 8 0 0 1 16 0V18a2 2 0 0 1-2 2h-3.5l-1-2.5h-3l-1 2.5H6a2 2 0 0 1-2-2z" />
      <path d="M6.5 12.5c1.6-1 3.4-1.5 5.5-1.5s3.9.5 5.5 1.5" />
      <path d="M12 3.5v3" />
    </svg>
  );
}
