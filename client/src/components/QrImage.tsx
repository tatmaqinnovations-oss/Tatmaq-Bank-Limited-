import { useMemo } from 'react';
import QRCode from 'qrcode';

/** A QR code drawn as vector squares: sharp at any size, with the white margin scanners need built in. */
export function QrImage({ text, size = 160, className }: { text: string; size?: number; className?: string }) {
  const { n, path } = useMemo(() => {
    const m = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
    const quiet = 4; // the margin the QR standard asks for, so a scanner finds the corners even on a dark card face
    let d = '';
    for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (m.get(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    return { n: m.size + quiet * 2, path: d };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${n} ${n}`} width={size} height={size} role="img" aria-label="QR code" shapeRendering="crispEdges" className={className}>
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
