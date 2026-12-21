import { useEffect, useId, useRef, useState } from 'react';
import './scrub-figure.css';

export const SCRUB_FIGURE_VIDEO_URL =
  'https://d2ol7oe51mr4n9.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/24f3c998-86fb-4f1d-9906-07c7fa740f8a.mp4';

export type ScrubFigureVariant = 'light' | 'dark' | 'mind-intro';
export type ScrubFigureExposure = 'standard' | 'soft' | 'vivid';

export interface ScrubFigureProps {
  variant?: ScrubFigureVariant;
  exposure?: ScrubFigureExposure;
  className?: string;
  sensitivity?: number;
  ariaLabel?: string;
  showSignature?: boolean;
  onMediaReady?: () => void;
}

const DEFAULT_SENSITIVITY = 0.8;
const FRAME_EPSILON = 0.04;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Interactive pointer-scrubbed 3D figure video, color-graded to InPursuit's
 * obsidian / electric-lime / solar-orange / cobalt palette with an authentic
 * orbital crown signature anchored to the silhouette.
 * - Hovering fine pointers: moving left turns forward, right turns back (seek-gated).
 * - Touch / non-hover devices: autoplays and loops smoothly.
 * - Prefers-reduced-motion: pauses cleanly on the opening frame.
 */
export function ScrubFigure({
  variant = 'dark',
  exposure = 'standard',
  className = '',
  sensitivity = DEFAULT_SENSITIVITY,
  ariaLabel = 'Sculpted translucent figure with InPursuit orbital signature responding to pointer movement',
  showSignature = true,
  onMediaReady,
}: ScrubFigureProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [failed, setFailed] = useState(false);
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const limeGradId = `ipOrbitLime-${reactId}`;
  const cobaltGradId = `ipOrbitCobalt-${reactId}`;

  useEffect(() => {
    const v = videoRef.current;
    const root = rootRef.current;
    if (!v) return;

    let notified = false;
    const notifyReady = () => {
      if (notified) return;
      notified = true;
      onMediaReady?.();
    };

    const handleLoadedForCallback = () => notifyReady();
    const handleError = () => {
      setFailed(true);
      notifyReady();
    };

    if (v.readyState >= 2) {
      notifyReady();
    } else {
      v.addEventListener('loadeddata', handleLoadedForCallback, { once: true });
    }
    v.addEventListener('error', handleError, { once: true });

    let reducedMotion = false;
    let canHoverFine = true;
    try {
      reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reducedMotion = false;
    }
    try {
      canHoverFine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    } catch {
      canHoverFine = true;
    }

    if (reducedMotion) {
      v.pause();
      const anchorStatic = () => {
        try {
          if (!v.currentTime) v.currentTime = 0.001;
        } catch {
          // Ignore seek errors on unready media
        }
      };
      if (v.readyState >= 2) anchorStatic();
      else v.addEventListener('loadeddata', anchorStatic, { once: true });
      return () => {
        v.removeEventListener('loadeddata', handleLoadedForCallback);
        v.removeEventListener('loadeddata', anchorStatic);
        v.removeEventListener('error', handleError);
      };
    }

    if (!canHoverFine) {
      const startAutoplay = () => {
        try {
          const playPromise = v.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              // Autoplay blocked by browser policy; keep first frame visible
            });
          }
        } catch {
          // Ignore playback exceptions in restricted environments
        }
      };
      if (v.readyState >= 3) startAutoplay();
      else v.addEventListener('canplay', startAutoplay, { once: true });
      return () => {
        v.removeEventListener('loadeddata', handleLoadedForCallback);
        v.removeEventListener('canplay', startAutoplay);
        v.removeEventListener('error', handleError);
      };
    }

    // Hover + fine pointer: seek-gated horizontal scrub dial
    let prevX: number | null = null;
    let targetTime = 0;
    let seeking = false;
    let requested = -1;

    const getDuration = (): number =>
      Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;

    const pump = () => {
      if (seeking || Math.abs(targetTime - v.currentTime) < FRAME_EPSILON) return;
      seeking = true;
      requested = targetTime;
      try {
        v.currentTime = targetTime;
      } catch {
        seeking = false;
      }
    };

    const handleSeeked = () => {
      seeking = false;
      if (targetTime !== requested) pump();
    };

    let parallaxRaf = 0;
    let latestNx = 0;

    const flushParallax = () => {
      parallaxRaf = 0;
      if (root) {
        root.style.setProperty('--ip-sig-yaw', `${(latestNx * -10).toFixed(2)}deg`);
        root.style.setProperty('--ip-sig-shift', `${(latestNx * 10).toFixed(2)}px`);
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      const width = window.innerWidth || 1280;
      if (root) {
        latestNx = clamp((e.clientX / width) * 2 - 1, -1, 1);
        if (!parallaxRaf) {
          parallaxRaf = window.requestAnimationFrame(flushParallax);
        }
      }

      const d = getDuration();
      if (prevX === null || !d) {
        prevX = e.clientX;
        return;
      }
      const delta = prevX - e.clientX; // Inverted on purpose: left turns forward
      prevX = e.clientX;
      if (!delta) return;
      targetTime = clamp(targetTime + (delta / width) * sensitivity * d, 0, d);
      pump();
    };

    const resetAnchor = () => {
      prevX = null;
    };

    const anchorFirstFrame = () => {
      targetTime = v.currentTime;
      if (!v.currentTime) {
        try {
          v.currentTime = 0.001;
        } catch {
          // Ignore seek errors on unready media
        }
      }
    };

    v.pause();
    v.addEventListener('seeked', handleSeeked);
    if (v.readyState >= 2) anchorFirstFrame();
    else v.addEventListener('loadeddata', anchorFirstFrame, { once: true });

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('mouseleave', resetAnchor);
    window.addEventListener('blur', resetAnchor);
    document.addEventListener('visibilitychange', resetAnchor);

    return () => {
      if (parallaxRaf) window.cancelAnimationFrame(parallaxRaf);
      v.removeEventListener('loadeddata', handleLoadedForCallback);
      v.removeEventListener('loadeddata', anchorFirstFrame);
      v.removeEventListener('error', handleError);
      v.removeEventListener('seeked', handleSeeked);
      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseleave', resetAnchor);
      window.removeEventListener('blur', resetAnchor);
      document.removeEventListener('visibilitychange', resetAnchor);
      if (root) {
        root.style.removeProperty('--ip-sig-yaw');
        root.style.removeProperty('--ip-sig-shift');
      }
    };
  }, [sensitivity, onMediaReady]);

  return (
    <div
      ref={rootRef}
      className={`ip-scrub-figure ip-scrub-figure--${variant} ip-scrub-figure--exp-${exposure} ${failed ? 'is-fallback' : ''} ${className}`}
      role="img"
      aria-label={ariaLabel}
    >
      {failed ? (
        <div className="ip-scrub-fallback" aria-hidden="true" />
      ) : (
        <video
          ref={videoRef}
          className="ip-scrub-video"
          muted
          playsInline
          loop
          preload="auto"
          disablePictureInPicture
          tabIndex={-1}
          aria-hidden="true"
          src={SCRUB_FIGURE_VIDEO_URL}
        />
      )}

      {/* InPursuit three-point chromatic grade (lime crown, solar orange rim, cobalt shadow) */}
      <div className="ip-scrub-grade" aria-hidden="true" />

      {/* Authentic InPursuit orbital crown halo + emblem crest */}
      {showSignature && (
        <div className="ip-scrub-signature" aria-hidden="true">
          <svg
            className="ip-scrub-orbit"
            viewBox="0 0 420 260"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <defs>
              <linearGradient id={limeGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#d4ff3a" stopOpacity="0.88" />
                <stop offset="48%" stopColor="#f5f5f3" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#ff6a00" stopOpacity="0.72" />
              </linearGradient>
              <linearGradient id={cobaltGradId} x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#6f93ff" stopOpacity="0.75" />
                <stop offset="55%" stopColor="#d4ff3a" stopOpacity="0.18" />
                <stop offset="100%" stopColor="#ff6a00" stopOpacity="0.58" />
              </linearGradient>
            </defs>

            {/* Primary tilted orbital halo framing the cranium */}
            <ellipse
              cx="210"
              cy="126"
              rx="168"
              ry="48"
              transform="rotate(-11 210 126)"
              stroke={`url(#${limeGradId})`}
              strokeWidth="1.25"
              className="ip-orbit-ring-primary"
            />

            {/* Secondary counter-tilted dashed compass meridian */}
            <ellipse
              cx="210"
              cy="126"
              rx="132"
              ry="68"
              transform="rotate(9 210 126)"
              stroke={`url(#${cobaltGradId})`}
              strokeWidth="0.95"
              strokeDasharray="3 8"
              className="ip-orbit-ring-secondary"
            />

            {/* Fine crown meridian arc behind crest */}
            <path
              d="M 102 108 Q 210 42 318 108"
              stroke="currentColor"
              strokeOpacity="0.32"
              strokeWidth="1"
              strokeDasharray="1.5 6"
            />

            {/* Cardinal crosshair ticks */}
            <line x1="210" y1="36" x2="210" y2="54" stroke="#d4ff3a" strokeWidth="1.2" strokeOpacity="0.82" />
            <line x1="38" y1="158" x2="54" y2="155" stroke="#ff6a00" strokeWidth="1.1" strokeOpacity="0.72" />
            <line x1="366" y1="97" x2="382" y2="94" stroke="#6f93ff" strokeWidth="1.1" strokeOpacity="0.76" />

            {/* Orbital anchor nodes */}
            <circle cx="80" cy="147" r="3.2" fill="#ff6a00" className="ip-orbit-node" />
            <circle cx="348" cy="96" r="3.2" fill="#6f93ff" className="ip-orbit-node" />
            <circle cx="294" cy="166" r="2.2" fill="#d4ff3a" fillOpacity="0.9" />
            <circle cx="132" cy="78" r="2" fill="#f5f5f3" fillOpacity="0.75" />
          </svg>

          {/* Real InPursuit interlocking loop emblem poised cleanly above the crown */}
          <div className="ip-scrub-crest">
            <img src="/inpursuit-mark.svg" alt="" className="ip-scrub-crest-mark" />
          </div>

          {/* Whisper-subtle vertical axis & authentic brand stamp (hero variant) */}
          <div className="ip-scrub-axis" />
          <div className="ip-scrub-stamp">
            <span className="ip-scrub-stamp-dot" />
            <span>INPURSUIT · OS</span>
          </div>
        </div>
      )}
    </div>
  );
}
