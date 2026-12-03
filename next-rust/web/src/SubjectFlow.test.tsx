// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SubjectFlow } from './SubjectFlow';
const catalogue = Array.from({ length: 43 }, (_, i) => ({
  code: String(9700 + i),
  name: 'Subject ' + i,
}));
let animations: {
  cancel: ReturnType<typeof vi.fn>;
  currentTime: number;
  effect: { getComputedTiming: () => { currentIteration: number } };
}[];
let resize: () => void;
beforeEach(() => {
  animations = [];
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(2400);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(fn: () => void) {
        resize = fn;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'DOMMatrixReadOnly',
    class {
      m41 = -100;
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value: vi.fn(() => {
      const a = {
        cancel: vi.fn(),
        currentTime: 0,
        effect: { getComputedTiming: () => ({ currentIteration: 0 }) },
      };
      animations.push(a);
      return a;
    }),
  });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
});
const setup = () =>
  render(<SubjectFlow subjects={catalogue} filtered={false} onChoose={vi.fn()} />);
describe('compositor subject lanes', () => {
  it('renders all 43 subjects exactly once in three balanced lanes', () => {
    const { container } = setup();
    expect(container.querySelectorAll('.subject-flow-viewport')).toHaveLength(3);
    expect(container.querySelectorAll('[data-subject-code]')).toHaveLength(43);
    expect(container.querySelectorAll('[data-subject-code="9742"]')).toHaveLength(1);
    expect(
      Array.from(container.querySelectorAll('.subject-suggestions'), (r) => r.children.length),
    ).toEqual([14, 14, 15]);
  });
  it('holds the catalogue when explicitly paused until the user resumes', () => {
    const { container } = setup();
    const group = container.querySelector('.subject-flow-lanes')!;
    const toggle = screen.getByRole('button', { name: '暂停科目滚动' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.pointerEnter(group);
    fireEvent.pointerLeave(group);
    expect(animations).toHaveLength(3);
    expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(animations).toHaveLength(6);
  });
  it('uses compositor transforms, not a JS frame/scroll loop', () => {
    setup();
    expect(HTMLElement.prototype.animate).toHaveBeenCalledTimes(3);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(vi.mocked(HTMLElement.prototype.animate).mock.calls[0][1]).toMatchObject({
      direction: 'alternate',
      iterations: Infinity,
      easing: 'linear',
    });
  });
  it('stops all lanes on hover and resumes on leave', () => {
    const { container } = setup();
    const group = container.querySelector('.subject-flow-lanes')!;
    fireEvent.pointerEnter(group);
    expect(animations.slice(0, 3).every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
    fireEvent.pointerLeave(group);
    expect(animations).toHaveLength(6);
  });
  it('stops on focus and keeps each button keyboard reachable and clickable', () => {
    const chosen = vi.fn();
    render(<SubjectFlow subjects={catalogue} filtered={false} onChoose={chosen} />);
    const button = screen.getByRole('button', { name: 'Subject 42 9742' });
    fireEvent.focus(button);
    expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
    fireEvent.click(button);
    expect(chosen).toHaveBeenCalledWith('9742');
    fireEvent.blur(button, { relatedTarget: null });
    expect(animations).toHaveLength(6);
  });
  it('keeps three stationary rows and stable focus when reduce motion changes', () => {
    let change = () => {};
    const media = {
      matches: false,
      addEventListener: vi.fn((_e: string, fn: () => void) => {
        change = fn;
      }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('matchMedia', () => media);
    const { container } = setup();
    const button = screen.getByRole('button', { name: 'Subject 42 9742' });
    act(() => button.focus());
    act(() => {
      media.matches = true;
      change();
    });
    expect(container.querySelectorAll('.subject-flow-viewport')).toHaveLength(3);
    expect(document.activeElement).toBe(button);
    expect(container.querySelector('[data-motion="reduced"]')).toBeTruthy();
    expect(animations).toHaveLength(3);
  });
  it('never animates when the OS initially requests reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    setup();
    expect(animations).toHaveLength(0);
    expect(screen.getAllByRole('button')).toHaveLength(43);
  });
  it('keeps filtered results static without hiding matches', () => {
    render(<SubjectFlow subjects={catalogue} filtered onChoose={vi.fn()} />);
    expect(animations).toHaveLength(0);
    expect(screen.getAllByRole('button')).toHaveLength(43);
  });
  it.each(['touch', 'pen'])(
    'pauses native %s scrolling and resumes after a grace period',
    (pointerType) => {
      vi.useFakeTimers();
      const { container } = setup();
      const event = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      fireEvent(container.querySelector('.subject-flow-lanes')!, event);
      expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
      act(() => vi.advanceTimersByTime(4000));
      expect(animations).toHaveLength(6);
    },
  );
  it('allows wheel scrolling without fighting the user', () => {
    vi.useFakeTimers();
    const { container } = setup();
    fireEvent.wheel(container.querySelector('.subject-flow-viewport')!);
    expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
    act(() => vi.advanceTimersByTime(4000));
    expect(animations).toHaveLength(6);
  });
  it('recalculates distance only on resize and cancels animations on unmount', () => {
    const v = setup();
    act(() => resize());
    expect(animations).toHaveLength(6);
    v.unmount();
    expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
  });
  it('suspends a hidden window and resumes when visible', () => {
    setup();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(animations.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    expect(animations).toHaveLength(6);
  });
  it('keeps all three lanes populated even for four subjects', () => {
    const { container } = render(
      <SubjectFlow subjects={catalogue.slice(0, 4)} filtered={false} onChoose={vi.fn()} />,
    );
    expect(
      Array.from(container.querySelectorAll('.subject-suggestions'), (r) => r.children.length),
    ).toEqual([1, 1, 2]);
  });
});
