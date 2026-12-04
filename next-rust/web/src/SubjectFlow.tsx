import { useEffect, useRef, useState } from 'react';
import { subjectLabel, type Subject } from './api';

type Lane = {
  viewport: HTMLDivElement;
  track: HTMLElement;
  animation?: Animation;
  reverse: boolean;
  speed: number;
  initialized: boolean;
};
/** Compositor-driven transforms, no per-frame JS/layout/scroll writes and no cloned controls. */
export function SubjectFlow({
  subjects,
  filtered,
  onChoose,
}: {
  subjects: Subject[];
  filtered: boolean;
  onChoose: (code: string) => void;
}) {
  const viewports = useRef<(HTMLDivElement | null)[]>([]);
  const controls = useRef({ freeze: () => {}, resume: () => {} });
  const [paused, setPaused] = useState(false);
  const interaction = useRef({ pointer: false, focus: false, manual: false, paused: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  const rowCount = filtered ? 1 : Math.min(3, subjects.length);
  const rows = Array.from({ length: rowCount }, (_, i) =>
    subjects.slice(
      Math.floor((i * subjects.length) / rowCount),
      Math.floor(((i + 1) * subjects.length) / rowCount),
    ),
  );
  const codes = subjects.map((s) => s.code).join(',');
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    const lanes: Lane[] = viewports.current
      .slice(0, rowCount)
      .filter((v): v is HTMLDivElement => !!v)
      .map((viewport, i) => ({
        viewport,
        track: viewport.firstElementChild as HTMLElement,
        reverse: i % 2 === 1,
        speed: [20, 17, 19][i] ?? 20,
        initialized: false,
      }));
    let disposed = false;
    const held = () =>
      reduced || filtered || document.hidden || Object.values(interaction.current).some(Boolean);
    function freeze() {
      for (const lane of lanes) {
        if (!lane.animation) continue;
        // Read once on interaction/resize, not on every frame. Convert the visible
        // transform to native scroll so keyboard focus, touch and wheel stay native.
        const transform = getComputedStyle(lane.track).transform;
        const x = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
        const timing = lane.animation.effect?.getComputedTiming();
        const iteration = Number(timing?.currentIteration ?? 0);
        lane.reverse = iteration % 2 === 1;
        const position = lane.viewport.scrollLeft - x;
        lane.animation.cancel();
        lane.animation = undefined;
        lane.track.style.willChange = '';
        lane.viewport.scrollLeft = position;
      }
    }
    function resume() {
      if (disposed || held()) return;
      for (const lane of lanes) {
        if (lane.animation || !lane.track.animate) continue;
        const distance = Math.max(0, lane.track.scrollWidth - lane.viewport.clientWidth);
        if (distance < 1) continue;
        const offset =
          !lane.initialized && lane.reverse
            ? distance
            : Math.max(0, Math.min(distance, lane.viewport.scrollLeft));
        lane.initialized = true;
        const duration = (distance / lane.speed) * 1000;
        lane.track.style.willChange = 'transform';
        const animation = lane.track.animate(
          [{ transform: 'translate3d(0,0,0)' }, { transform: `translate3d(${-distance}px,0,0)` }],
          {
            duration,
            iterations: Infinity,
            direction: 'alternate',
            easing: 'linear',
            fill: 'both',
          },
        );
        animation.currentTime = lane.reverse
          ? duration + (1 - offset / distance) * duration
          : (offset / distance) * duration;
        lane.viewport.scrollLeft = 0;
        lane.animation = animation;
      }
    }
    controls.current = { freeze, resume };
    const resized = () => {
      freeze();
      resume();
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resized) : null;
    for (const lane of lanes) {
      observer?.observe(lane.viewport);
      observer?.observe(lane.track);
    }
    const visibility = () => {
      freeze();
      resume();
    };
    document.addEventListener('visibilitychange', visibility);
    resume();
    return () => {
      disposed = true;
      freeze();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      controls.current = { freeze: () => {}, resume: () => {} };
    };
  }, [codes, rowCount, filtered, reduced]);
  function manual() {
    interaction.current.manual = true;
    controls.current.freeze();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      interaction.current.manual = false;
      controls.current.resume();
    }, 4000);
  }
  if (!subjects.length) return null;
  return (
    <div
      className={'subject-flow ' + (filtered ? 'filtered' : '')}
      data-motion={reduced ? 'reduced' : 'auto'}
    >
      <div className="paper-catalogue-head sr-only">
        <span>科目目录</span>
        {!reduced && !filtered && subjects.length > 3 && (
          <button
            className="subject-flow-control"
            type="button"
            aria-label="暂停科目滚动"
            aria-pressed={paused}
            onClick={() => {
              const next = !paused;
              interaction.current.paused = next;
              setPaused(next);
              if (next) controls.current.freeze();
              else controls.current.resume();
            }}
          >
            {paused ? '继续滚动' : '暂停滚动'}
          </button>
        )}
      </div>
      <div
        className="subject-flow-lanes"
        role="group"
        aria-label="科目快捷选择"
        data-rows={rowCount}
        onPointerEnter={() => {
          interaction.current.pointer = true;
          controls.current.freeze();
        }}
        onPointerLeave={() => {
          interaction.current.pointer = false;
          controls.current.resume();
        }}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse') manual();
        }}
        onWheel={manual}
        onFocusCapture={(e) => {
          interaction.current.focus = true;
          controls.current.freeze();
          (e.target as HTMLElement).scrollIntoView?.({
            block: 'nearest',
            inline: 'center',
            behavior: 'instant',
          });
        }}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            interaction.current.focus = false;
            controls.current.resume();
          }
        }}
      >
        {rows.map((row, i) => (
          <div
            className="subject-flow-viewport"
            key={i}
            ref={(v) => {
              viewports.current[i] = v;
            }}
          >
            <div className="subject-suggestions">
              {row.map((s) => (
                <button
                  type="button"
                  key={s.code}
                  data-subject-code={s.code}
                  aria-label={subjectLabel(s) + ' ' + s.code}
                  onClick={() => onChoose(s.code)}
                >
                  <span className="subject-name">{subjectLabel(s)}</span>
                  <span className="subject-code">{s.code}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
