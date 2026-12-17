import { render, screen, act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichText } from '../components/RichText';
import { UI_THEMES, applyThemeToDom } from '../theme/themes';

describe('RichText XSS safety, KaTeX rendering, and 6-theme engine', () => {
  it('strips raw <script> tags while rendering Markdown bold and inline KaTeX math', () => {
    const { container } = render(
      <RichText content={'<script>alert(1)</script> **核心重点** $x^2 + y^2 = 1$'} />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('核心重点').tagName.toLowerCase()).toBe('strong');
    expect(container.querySelector('.katex')).not.toBeNull();
  });

  it('forces inline rendering inside option rows when allowDisplay=false so $$ does not create block overflow', () => {
    const { container } = render(
      <RichText content={'$$\\frac{1}{2}$$'} allowDisplay={false} />,
    );
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(container.querySelector('.katex-display')).toBeNull();
  });

  it('handles broken LaTeX gracefully without crashing (throwOnError=false)', () => {
    const { container } = render(<RichText content={'损坏公式 $\\frac{1$ 继续正文'} />);
    expect(container.textContent).toContain('损坏公式');
    expect(container.textContent).toContain('继续正文');
  });

  it('applies all 6 editorial themes in both light and dark modes onto documentElement', () => {
    expect(UI_THEMES).toHaveLength(6);
    for (const t of UI_THEMES) {
      act(() => {
        applyThemeToDom(t.id, 'light');
      });
      expect(document.documentElement.dataset.theme).toBe(t.id);
      expect(document.documentElement.dataset.mode).toBe('light');

      act(() => {
        applyThemeToDom(t.id, 'dark');
      });
      expect(document.documentElement.dataset.theme).toBe(t.id);
      expect(document.documentElement.dataset.mode).toBe('dark');
    }
  });
});
