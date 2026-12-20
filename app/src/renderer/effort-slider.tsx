import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

export const effortLabels: Record<string, { full: string; short: string }> = {
  "": { full: "Авто", short: "Авто" },
  minimal: { full: "Минимум", short: "Мин" },
  low: { full: "Низкий", short: "Низк" },
  medium: { full: "Средний", short: "Сред" },
  high: { full: "Высокий", short: "Высок" },
  xhigh: { full: "Очень высокий", short: "Очень выс" },
  max: { full: "Максимум", short: "Макс" }
};

export function effortLabel(id: string, kind: "full" | "short" = "short"): string {
  return effortLabels[id]?.[kind] ?? (id || "Авто");
}

type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
  maxLife: number;
};

/**
 * Transient 460ms liquid-wave & micro-spark burst over the effort slider thumb.
 * Zero idle cost: runs requestAnimationFrame ONLY during the 460ms burst on level increase.
 */
function EffortSplashCanvas({ burstKey, progress, intensity }: { burstKey: number; progress: number; intensity: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!burstKey) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = 180;
    const height = 68;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const light = document.documentElement.dataset.theme === "light";
    const coreColor = light ? "11, 125, 78" : "61, 220, 151";
    const highlightColor = light ? "180, 245, 214" : "230, 255, 244";
    const originX = 24 + progress * 124;
    const originY = 50;

    const sparkCount = Math.round(9 + intensity * 10);
    const sparks: Spark[] = Array.from({ length: sparkCount }, (_, i) => {
      const spread = -Math.PI * 0.85 + (Math.PI * 0.72) * (i / Math.max(1, sparkCount - 1)) + (Math.random() - 0.5) * 0.25;
      const speed = (1.1 + Math.random() * 2.1) * (0.7 + intensity * 0.5);
      return {
        x: originX + (Math.random() - 0.5) * 10,
        y: originY - 2,
        vx: Math.cos(spread) * speed,
        vy: Math.sin(spread) * speed - 0.6,
        r: 1 + Math.random() * 1.6,
        life: 0,
        maxLife: 240 + Math.random() * 210
      };
    });

    let frame = 0;
    const start = performance.now();
    const duration = 460;

    const draw = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / duration);
      ctx.clearRect(0, 0, width, height);

      // Liquid crest wave rising off the glowing thumb
      const waveAlpha = Math.sin(t * Math.PI) * (0.55 + intensity * 0.4);
      const lift = (10 + intensity * 18) * Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.75);
      const curl = (12 + intensity * 16) * t;

      if (waveAlpha > 0.02) {
        ctx.save();
        const grad = ctx.createLinearGradient(originX - 24, originY, originX + curl + 10, originY - lift - 8);
        grad.addColorStop(0, `rgba(${coreColor}, ${waveAlpha * 0.35})`);
        grad.addColorStop(0.55, `rgba(${coreColor}, ${waveAlpha * 0.85})`);
        grad.addColorStop(1, `rgba(${highlightColor}, ${waveAlpha})`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(originX - 24, originY + 2);
        ctx.quadraticCurveTo(originX - 4, originY - lift * 0.55, originX + curl * 0.35, originY - lift);
        ctx.quadraticCurveTo(originX + curl * 1.05, originY - lift * 1.15, originX + curl + 12, originY - lift * 0.45);
        ctx.quadraticCurveTo(originX + curl * 0.4, originY - lift * 0.25, originX + 10, originY + 2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Micro-sparks drifting upward
      for (const s of sparks) {
        s.x += s.vx;
        s.y += s.vy;
        s.vy += 0.035;
        s.life = elapsed;
        const p = Math.min(1, s.life / s.maxLife);
        if (p >= 1) continue;
        const alpha = (1 - p) * (0.7 + intensity * 0.3);
        ctx.beginPath();
        ctx.fillStyle = `rgba(${p < 0.35 ? highlightColor : coreColor}, ${alpha})`;
        ctx.arc(s.x, s.y, s.r * (1 - p * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }

      if (t < 1) {
        frame = requestAnimationFrame(draw);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [burstKey, progress, intensity]);

  return <canvas ref={canvasRef} className="effort-splash-canvas" aria-hidden="true" />;
}

export function EffortSlider({ value, variants, onChange }: {
  value: string;
  variants: string[];
  onChange: (next: string) => void;
}) {
  const steps = ["", ...variants];
  const activeIdx = Math.max(0, steps.indexOf(value));
  const maxIdx = Math.max(1, steps.length - 1);
  const progress = activeIdx / maxIdx;
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [burst, setBurst] = useState({ key: 0, progress: 0, intensity: 0 });

  function selectIndex(nextIdx: number) {
    const clamped = Math.max(0, Math.min(steps.length - 1, nextIdx));
    const nextValue = steps[clamped] ?? "";
    if (nextValue === value) return;
    const nextProgress = clamped / maxIdx;
    if (clamped > activeIdx || clamped === steps.length - 1) {
      setBurst(prev => ({ key: prev.key + 1, progress: nextProgress, intensity: nextProgress }));
    }
    onChange(nextValue);
  }

  function indexFromPointer(clientX: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return activeIdx;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * maxIdx);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    selectIndex(indexFromPointer(event.clientX));
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    selectIndex(indexFromPointer(event.clientX));
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragging.current) return;
    dragging.current = false;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  const tier = progress >= 0.85 ? "max" : progress >= 0.55 ? "high" : progress > 0 ? "mid" : "auto";

  return <div className="effort-row" data-tier={tier}>
    <div className="effort-label">
      <span className="effort-title">Мышление</span>
      <span className="effort-value">({effortLabel(value, "full")})</span>
    </div>
    <div className="effort-slider-wrap">
      <EffortSplashCanvas burstKey={burst.key} progress={burst.progress} intensity={burst.intensity} />
      <div
        ref={trackRef}
        className="effort-track"
        role="slider"
        tabIndex={0}
        aria-label="Уровень мышления"
        aria-valuemin={0}
        aria-valuemax={maxIdx}
        aria-valuenow={activeIdx}
        aria-valuetext={effortLabel(value, "full")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={event => {
          if (event.key === "ArrowRight" || event.key === "ArrowUp") { event.preventDefault(); selectIndex(activeIdx + 1); }
          else if (event.key === "ArrowLeft" || event.key === "ArrowDown") { event.preventDefault(); selectIndex(activeIdx - 1); }
          else if (event.key === "Home") { event.preventDefault(); selectIndex(0); }
          else if (event.key === "End") { event.preventDefault(); selectIndex(maxIdx); }
        }}
      >
        <span className="effort-fill" style={{ width: `calc(${progress * 100}% + ${progress === 0 ? 18 : 10}px)` }} />
        <span className="effort-dots" aria-hidden="true">
          {steps.map((step, i) => <span key={step || "auto"} className={"effort-dot" + (i <= activeIdx ? " effort-dot--lit" : "")} />)}
        </span>
        <span className="effort-thumb" style={{ left: `calc(${progress * 100}% - ${progress * 18}px)` }} />
      </div>
    </div>
  </div>;
}
