import type { ReactNode } from 'react';

const shapes: Record<string, ReactNode> = {
  'cnc-mill': <><rect x="4" y="8" width="28" height="22" rx="2" /><rect x="9" y="13" width="12" height="12" /><path d="M26 13v12M26 19h2" /></>,
  lathe: <><rect x="3" y="16" width="30" height="10" rx="1.5" /><path d="M7 16v-6h6v6M27 16v-4M13 21h10" /></>,
  drill: <><circle cx="18" cy="26" r="6" /><path d="M18 20V6M12 6h12M18 6v4" /></>,
  bandsaw: <><circle cx="12" cy="18" r="6" /><circle cx="26" cy="18" r="4" /><path d="M12 12l14 2M12 24l14-2" /></>,
  'press-brake': <path d="M8 6h20v8H8zM14 14v8h8v-8M6 26h24" />,
  press: <path d="M10 5h16M18 5v14M12 19h12v4H12M8 28h20" />,
  washer: <><rect x="5" y="10" width="26" height="18" rx="2" /><path d="M9 15h18M12 21q3-3 6 0t6 0" /></>,
  bench: <><rect x="4" y="12" width="28" height="6" rx="1" /><path d="M7 18v10M29 18v10" /></>,
  'welding-table': <><rect x="5" y="12" width="26" height="5" /><path d="M9 17v11M27 17v11M9 22h18M18 8l3-4" /></>,
  'assembly-table': <><rect x="4" y="12" width="28" height="6" rx="1" /><path d="M7 18v10M29 18v10M12 12V8h6v4" /></>,
  cabinet: <><rect x="9" y="5" width="18" height="26" rx="1.5" /><path d="M18 5v26M15 18v2M21 18v2" /></>,
  trolley: <><rect x="7" y="9" width="22" height="14" rx="1.5" /><path d="M7 16h22" /><circle cx="11" cy="27" r="2" /><circle cx="25" cy="27" r="2" /></>,
  bin: <path d="M6 10h24l-3 18H9zM6 10l2-3h20l2 3" />,
  rack: <><path d="M6 5v26M30 5v26M6 12h24M6 20h24M6 28h24" /><rect x="10" y="7" width="6" height="5" /><rect x="19" y="15" width="7" height="5" /></>,
  pallet: <><rect x="4" y="12" width="28" height="4" /><rect x="4" y="22" width="28" height="4" /><path d="M6 16v6M18 16v6M30 16v6" /></>,
  forklift: <><rect x="12" y="12" width="14" height="10" rx="1.5" /><path d="M12 6v18M6 24h6M8 6h4" /><circle cx="16" cy="27" r="2" /><circle cx="25" cy="27" r="2" /></>,
  agv: <><rect x="5" y="14" width="26" height="10" rx="3" /><circle cx="11" cy="27" r="1.5" /><circle cx="25" cy="27" r="1.5" /><path d="M12 14l3-4h6l3 4" /></>,
  welder: <><rect x="8" y="8" width="16" height="20" rx="1.5" /><circle cx="16" cy="16" r="3" /><path d="M24 14q8 0 8 8" /></>,
  compressor: <><rect x="5" y="14" width="26" height="12" rx="2" /><circle cx="12" cy="20" r="3" /><path d="M20 20h8M18 14v-5h8v5" /></>,
  tank: <path d="M10 6h16a2 2 0 0 1 2 2v18a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM13 28v3M23 28v3M18 6V3" />,
  jig: <path d="M4 28h28M7 28V8h22v20M7 16h22M7 8l7 8M29 8l-7 8" />,
  platform: <path d="M4 14h28v4H4zM8 18v10M28 18v10M12 14V9h12v5" />,
  robot: <><circle cx="18" cy="28" r="4" /><path d="M18 24l-6-9 8-5" /><circle cx="12" cy="15" r="2" /><path d="M20 10l5 1" /></>,
  person: <><circle cx="18" cy="9" r="4" /><path d="M10 30c0-8 3-13 8-13s8 5 8 13" /></>,
  box: <path d="M18 5l12 6v14l-12 6-12-6V11zM6 11l12 6 12-6M18 17v14" />,
  zone: <><rect x="5" y="8" width="26" height="20" rx="2" strokeDasharray="3 3" /><path d="M13 18h10M18 13v10" /></>,
  vise: <><path d="M6 24h24v4H6zM9 24v-8h7v8M20 24v-8h7v8M16 18h4M12.5 12v4M23.5 12v4M8 12h20" /></>,
  cad: <><path d="M18 5l12 6v14l-12 6-12-6V11z" /><path d="M6 11l12 6 12-6M18 17v14" strokeDasharray="2 2" /></>,
};

export function CatalogIcon({ shape, size = 36, stroke = 1.5 }: { shape: string; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shapes[shape] ?? shapes.cad}
    </svg>
  );
}

/** SveaFlow mark: two stations joined by a flow line. */
export function LogoGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="14" width="5" height="5" rx="1.5" />
      <rect x="16" y="5" width="5" height="5" rx="1.5" />
      <path d="M8 16.5h2.5c2.5 0 3-9 5.5-9" />
    </svg>
  );
}
