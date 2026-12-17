/**
 * Browser-side scanned-PDF page rasterizer using pdfjs-dist Canvas.
 * Renders only pages whose server text extraction returned near-zero text,
 * avoiding heavy native Windows PDF/OCR binaries while feeding resumable Stage-0 Vision OCR.
 */
export async function* rasterizePdfPages(
  file: File,
  pages: number[],
  scale = 1.6,
): AsyncGenerator<{ page: number; blob: Blob }> {
  const pdfjs = await import('pdfjs-dist');
  // Point worker to bundled module worker URL resolved by Vite
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString();

  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D 渲染');

  try {
    for (const p of pages) {
      if (p < 1 || p > doc.numPages) continue;
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error(`第 ${p} 页渲染失败`))),
          'image/jpeg',
          0.86,
        );
      });
      yield { page: p, blob };
    }
  } finally {
    await doc.destroy();
  }
}
