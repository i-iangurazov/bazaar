"use client";
import { useState, useRef, useEffect } from "react";
export function spline(a: number[], x: number) {
  const f = Math.min(1, Math.max(0, x)) * (a.length - 1),
    i = Math.min(Math.floor(f), a.length - 2),
    u = f - i,
    y0 = a[i],
    y1 = a[i + 1];
  const slope = (k: number) => {
    if (k === 0) return a[1] - a[0];
    if (k === a.length - 1) return a[k] - a[k - 1];
    const b = a[k] - a[k - 1],
      c = a[k + 1] - a[k];
    return b * c <= 0 ? 0 : (2 * b * c) / (b + c);
  };
  return (
    y0 + (y1 - y0) * u * u * (3 - 2 * u) + u * (1 - u) * ((1 - u) * slope(i) - u * slope(i + 1))
  );
}
export function SalesWave({
  values,
  labels,
  amounts,
}: {
  values: number[];
  labels: string[];
  amounts: string[];
}) {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<number[]>([]);
  const [pin, select] = useState(-1);
  const selected = pin < 0 || pin >= values.length ? values.indexOf(Math.max(...values)) : pin;
  const highlight = useRef(selected);
  const paint = useRef<() => void>(() => {});
  useEffect(() => {
    highlight.current = selected;
    paint.current();
  }, [selected]);
  useEffect(() => {
    const el = root.current!;
    const canvas = el.querySelector("canvas")!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const points = el.querySelectorAll<HTMLButtonElement>(".point");
    const amount = el.querySelector<HTMLElement>("#amount")!;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    let source: number[] | null = last.current.length ? last.current : null;
    const morphAt = performance.now(),
      toY = values.map((n) => n / Math.max(...values));
    let clock = 0,
      lastTick = 0,
      frame = 0,
      visible = false;
    function curve(now: number) {
      const duration = 850,
        f = Math.min(1, Math.max(0, (now - morphAt) / duration)),
        ease = f * f * (3 - 2 * f);
      if (f >= 1 || reduce.matches) source = null;
      const y = [];
      for (let i = 0; i <= 120; i++) {
        const v = 1 - spline(toY, i / 120),
          target = 0.255 + v * 0.54;
        y.push(source ? source[i] * (1 - ease) + target * ease : target);
      }
      return y;
    }
    const draw = (now = performance.now()) => {
      const mobile = canvas.clientWidth < 800;
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      const px = Math.min(2, devicePixelRatio);
      if (canvas.width !== Math.round(w * px) || canvas.height !== Math.round(h * px)) {
        canvas.width = Math.round(w * px);
        canvas.height = Math.round(h * px);
      }
      ctx!.setTransform(px, 0, 0, px, 0, 0);
      ctx!.clearRect(0, 0, w, h);
      const y = curve(now),
        phase = clock * 0.0011,
        segments = mobile ? 90 : 180;
      last.current = y;
      const top = (x: number) => {
        const f = (x - 0.05) / 0.9;
        if (f < 0) return h * (y[0] + (y[2] - y[0]) * 60 * f);
        if (f > 1) return h * (y[120] + (y[120] - y[118]) * 60 * (f - 1));
        return h * spline(y, f);
      };
      const pts = Array.from({ length: segments + 1 }, (_, i) => top(i / segments));
      const glow = ctx!.createLinearGradient(0, 0, 0, h);
      glow.addColorStop(0, "#b9efff40");
      glow.addColorStop(1, "#64acff00");
      const layers = mobile ? 46 : 70;
      const edge = pts.slice();
      const swell = Array.from(pts, (_, i) => [
        (i / segments) * 9 - phase,
        (i / segments) * 5.1 + phase * 0.73,
      ]);
      for (let k = 0; k < layers; k++) {
        const n = k / (layers - 1);
        ctx!.beginPath();
        for (let i = 0; i <= segments; i++) {
          const u = i / segments,
            [a, b] = swell[i];
          if (k > 0)
            edge[i] +=
              (h / layers) * (1.13 + 0.48 * Math.sin(a + n * 3.7) + 0.25 * Math.sin(b + n * 5.1));
          const v = edge[i];
          ctx!.lineTo(u * w, v);
        }
        ctx!.lineWidth = k === 0 ? 2.15 : 0.86;
        ctx!.strokeStyle = "rgba(255,255,255," + (k === 0 ? 1 : 0.8 * Math.pow(1 - n, 1.64)) + ")";
        ctx!.stroke();
        if (k === 0) {
          ctx!.lineTo(w, h);
          ctx!.lineTo(0, h);
          ctx!.closePath();
          ctx!.fillStyle = glow;
          ctx!.fill();
        }
      }

      const index = highlight.current;
      points.forEach((pt, i) =>
        pt.style.setProperty("--point-y", top(0.05 + (0.9 * i) / (points.length - 1)) + "px"),
      );
      const anchor = 0.05 + (0.9 * index) / (points.length - 1);
      amount.style.left = Math.max(68, Math.min(w - 68, anchor * w)) + "px";
      amount.style.top = Math.max(32, top(anchor) - 18) + "px";
    };
    paint.current = draw;
    const step = (now: number) => {
      if (!visible || document.hidden || reduce.matches) return;
      if (now - lastTick >= 31) {
        clock += Math.min(65, now - lastTick);
        lastTick = now;
        draw(now);
      }
      frame = requestAnimationFrame(step);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      draw();
      if (visible && !document.hidden && !reduce.matches) frame = requestAnimationFrame(step);
    };
    const size = new ResizeObserver(() => draw());
    size.observe(canvas);
    const observer = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      sync();
    });
    observer.observe(canvas);
    reduce.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      paint.current = () => {};
      cancelAnimationFrame(frame);
      size.disconnect();
      observer.disconnect();
      reduce.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [values]);
  return (
    <div id="tide" ref={root}>
      <canvas aria-hidden />
      <div id="probes">
        {values.map((_, i) => (
          <button
            type="button"
            key={i}
            className="point"
            aria-pressed={i === selected}
            style={{ left: 5 + (90 * i) / (values.length - 1) + "%" }}
            aria-label={labels[i] + " · " + amounts[i]}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") select(i);
            }}
            onFocus={() => select(i)}
            onClick={() => select(i)}
          >
            <span>{labels[i]}</span>
          </button>
        ))}
        <div id="amount">{amounts[selected]}</div>
      </div>
    </div>
  );
}
