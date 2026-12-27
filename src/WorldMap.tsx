import { Application, Container, Graphics, Text } from 'pixi.js';
import { useEffect, useRef } from 'react';
import type { GameState } from './types';

type Props = {
  state: GameState;
  selectedId: string | null;
  onSelect: (id: string) => void;
};

const colors: Record<string, number> = {
  '#e6a84b': 0xe6a84b,
  '#55c6a2': 0x55c6a2,
  '#7c8ff7': 0x7c8ff7,
  '#f07878': 0xf07878,
};

export default function WorldMap({ state, selectedId, onSelect }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const appRef = useRef<Application | null>(null);
  const callbackRef = useRef(onSelect);
  const viewRef = useRef({ scale: 1, x: 0, y: 0 });
  const draggedRef = useRef(false);
  callbackRef.current = onSelect;

  useEffect(() => {
    let disposed = false;
    let initialized = false;
    let canvas: HTMLCanvasElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    const app = new Application();
    appRef.current = app;

    void app.init({
      backgroundAlpha: 0,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      resizeTo: host.current!,
    }).then(() => {
      if (disposed || !host.current) {
        app.destroy(true);
        return;
      }
      initialized = true;
      canvas = app.canvas;
      host.current.appendChild(canvas);
      resizeObserver = new ResizeObserver(() => draw());
      resizeObserver.observe(host.current);
      app.stage.eventMode = 'static';
      app.stage.hitArea = app.screen;
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);
      canvas.addEventListener('wheel', onWheel, { passive: false });
      draw();
    }).catch((error: unknown) => {
      if (!disposed) console.error('Unable to initialize the game map.', error);
    });

    function onWheel(event: WheelEvent) {
      event.preventDefault();
      viewRef.current.scale = Math.max(0.65, Math.min(1.8, viewRef.current.scale + (event.deltaY < 0 ? 0.08 : -0.08)));
      draw();
    }

    function onPointerDown(event: PointerEvent) {
      if (pointers.size === 0) draggedRef.current = false;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas?.setPointerCapture(event.pointerId);
    }

    function onPointerMove(event: PointerEvent) {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const before = [...pointers.values()];
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const after = [...pointers.values()];
      if (after.length > 1) {
        const previousCenter = center(before);
        const nextCenter = center(after);
        const previousDistance = distance(before[0], before[1]);
        const nextDistance = distance(after[0], after[1]);
        if (previousDistance > 0) {
          viewRef.current.scale = Math.max(0.65, Math.min(1.8, viewRef.current.scale * nextDistance / previousDistance));
        }
        viewRef.current.x += nextCenter.x - previousCenter.x;
        viewRef.current.y += nextCenter.y - previousCenter.y;
        draggedRef.current = true;
      } else {
        const deltaX = event.clientX - previous.x;
        const deltaY = event.clientY - previous.y;
        viewRef.current.x += deltaX;
        viewRef.current.y += deltaY;
        draggedRef.current ||= Math.abs(deltaX) + Math.abs(deltaY) > 3;
      }
      draw();
    }

    function onPointerUp(event: PointerEvent) {
      pointers.delete(event.pointerId);
      if (pointers.size === 0) window.setTimeout(() => { draggedRef.current = false; }, 100);
    }

    function center(points: { x: number; y: number }[]) {
      return {
        x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
        y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
      };
    }

    function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
      return Math.hypot(b.x - a.x, b.y - a.y);
    }

    return () => {
      disposed = true;
      canvas?.removeEventListener('pointerdown', onPointerDown);
      canvas?.removeEventListener('pointermove', onPointerMove);
      canvas?.removeEventListener('pointerup', onPointerUp);
      canvas?.removeEventListener('pointercancel', onPointerUp);
      canvas?.removeEventListener('wheel', onWheel);
      resizeObserver?.disconnect();
      if (initialized) app.destroy(true);
      appRef.current = null;
    };
    // The Pixi application is created once; map updates are redrawn by the second effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    draw();
  }, [state, selectedId]);

  function draw() {
    const app = appRef.current;
    if (!app || !app.renderer || !host.current) return;
    for (const child of app.stage.removeChildren()) child.destroy({ children: true });
    const map = new Container();
    app.stage.addChild(map);

    const { scale, x, y } = viewRef.current;
    map.scale.set(scale);
    map.position.set(app.screen.width / 2 + x, app.screen.height / 2 + y);

    const size = Math.min(39, host.current.clientWidth / 16.5);
    const hexW = Math.sqrt(3) * size;
    const hexH = 2 * size;
    const territories = state.territories;
    const centerQ = territories.reduce((sum, tile) => sum + tile.q, 0) / Math.max(1, territories.length);
    const centerR = territories.reduce((sum, tile) => sum + tile.r, 0) / Math.max(1, territories.length);

    for (const tile of territories) {
      const px = hexW * (tile.q - centerQ + (tile.r - centerR) / 2);
      const py = hexH * 0.75 * (tile.r - centerR);
      const owner = state.players.find((player) => player.id === tile.ownerId);
      const fill = owner ? colors[owner.color] ?? 0xe6a84b : tile.terrain === 'mountain' ? 0x303c48 : 0x1d2934;
      const isSelected = tile.id === selectedId;
      const cell = new Graphics();
      cell.position.set(px, py);
      const points: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const angle = (Math.PI / 3) * i - Math.PI / 6;
        points.push(Math.cos(angle) * (size - 2), Math.sin(angle) * (size - 2));
      }
      cell.poly(points).fill({ color: fill, alpha: owner ? 0.92 : 0.78 });
      cell.poly(points).stroke({ color: isSelected ? 0xffffff : owner ? fill + 0x151515 : 0x43505a, width: isSelected ? 3 : 1.25, alpha: 0.95 });
      cell.eventMode = 'static';
      cell.cursor = 'pointer';
      cell.on('pointertap', () => {
        if (!draggedRef.current) callbackRef.current(tile.id);
      });
      map.addChild(cell);

      if (tile.terrain === 'mountain') {
        const peak = new Graphics().poly([0, -12, 10, 7, -10, 7]).fill({ color: 0xaab5c0, alpha: 0.45 });
        peak.position.set(px, py - 4);
        map.addChild(peak);
      }

      if (tile.army > 0 || owner) {
        const badge = new Graphics().circle(0, 0, 11).fill({ color: 0x0b1018, alpha: 0.92 });
        badge.position.set(px, py + 9);
        map.addChild(badge);
        const count = new Text({ text: String(tile.army), style: { fontFamily: 'Vazirmatn, sans-serif', fontSize: 11, fontWeight: '700', fill: 0xf6f5f0 } });
        count.anchor.set(0.5);
        count.position.set(px, py + 9);
        map.addChild(count);
      }
    }
  }

  return <div className="map-host" ref={host} aria-label="نقشهٔ بازی؛ قلمروها را انتخاب کنید" />;
}
