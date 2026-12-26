import crypto from 'node:crypto';
import path from 'node:path';
import {
  loadZipChecked,
  MAX_DOC_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  readZipEntryBuffer,
  readZipEntryString,
} from '../utils/validation.js';

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Extracts ordered text (paragraphs, tables, literal `$...$` math) and embedded images
 * from a `.docx` OOXML archive without external native dependencies.
 */
export async function extractDocx(
  bytes: Buffer,
  extractImages = true,
): Promise<{ text: string; images: Map<string, Buffer> }> {
  const limits = {
    maxEntries: MAX_ZIP_ENTRIES,
    maxEntryBytes: MAX_ZIP_ENTRY_BYTES,
    maxTotalBytes: MAX_DOC_UNCOMPRESSED_BYTES,
  };
  const state = { totalBytes: 0 };
  const zip = await loadZipChecked(bytes, limits);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('无效的 .docx 文件：缺少 word/document.xml');
  const docXml = await readZipEntryString(docFile, state, limits);

  // Parse relationship map (rId -> media target)
  const relMap = new Map<string, string>();
  const relsFile = zip.file('word/_rels/document.xml.rels');
  if (relsFile) {
    const relsXml = await readZipEntryString(relsFile, state, limits);
    for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = m[0];
      const id = tag.match(/Id="([^"]+)"/)?.[1];
      const target = tag.match(/Target="([^"]+)"/)?.[1];
      if (id && target) {
        relMap.set(id, target.replace(/^\//, ''));
      }
    }
  }

  const images = new Map<string, Buffer>();
  const rIdToImgToken = new Map<string, string>();

  if (extractImages) {
    for (const [rId, target] of relMap.entries()) {
      const fullEntryPath = target.startsWith('word/') ? target : `word/${target}`;
      const mediaFile = zip.file(fullEntryPath);
      if (!mediaFile) continue;
      const ext = path.extname(fullEntryPath).toLowerCase() || '.png';
      if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) continue;
      const buf = await readZipEntryBuffer(mediaFile, state, limits);
      const fname = `docx_${crypto.createHash('md5').update(buf).digest('hex').slice(0, 12)}${ext}`;
      images.set(fname, buf);
      rIdToImgToken.set(rId, fname);
    }
  }

  // Split by paragraphs <w:p ...>...</w:p>
  const paragraphs = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [docXml];
  const outLines: string[] = [];

  for (const para of paragraphs) {
    let line = '';
    const tokens = para.matchAll(
      /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|r:embed="([^"]+)"/g,
    );
    for (const tok of tokens) {
      if (tok[1] !== undefined) {
        line += decodeXmlEntities(tok[1]);
      } else if (tok[2] !== undefined) {
        const fname = rIdToImgToken.get(tok[2]);
        if (fname) {
          line += ` [[IMG:${fname}]] `;
        }
      } else if (tok[0].startsWith('<w:tab')) {
        line += '\t';
      } else if (tok[0].startsWith('<w:br')) {
        line += '\n';
      }
    }
    const trimmed = line.trim();
    if (trimmed) outLines.push(trimmed);
  }

  return {
    text: outLines.join('\n'),
    images,
  };
}

/**
 * Extracts text page-by-page from a PDF buffer using pdfjs-dist, injecting `[[PG:n]]` markers,
 * and reports pages with near-zero text (likely scanned image pages).
 */
export async function extractTextPdf(bytes: Buffer): Promise<{
  text: string;
  pageCount: number;
  scannedPages: number[];
}> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    isEvalSupported: false,
  });
  const doc = await loadingTask.promise;
  try {
    const pageCount = doc.numPages;
    const pageTexts: string[] = [];
    const scannedPages: number[] = [];

    for (let p = 1; p <= pageCount; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let currentY: number | null = null;
      let buf = '';

      for (const item of content.items) {
        if (!('str' in item)) continue;
        const str = item.str;
        const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;
        if (currentY !== null && y !== null && Math.abs(y - currentY) > 4) {
          if (buf.trim()) lines.push(buf.trim());
          buf = str;
        } else {
          buf += str;
        }
        currentY = y;
      }
      if (buf.trim()) lines.push(buf.trim());

      const joined = lines.join('\n').trim();
      if (joined.replace(/\s+/g, '').length < 15) {
        scannedPages.push(p);
      }
      pageTexts.push(`[[PG:${p}]]\n${joined}`);
    }

    return {
      text: pageTexts.join('\n\n'),
      pageCount,
      scannedPages,
    };
  } finally {
    await doc.destroy();
  }
}
