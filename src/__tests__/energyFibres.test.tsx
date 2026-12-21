// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnergyFibresBackdrop } from '../components/EnergyFibresBackdrop';

describe('EnergyFibresBackdrop component', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gracefully falls back to a calm CSS radial aura when WebGL2 is unavailable', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { container } = render(
      <EnergyFibresBackdrop theme="dark" exposure="standard" formation="vision" />,
    );
    const root = container.querySelector('.ip-energy-fibres');
    expect(root).not.toBeNull();
    expect(root?.getAttribute('data-fibres-state')).toBe('fallback');
    expect(root?.getAttribute('data-fibres-formation')).toBe('vision');
    expect(root?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.ip-energy-fibres-fallback')).not.toBeNull();
  });

  it('updates formation and theme classes without throwing in fallback mode', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { container, rerender } = render(
      <EnergyFibresBackdrop theme="dark" exposure="standard" formation="vision" />,
    );

    rerender(<EnergyFibresBackdrop theme="light" exposure="vivid" formation="mind" />);
    const root = container.querySelector('.ip-energy-fibres');
    expect(root?.className).toContain('ip-energy-fibres--light');
    expect(root?.getAttribute('data-fibres-formation')).toBe('mind');
  });
});
