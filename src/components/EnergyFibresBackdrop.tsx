import { useEffect, useRef, useState } from 'react';
import {
  mountEnergyFibres,
  type EnergyFibresHandle,
  type FibreExposure,
  type FibreFormation,
  type FibreTheme,
  type FibreVariant,
} from './energyFibresEngine';
import './energy-fibres.css';

export interface EnergyFibresBackdropProps {
  theme?: FibreTheme;
  exposure?: FibreExposure;
  formation?: FibreFormation;
  variant?: FibreVariant;
  paused?: boolean;
  subtlety?: 'default' | 'quiet';
  className?: string;
}

/**
 * Ambient WebGL2 Energy Fibres canvas.
 * - variant="hero": full interactive backdrop behind SignInPage.
 * - variant="ambient": whisper-subtle unified signature across the InPursuit
 *   app shell with lower GPU budget, gentle opacity, and pause support so 3D
 *   views like Mind Architecture retain full GPU headroom.
 */
export function EnergyFibresBackdrop({
  theme = 'dark',
  exposure = 'standard',
  formation = 'vision',
  variant = 'hero',
  paused = false,
  subtlety = 'default',
  className = '',
}: EnergyFibresBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const handleRef = useRef<EnergyFibresHandle | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let reducedMotion = false;
    try {
      reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reducedMotion = false;
    }

    const handle = mountEnergyFibres(
      canvas,
      { theme, exposure, formation, reducedMotion, variant, paused },
      () => setFallback(true),
    );

    if (!handle) {
      setFallback(true);
      return;
    }

    handleRef.current = handle;

    const handleResize = () => handle.resize();
    const handlePointerMove = (e: MouseEvent) => {
      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 720;
      const nx = (e.clientX / w) * 2 - 1;
      const ny = 1 - (e.clientY / h) * 2;
      handle.setPointer(nx, ny);
    };

    window.addEventListener('resize', handleResize, { passive: true });
    if (!reducedMotion) {
      window.addEventListener('mousemove', handlePointerMove, { passive: true });
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('mousemove', handlePointerMove);
      handle.dispose();
      handleRef.current = null;
    };
    // Mount once per variant; live prop updates sync via updateConfig below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant]);

  useEffect(() => {
    handleRef.current?.updateConfig({ theme, exposure, formation, paused });
  }, [theme, exposure, formation, paused]);

  return (
    <div
      className={`ip-energy-fibres ip-energy-fibres--${theme} ip-energy-fibres--${variant} ${subtlety === 'quiet' ? 'is-quiet' : ''} ${paused ? 'is-paused' : ''} ${fallback ? 'is-fallback' : ''} ${className}`}
      data-fibres-state={fallback ? 'fallback' : 'webgl2'}
      data-fibres-variant={variant}
      data-fibres-formation={formation}
      data-fibres-paused={paused ? 'true' : 'false'}
      aria-hidden="true"
    >
      {fallback ? (
        <div className="ip-energy-fibres-fallback" />
      ) : (
        <canvas ref={canvasRef} className="ip-energy-fibres-canvas" />
      )}
    </div>
  );
}
