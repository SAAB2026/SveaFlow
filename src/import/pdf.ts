import { detectPage, type Detection } from './detect';

/** pdf.js is loaded only when a PDF is actually opened. */
let pdfjsReady: Promise<typeof import('pdfjs-dist')> | null = null;
function pdfjs() {
  return (pdfjsReady ??= (async () => {
    const [lib, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  })());
}

/** A drawing rendered to an image. Geometry is in drawing units: PDF points or image pixels. */
export interface Drawing {
  name: string;
  kind: 'pdf' | 'image';
  url: string;          // JPEG data URL used both for the preview and the 3D underlay
  width: number;        // drawing units
  height: number;
  detection: Detection | null;
}

const MAX_PX = 4096;

function toJpeg(canvas: HTMLCanvasElement) {
  return canvas.toDataURL('image/jpeg', 0.85);
}

function blankCanvas(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

export async function loadPdf(data: ArrayBuffer, name: string): Promise<Drawing> {
  const { getDocument, OPS } = await pdfjs();
  const task = getDocument({ data: new Uint8Array(data) });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2, MAX_PX / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const { canvas } = blankCanvas(viewport.width, viewport.height);
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    let detection: Detection | null = null;
    try {
      detection = await detectPage(page, base, OPS);
    } catch {
      detection = null;
    }
    return { name, kind: 'pdf', url: toJpeg(canvas), width: base.width, height: base.height, detection };
  } finally {
    void task.destroy();
  }
}

export async function loadImage(blob: Blob, name: string): Promise<Drawing> {
  const bitmap = await createImageBitmap(blob);
  const k = Math.min(1, MAX_PX / Math.max(bitmap.width, bitmap.height));
  const { canvas, ctx } = blankCanvas(bitmap.width * k, bitmap.height * k);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const out: Drawing = { name, kind: 'image', url: toJpeg(canvas), width: bitmap.width, height: bitmap.height, detection: null };
  bitmap.close();
  return out;
}

export function loadDrawing(file: File): Promise<Drawing> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) return file.arrayBuffer().then(buf => loadPdf(buf, file.name));
  if (/^image\/(png|jpe?g)$/.test(file.type) || /\.(png|jpe?g)$/i.test(file.name)) return loadImage(file, file.name);
  return Promise.reject(new Error('Use a PDF, PNG or JPG file.'));
}

export async function loadSample(): Promise<Drawing> {
  const res = await fetch('/samples/workshop-layout.pdf');
  if (!res.ok) throw new Error('Sample drawing not found.');
  return loadPdf(await res.arrayBuffer(), 'workshop-layout.pdf');
}
