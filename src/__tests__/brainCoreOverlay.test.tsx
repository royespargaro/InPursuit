// @vitest-environment jsdom
import { createRef } from 'react';
import { render, act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  BrainCoreOverlay,
  type BrainCoreOverlayHandle,
} from '../modules/mind-architecture/components/BrainCoreOverlay';

describe('BrainCoreOverlay', () => {
  it('renders hidden initially and smoothly positions brain, core, and tethers on updateProjection', () => {
    const ref = createRef<BrainCoreOverlayHandle>();
    const { container } = render(
      <BrainCoreOverlay
        ref={ref}
        lens="domains"
        focusedDomain={null}
        explodedLayers={false}
      />
    );

    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.style.opacity).toBe('0');

    act(() => {
      ref.current?.updateProjection({
        width: 390,
        height: 460,
        coreX: 195,
        coreY: 260,
        brainX: 195,
        brainY: 210,
        scale: 0.9,
        yaw: 0.15,
        pitch: 0,
        hubs: [
          {
            id: 'hub:Philosophy',
            label: 'Philosophy',
            domain: 'Philosophy and human thought',
            color: '#A99CE2',
            x: 110,
            y: 310,
          },
          {
            id: 'goal:1',
            label: 'Ship MVP',
            domain: 'Business and entrepreneurship',
            color: '#d4ff3a',
            x: 270,
            y: 295,
            isDiamond: true,
          },
        ],
        focusNode: {
          x: 110,
          y: 310,
          color: '#A99CE2',
          domain: 'Philosophy and human thought',
        },
      });
    });

    expect(svg?.style.opacity).toBe('1');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 390 460');
    const brainMesh = container.querySelector('.mind-brain-mesh');
    const coreAnchor = container.querySelector('.mind-core-anchor');
    expect(brainMesh?.getAttribute('transform')).toContain('translate(');
    expect(coreAnchor?.getAttribute('transform')).toBe('translate(195.0, 260.0)');
  });

  it('tracks exploded layers and active lens metadata attributes', () => {
    const { container, rerender } = render(
      <BrainCoreOverlay lens="evidence" focusedDomain={null} explodedLayers />
    );

    const root = container.querySelector('.mind-brain-overlay');
    expect(root?.getAttribute('data-lens')).toBe('evidence');
    expect(root?.className).toContain('is-exploded');

    rerender(
      <BrainCoreOverlay
        lens="execution"
        focusedDomain="Business and entrepreneurship"
        explodedLayers={false}
      />
    );
    expect(root?.getAttribute('data-lens')).toBe('execution');
    expect(root?.className).toContain('is-exploded');
  });

  it('sets data-weather attribute when showWeather toggles', () => {
    const { container, rerender } = render(
      <BrainCoreOverlay
        lens="domains"
        focusedDomain={null}
        showWeather={false}
        domainWeather={{ 'Philosophy and human thought': 0.8 }}
      />
    );
    const root = container.querySelector('.mind-brain-overlay');
    expect(root?.getAttribute('data-weather')).toBe('off');

    rerender(
      <BrainCoreOverlay
        lens="domains"
        focusedDomain={null}
        showWeather
        domainWeather={{ 'Philosophy and human thought': 0.8 }}
      />
    );
    expect(root?.getAttribute('data-weather')).toBe('on');
  });
});
