import { useEffect, useRef, useState } from 'react';
import {
  mountEnergyFibres,
  type EnergyFibresHandle,
  type FibreExposure,
  type FibreFormation,
  type FibreTheme,
} from './energyFibresEngine';
import './energy-fibres.css';

export interface EnergyFibresBackdropProps {
  theme?: FibreTheme;
  exposure?: FibreExposure;
  formation?: FibreFormation;
  className?: string;
}

/**
 * Ambient WebGL2 Energy Fibres canvas layered seamlessly behind the existing
 * InPursuit hero. Morphs between fan/wall (vision), beam (execution), and
 * hourglass (mind), reacts subtly to pointer motion, and falls back to a calm
 * CSS radial aura if WebGL2 is unavailable.
 */
export function EnergyFibresBackdrop({
  theme = 'dark',
  exposure = 'standard',
  formation = 'vision',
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
      { theme, exposure, formation, reducedMotion },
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
    // Mount once; live prop changes flow through updateConfig without recreating GL context
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    handleRef.current?.updateConfig({ theme, exposure, formation });
  }, [theme, exposure, formation]);

  return (
    <div
      className={`ip-energy-fibres ip-energy-fibres--${theme} ${fallback ? 'is-fallback' : ''} ${className}`}
      data-fibres-state={fallback ? 'fallback' : 'webgl2'}
      data-fibres-formation={formation}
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
