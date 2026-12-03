// @vitest-environment jsdom
import { afterEach, it, expect } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { InfoTip } from './InfoTip';
afterEach(cleanup);
it('keeps optional guidance out of view until hover, focus or touch, and supports Escape', () => {
  render(<InfoTip label="文件整理说明">按年份分类保存</InfoTip>);
  expect(screen.queryByRole('tooltip')).toBeNull();
  const button = screen.getByRole('button', { name: '文件整理说明' });
  fireEvent.focus(button);
  expect(screen.getByRole('tooltip').textContent).toBe('按年份分类保存');
  expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
  fireEvent.keyDown(button, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(button);
  expect(screen.getByRole('tooltip')).toBeTruthy();
  fireEvent.blur(button, { relatedTarget: null });
  expect(screen.queryByRole('tooltip')).toBeNull();
});
