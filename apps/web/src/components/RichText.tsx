import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

interface RichTextProps {
  content: string | null | undefined;
  allowDisplay?: boolean;
  className?: string;
}

/**
 * Protects Chinese leading/trailing punctuation and fill-in blanks outside LaTeX math spans
 * using zero-width word joiners so typography never orphans closing punctuation.
 */
function preprocessText(raw: string, allowDisplay: boolean): string {
  let text = raw.replace(/\r\n/g, '\n');

  if (!allowDisplay) {
    // Convert block math $$...$$ into inline $...$ so option buttons and previews never break height
    text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, inner: string) => {
      const compact = inner.replace(/\s*\n\s*/g, ' ').trim();
      return `$${compact}$`;
    });
  }

  // Protect Chinese blanks `（  ）` and numeric+short-unit pairs outside `$...$`
  // Also strip dangerous raw HTML blocks before CommonMark sees them as HTML blocks
  const parts = text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // inside LaTeX math, leave untouched
      return part
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
        .replace(/（\s+）/g, '（\u2060\u00A0\u00A0\u2060）')
        .replace(/(\d+)([年日号页题例次分秒℃%])/g, '$1\u2060$2');
    })
    .join('')
    .trim();
}

export function RichText({ content, allowDisplay = true, className = '' }: RichTextProps) {
  if (!content) return null;
  const processed = preprocessText(content, allowDisplay);

  return (
    <div className={`tiyan-prose ${allowDisplay ? '' : 'inline'} ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={
          allowDisplay
            ? undefined
            : {
                p: ({ children }) => <span className="inline">{children}</span>,
              }
        }
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
}
