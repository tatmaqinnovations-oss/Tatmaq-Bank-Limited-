import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { CameraOff } from 'lucide-react';

const WHY: Record<string, string> = {
  NotAllowedError: 'The camera was blocked. Allow camera access for this site in your browser, or type the card code instead.',
  NotFoundError: 'No camera was found. Type the card code instead.',
  NotReadableError: 'The camera is being used by another app. Close it, or type the card code instead.',
};

/**
 * Reads a QR code with the camera. Each frame is decoded here, in the browser, and thrown away: nothing is recorded or sent anywhere.
 * It stops by itself as soon as it has read a code.
 */
export function QrScanner({ onCode }: { onCode: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const found = useRef(onCode);
  found.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const stop = () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open the camera on this page. Type the card code instead.');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
        if (stopped) return stop();
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        setReady(true);
        const tick = () => {
          if (stopped) return;
          if (v.readyState >= 2 && v.videoWidth > 0) {
            const w = 640;
            const h = Math.round((w * v.videoHeight) / v.videoWidth);
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            const hit = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
            if (hit?.data) {
              stop();
              found.current(hit.data);
              return;
            }
          }
          timer = window.setTimeout(tick, 110);
        };
        tick();
      } catch (e: any) {
        setError(WHY[e?.name] ?? e?.message ?? 'The camera could not be started. Type the card code instead.');
      }
    })();
    return stop;
  }, []);

  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-ink-100 bg-ink-50 p-6 text-center text-sm text-ink-600">
        <CameraOff className="h-6 w-6 text-ink-400" />
        <p>{error}</p>
      </div>
    );
  }
  return (
    <div className="relative overflow-hidden rounded-xl bg-ink-900">
      <video ref={video} muted playsInline className="aspect-[4/3] w-full object-cover" />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="h-[58%] w-[58%] rounded-lg border-2 border-gold-300 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
      </div>
      {!ready && <p className="absolute inset-x-0 bottom-3 text-center text-xs text-white/80">Starting the camera…</p>}
    </div>
  );
}
