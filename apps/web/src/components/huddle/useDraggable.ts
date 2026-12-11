'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

type Offset = { x: number; y: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * Lets a fixed-position element be moved by dragging a handle. The element keeps its CSS position and
 * is shifted with a transform, kept inside the viewport. Buttons and inputs inside the handle still work,
 * and a click that ends a drag is swallowed (pass `onClickCapture` to the element) so it does not fire.
 */
export function useDraggable<T extends HTMLElement>(enabled = true, memory?: { current: Offset }) {
  const ref = useRef<T>(null);
  // `memory` (an object outliving the component) keeps the position across unmounts.
  const [offset, setOffsetState] = useState<Offset>(() => memory?.current ?? { x: 0, y: 0 });
  const setOffset = useCallback(
    (next: Offset | ((prev: Offset) => Offset)) =>
      setOffsetState((prev) => {
        const value = typeof next === 'function' ? next(prev) : next;
        if (memory) memory.current = value;
        return value;
      }),
    [memory],
  );
  const [isDragging, setIsDragging] = useState(false);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const movedRef = useRef(false);

  // Shift the element back by however far it sticks out of the viewport.
  const fitInViewport = useCallback((next: Offset): Offset => {
    const el = ref.current;
    if (!el) return next;
    const rect = el.getBoundingClientRect();
    const baseLeft = rect.left - offsetRef.current.x;
    const baseTop = rect.top - offsetRef.current.y;
    return {
      x: clamp(next.x, -baseLeft, window.innerWidth - rect.width - baseLeft),
      y: clamp(next.y, -baseTop, window.innerHeight - rect.height - baseTop),
    };
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!enabled || e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button, a, input, textarea, select, [data-no-drag]')) return;
      const start = { px: e.clientX, py: e.clientY, ...offsetRef.current };
      movedRef.current = false;

      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - start.px;
        const dy = ev.clientY - start.py;
        if (!movedRef.current) {
          if (Math.hypot(dx, dy) < 4) return; // a click, not a drag yet
          movedRef.current = true;
          setIsDragging(true);
        }
        ev.preventDefault();
        setOffset(fitInViewport({ x: start.x + dx, y: start.y + dy }));
      };
      const end = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        setIsDragging(false);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    },
    [enabled, fitInViewport, setOffset],
  );

  const onClickCapture = useCallback((e: React.MouseEvent) => {
    if (movedRef.current) {
      e.stopPropagation();
      e.preventDefault();
      movedRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (enabled && memory) setOffset((prev) => fitInViewport(prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep it on screen when the window shrinks.
  useEffect(() => {
    if (!enabled) return;
    const onResize = () => setOffset((prev) => fitInViewport(prev));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled, fitInViewport, setOffset]);

  const reset = useCallback(() => setOffset({ x: 0, y: 0 }), [setOffset]);

  const style: React.CSSProperties = enabled
    ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`, ...(isDragging ? { transition: 'none' } : {}) }
    : {};

  return { ref, style, isDragging, onPointerDown, onClickCapture, reset };
}
