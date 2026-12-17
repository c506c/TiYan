import { useState } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';

interface ImageLightboxProps {
  images: string[];
  className?: string;
}

export function ImageLightbox({ images, className = '' }: ImageLightboxProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const [scale, setScale] = useState(1);

  if (!images || images.length === 0) return null;

  return (
    <>
      <div className={`flex flex-wrap gap-2.5 ${className}`}>
        {images.map((img, idx) => (
          <button
            key={`${img}-${idx}`}
            type="button"
            onClick={() => {
              setActiveIdx(idx);
              setScale(1);
            }}
            className="group relative overflow-hidden rounded-lg border border-[var(--line-strong)] bg-[var(--bg-sunken)] hover:border-[var(--accent)] transition"
          >
            <img
              src={`/api/images/${encodeURIComponent(img)}`}
              alt={`配图 ${idx + 1}`}
              className="h-28 max-w-[200px] object-contain p-1 group-hover:scale-[1.03] transition"
              loading="lazy"
            />
          </button>
        ))}
      </div>

      {activeIdx !== null && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setActiveIdx(null)}
        >
          <div
            className="mb-3 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-white text-sm"
            onClick={(e) => e.stopPropagation()}
          >
            <span>
              {activeIdx + 1} / {images.length}
            </span>
            <button
              type="button"
              className="p-1 hover:text-[var(--accent)]"
              onClick={() => setScale((s) => Math.max(0.5, s - 0.25))}
              aria-label="缩小"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="p-1 hover:text-[var(--accent)]"
              onClick={() => setScale((s) => Math.min(3, s + 0.25))}
              aria-label="放大"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="p-1 hover:text-red-400"
              onClick={() => setActiveIdx(null)}
              aria-label="关闭预览"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <img
            src={`/api/images/${encodeURIComponent(images[activeIdx])}`}
            alt="放大配图"
            onClick={(e) => e.stopPropagation()}
            style={{ transform: `scale(${scale})` }}
            className="max-h-[82vh] max-w-[92vw] object-contain rounded-lg transition-transform duration-150"
          />
        </div>
      )}
    </>
  );
}
