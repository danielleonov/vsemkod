/**
 * Бегемот vsemkod — живой знак приложения. idle — дышит и моргает на главном экране,
 * working — подпрыгивает, пока агент работает, waiting — наклоняет голову, когда ждёт ответа.
 * Чистый SVG и CSS: ничего не грузит, при «уменьшить движение» стоит спокойно.
 */
export type HippoMood = "idle" | "working" | "waiting";

export function Hippo({ size = 18, mood = "idle", className, label }: { size?: number; mood?: HippoMood; className?: string; label?: string }) {
  return <svg className={"hippo hippo--" + mood + (className ? " " + className : "")} viewBox="0 0 64 64" width={size} height={size}
    role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <ellipse className="hippo-shadow" cx="32" cy="60" rx="20" ry="2.6" />
    <g className="hippo-sway">
      <g className="hippo-body">
        <path className="hippo-skin" d="M15.6 23.2a5.2 5.2 0 1 1 5.8-4.6c3.2-1.45 6.85-2.2 10.6-2.2s7.4.75 10.6 2.2a5.2 5.2 0 1 1 5.8 4.6c1.55 2.07 2.55 4.45 2.85 6.99.05.48.36.86.81 1.03C56.3 32.79 59 36.24 59 40.9 59 47.12 54.2 52 47.65 52h-31.3C9.8 52 5 47.12 5 40.9c0-4.66 2.7-8.11 6.94-9.68.45-.17.76-.55.81-1.03.3-2.54 1.3-4.92 2.85-6.99Z" />
        <circle className="hippo-eye" cx="23.2" cy="26.5" r="2.1" />
        <circle className="hippo-eye" cx="40.8" cy="26.5" r="2.1" />
        <rect className="hippo-nostril" x="16.7" y="36.5" width="6.4" height="5.4" rx="2.7" />
        <rect className="hippo-nostril" x="40.9" y="36.5" width="6.4" height="5.4" rx="2.7" />
      </g>
    </g>
  </svg>;
}
