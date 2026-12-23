import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, LoaderCircle } from 'lucide-react';
import { useHabits } from '../context/HabitContext';
import { useLanguage } from '../context/LanguageContext';
import { getReadableAuthError } from '../utils/authErrors';
import { LanguageToggle } from './LanguageToggle';
import { LegalModal } from './LegalModal';
import { ScrubFigure, type ScrubFigureExposure } from './ScrubFigure';
import { ParticleBrain } from './ParticleBrain';
import './sign-in.css';

type SignInPageProps = {
  onContinueLocal: () => void;
};

type HeroTheme = 'light' | 'dark';
type PillarId = 'vision' | 'execution' | 'mind';

const HERO_THEME_KEY = 'inpursuit:hero-theme-v2';
const EXPOSURE_CYCLE: ScrubFigureExposure[] = ['standard', 'soft', 'vivid'];

function readInitialHeroTheme(): HeroTheme {
  if (typeof window === 'undefined') return 'dark';
  try {
    const stored = window.localStorage.getItem(HERO_THEME_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // Ignore storage errors
  }
  return 'dark';
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"
      />
    </svg>
  );
}

function AppearanceRingIcon() {
  return (
    <svg viewBox="0 0 38 38" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M19 .25A18.75 18.75 0 1 1 19 37.75 18.75 18.75 0 1 1 19 .25ZM19 13A6 6 0 1 0 19 25 6 6 0 1 0 19 13Z"
      />
    </svg>
  );
}

function ExposureDialIcon() {
  return (
    <svg viewBox="0 0 26 26" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <circle cx="13" cy="13" r="7.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <g fill="currentColor">
        <circle cx="13.000" cy="1.200" r="1.3" />
        <circle cx="18.900" cy="2.781" r="1.3" />
        <circle cx="23.219" cy="7.100" r="1.3" />
        <circle cx="24.800" cy="13.000" r="1.3" />
        <circle cx="23.219" cy="18.900" r="1.3" />
        <circle cx="18.900" cy="23.219" r="1.3" />
        <circle cx="13.000" cy="24.800" r="1.3" />
        <circle cx="7.100" cy="23.219" r="1.3" />
        <circle cx="2.781" cy="18.900" r="1.3" />
        <circle cx="1.200" cy="13.000" r="1.3" />
        <circle cx="2.781" cy="7.100" r="1.3" />
        <circle cx="7.100" cy="2.781" r="1.3" />
      </g>
    </svg>
  );
}

export function SignInPage({ onContinueLocal }: SignInPageProps) {
  const { signIn, authNotice, accountNotice, clearAccountNotice } = useHabits();
  const { l } = useLanguage();
  const [googleBusy, setGoogleBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [legalDoc, setLegalDoc] = useState<'privacy' | 'terms' | null>(null);
  const [heroTheme, setHeroTheme] = useState<HeroTheme>(() => readInitialHeroTheme());
  const [exposureIdx, setExposureIdx] = useState(0);
  const [activePillar, setActivePillar] = useState<PillarId>('vision');

  const [figureFailed, setFigureFailed] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const handleFigureError = useCallback(() => setFigureFailed(true), []);
  const handleWebGLUnavailable = useCallback(() => setWebglFailed(true), []);
  const handleMediaReady = useCallback(() => {
    mediaReadyRef.current?.();
  }, []);
  const showOriginal = webglFailed || (figureFailed && activePillar === 'vision');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaReadyRef = useRef<(() => void) | null>(null);

  const exposure = EXPOSURE_CYCLE[exposureIdx] ?? 'standard';

  const handleToggleTheme = () => {
    setHeroTheme((prev) => {
      const next: HeroTheme = prev === 'light' ? 'dark' : 'light';
      try {
        window.localStorage.setItem(HERO_THEME_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleCycleExposure = () => {
    setExposureIdx((prev) => (prev + 1) % EXPOSURE_CYCLE.length);
  };

  // Gentle Web Animations entrance gated on fonts + figure frame (with reduced-motion bypass)
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (typeof Element === 'undefined' || !('animate' in Element.prototype)) return;
    try {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    } catch {
      return;
    }

    let fired = false;
    const animations: Animation[] = [];

    const run = () => {
      if (fired) return;
      fired = true;
      const HERO = 'cubic-bezier(.16, 1, .3, 1)';
      const TYPE = 'cubic-bezier(.3, .7, .55, 1)';

      const figure = stage.querySelector<HTMLElement>('.ip-hero-figure-slot');
      if (figure) {
        animations.push(
          figure.animate(
            [
              { opacity: 0, transform: 'translate3d(-50%, 0, 0) scale(1.03)' },
              { opacity: 1, transform: 'translate3d(-50%, 0, 0) scale(1)' },
            ],
            { duration: 950, delay: 40, easing: HERO, fill: 'both' },
          ),
        );
      }

      const headerItems = stage.querySelectorAll<HTMLElement>('[data-anim="header"]');
      headerItems.forEach((el, i) => {
        animations.push(
          el.animate(
            [
              { opacity: 0, transform: 'translate3d(0, -10px, 0)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: 480, delay: 100 + i * 50, easing: TYPE, fill: 'both' },
          ),
        );
      });

      const bodyItems = stage.querySelectorAll<HTMLElement>('[data-anim="copy"]');
      bodyItems.forEach((el, i) => {
        animations.push(
          el.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 14px, 0)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: 600, delay: 160 + i * 70, easing: HERO, fill: 'both' },
          ),
        );
      });
    };

    const mediaPromise = new Promise<void>((resolve) => {
      mediaReadyRef.current = resolve;
    });
    const fontsReady =
      typeof document !== 'undefined' && document.fonts?.ready
        ? document.fonts.ready.then(() => undefined).catch(() => undefined)
        : Promise.resolve();

    const floorTimer = window.setTimeout(run, 420);
    Promise.all([fontsReady, mediaPromise]).then(() => {
      window.clearTimeout(floorTimer);
      window.requestAnimationFrame(run);
    });

    return () => {
      window.clearTimeout(floorTimer);
      mediaReadyRef.current = null;
      animations.forEach((anim) => anim.cancel());
    };
  }, []);

  const handleGoogleSignIn = async () => {
    setAuthError('');
    setGoogleBusy(true);
    try {
      await signIn();
    } catch (error) {
      setAuthError(getReadableAuthError(error));
    } finally {
      setGoogleBusy(false);
    }
  };

  const pillars: ReadonlyArray<{ id: PillarId; label: string; copy: string; highlight: string }> = [
    {
      id: 'vision',
      label: l('Vision', 'Visi'),
      highlight: l('cognitive', 'kognitif'),
      copy: l(
        'InPursuit is a personal execution system that turns long-term priorities into focused daily action — guided by a living map of your goals.',
        'InPursuit adalah sistem eksekusi pribadi yang mengubah prioritas jangka panjang menjadi aksi harian terfokus — dipandu oleh peta tujuan yang hidup.',
      ),
    },
    {
      id: 'execution',
      label: l('Execution', 'Eksekusi'),
      highlight: l('deliberate', 'terukur'),
      copy: l(
        'Protect three essential priorities each day, track sustainable habits, and close every evening with an honest review that compounds over time.',
        'Jaga tiga prioritas utama setiap hari, lacak kebiasaan berkelanjutan, dan tutup setiap malam dengan refleksi jujur yang terus bertumbuh.',
      ),
    },
    {
      id: 'mind',
      label: l('Mind', 'Pikiran'),
      highlight: l('connected', 'terhubung'),
      copy: l(
        'Mind Architecture links your principles, decisions, projects, and reflections so every daily step reinforces what matters most.',
        'Mind Architecture menghubungkan prinsip, keputusan, proyek, dan refleksi Anda agar setiap langkah harian memperkuat hal terpenting.',
      ),
    },
  ];

  const currentPillar = pillars.find((p) => p.id === activePillar) ?? pillars[0];

  const exposureLabel =
    exposure === 'soft'
      ? l('Figure lighting: Soft', 'Pencahayaan figur: Lembut')
      : exposure === 'vivid'
        ? l('Figure lighting: Vivid', 'Pencahayaan figur: Kuat')
        : l('Figure lighting: Standard', 'Pencahayaan figur: Standar');

  return (
    <div
      ref={stageRef}
      className="ip-hero-shell"
      data-hero-theme={heroTheme}
    >
      {/* One triangle cloud that reshapes for each pillar */}
      <div className="ip-hero-figure-slot" aria-hidden="true">
        {showOriginal && (
          <ScrubFigure
            variant={heroTheme}
            exposure={exposure}
            className="ip-hero-figure"
            onMediaReady={handleMediaReady}
          />
        )}
        {!webglFailed && (
          <div style={{ width: '100%', height: '100%', display: showOriginal ? 'none' : 'block', filter: `brightness(${exposure === 'soft' ? 0.7 : exposure === 'vivid' ? 1.35 : 1})` }}>
            <ParticleBrain
              theme={heroTheme}
              mode={activePillar}
              onFigureError={handleFigureError}
              onWebGLUnavailable={handleWebGLUnavailable}
              onMediaReady={handleMediaReady}
              onModeChange={setActivePillar}
            />
          </div>
        )}
      </div>

      {/* Calm 3-zone top navigation */}
      <header className="ip-hero-header">
        <a
          href="#top"
          className="ip-hero-brand"
          data-anim="header"
          onClick={(e) => e.preventDefault()}
        >
          <img className="ip-hero-brand-mark" src="/inpursuit-mark.svg" alt="" />
          <span className="ip-hero-brand-name">InPursuit</span>
        </a>

        <div className="ip-hero-header-actions" data-anim="header">
          <LanguageToggle />
          <button
            type="button"
            className="ip-hero-icon-btn"
            onClick={handleToggleTheme}
            aria-label={
              heroTheme === 'light'
                ? l('Switch to dark appearance', 'Ganti ke tampilan gelap')
                : l('Switch to light appearance', 'Ganti ke tampilan terang')
            }
            title={
              heroTheme === 'light'
                ? l('Dark appearance', 'Tampilan gelap')
                : l('Light appearance', 'Tampilan terang')
            }
          >
            <AppearanceRingIcon />
          </button>
        </div>
      </header>

      {/* Main focal stage */}
      <main className="ip-hero-main">
        <section className="ip-hero-left" aria-labelledby="signin-heading">
          <div className="ip-hero-eyebrow" data-anim="copy">
            <span className="ip-hero-eyebrow-dot" aria-hidden="true" />
            <span>{l('Personal Execution OS', 'Sistem Eksekusi Pribadi')}</span>
          </div>
          <h1 id="signin-heading" className="ip-hero-headline" data-anim="copy">
            <span>{l('Where Your Vision', 'Tempat Visi Anda')}</span>
            <span>
              {l('Meets Daily ', 'Bertemu ')}{' '}
              <b>{l('Execution', 'Eksekusi')}</b>
            </span>
          </h1>

          <p className="ip-hero-mobile-blurb" data-anim="copy">
            {currentPillar.copy}
          </p>

          <div className="ip-hero-actions" data-anim="copy">
            <button
              type="button"
              className="ip-hero-btn-primary"
              disabled={googleBusy}
              onClick={handleGoogleSignIn}
            >
              {googleBusy ? (
                <>
                  <LoaderCircle size={16} className="ip-hero-spin" aria-hidden="true" />
                  <span>{l('Connecting to Google…', 'Menghubungkan ke Google…')}</span>
                </>
              ) : (
                <>
                  <GoogleMark />
                  <span>{l('Continue with Google', 'Lanjutkan dengan Google')}</span>
                  <ArrowRight size={15} className="ip-hero-arrow" aria-hidden="true" />
                </>
              )}
            </button>

            <button
              type="button"
              className="ip-hero-btn-secondary"
              disabled={googleBusy}
              onClick={onContinueLocal}
            >
              <span>{l('Continue locally on this device', 'Lanjutkan secara lokal di perangkat ini')}</span>
            </button>

            {accountNotice && !authError && !authNotice && (
              <div className="ip-hero-notice ip-hero-notice--success" role="status">
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>{accountNotice}</span>
                <button
                  type="button"
                  className="ip-hero-notice-dismiss"
                  onClick={clearAccountNotice}
                >
                  {l('Dismiss', 'Tutup')}
                </button>
              </div>
            )}

            {(authError || authNotice) && (
              <div className="ip-hero-notice ip-hero-notice--error" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{authError || authNotice}</span>
              </div>
            )}

            <p className="ip-hero-legal">
              {l(
                'Local workspaces stay in this browser and can sync anytime.',
                'Ruang kerja lokal tersimpan di browser ini dan dapat disinkronkan kapan saja.',
              )}{' '}
              <button type="button" className="ip-hero-link" onClick={() => setLegalDoc('privacy')}>
                {l('Privacy', 'Privasi')}
              </button>
              {' · '}
              <button type="button" className="ip-hero-link" onClick={() => setLegalDoc('terms')}>
                {l('Terms', 'Ketentuan')}
              </button>
            </p>
          </div>
        </section>

        <aside className="ip-hero-right" data-anim="copy" aria-live="polite">
          <p className="ip-hero-blurb">
            {currentPillar.copy}
          </p>
        </aside>
      </main>

      {/* Bottom instruments bar */}
      <footer className="ip-hero-footer" data-anim="copy">
        <button
          type="button"
          className="ip-hero-exposure-btn"
          onClick={handleCycleExposure}
          aria-label={exposureLabel}
          title={exposureLabel}
        >
          <ExposureDialIcon />
        </button>

        <div className="ip-hero-pillars" role="tablist" aria-label={l('InPursuit pillars', 'Pilar InPursuit')}>
          {pillars.map((pillar) => {
            const active = pillar.id === activePillar;
            return (
              <button
                key={pillar.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ip-hero-pillar-btn ${active ? 'is-active' : ''}`}
                onClick={() => setActivePillar(pillar.id)}
              >
                {pillar.label}
              </button>
            );
          })}
        </div>
      </footer>

      {legalDoc && <LegalModal section={legalDoc} onClose={() => setLegalDoc(null)} />}
    </div>
  );
}
