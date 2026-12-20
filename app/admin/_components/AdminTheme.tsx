export const ADMIN_THEME_COOKIE = 'dlm-admin-theme';
const names = { rainbow: '彩虹汽水', park: '星光游乐园' };
export type AdminTheme = keyof typeof names;

function ThemeIcon({ mode }: { mode: AdminTheme }) {
  return mode === 'rainbow' ? (
    <svg viewBox="0 0 26 26" fill="none" aria-hidden="true" stroke="currentColor" strokeLinecap="round">
      <circle cx="13" cy="13" r="5.65" fill="currentColor" stroke="none" />
      <path
        d="M13 1.9v2.4M13 21.7v2.4M1.9 13h2.4M21.7 13h2.4M5.1 5.1l1.8 1.8M19.1 19.1l1.8 1.8M5.1 20.9l1.8-1.8M19.1 6.9l1.8-1.8"
        strokeWidth="2.3"
      />
    </svg>
  ) : (
    <svg viewBox="0 0 26 26" fill="currentColor" stroke="none" aria-hidden="true">
      <path d="M11.1 3.3c.46.64-.37 1.4-.72 2.25A8.48 8.48 0 0 0 20.8 16.9c1.87-.65 2.21.34 1.22 1.73A10.55 10.55 0 1 1 9.3 3.3c.8-.32 1.47-.43 1.8 0Z" />
      <path d="M18.2 1.8q.65 4.1 4.2 4.5-3.55.65-4.2 4.7-.6-4.05-4.2-4.7 3.6-.4 4.2-4.5ZM22.7 10q.22 2.25 2.35 2.5-2.13.3-2.35 2.6-.4-2.3-2.5-2.6 2.1-.25 2.5-2.5Z" />
    </svg>
  );
}

type Props = { theme: AdminTheme; onChange: (theme: AdminTheme) => void };

function rememberTheme(mode: AdminTheme) {
  try {
    // The server layout reads this before rendering, avoiding a flash on refresh.
    document.cookie = `${ADMIN_THEME_COOKIE}=${mode}; Path=/admin; Max-Age=31536000; SameSite=Lax`;
  } catch {
    // The current page still switches when browser storage is unavailable.
  }
}

export function AdminThemeSwitch({ theme, onChange }: Props) {
  function choose(mode: AdminTheme) {
    onChange(mode);
    rememberTheme(mode);
  }

  const next = theme === 'park' ? 'rainbow' : 'park';
  return (
    <>
      <div className="mode-pair">
        {(['rainbow', 'park'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            data-mode={mode}
            aria-label={names[mode]}
            title={names[mode]}
            aria-pressed={mode === theme}
            onClick={() => choose(mode)}
          >
            <ThemeIcon mode={mode} />
          </button>
        ))}
      </div>
      <button
        className="mode-solo"
        type="button"
        title={names[next]}
        aria-label={names[next]}
        onClick={() => choose(next)}
      >
        <ThemeIcon mode={next} />
      </button>
    </>
  );
}
