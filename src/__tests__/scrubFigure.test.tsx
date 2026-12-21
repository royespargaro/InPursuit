// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrubFigure, SCRUB_FIGURE_VIDEO_URL } from '../components/ScrubFigure';

function mockMatchMedia(matchesMap: Record<string, boolean>) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: Boolean(matchesMap[query]),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('ScrubFigure component', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it('renders the scrub-optimized video source with expected attributes', () => {
    mockMatchMedia({ '(hover: hover) and (pointer: fine)': true });
    const { container } = render(<ScrubFigure variant="light" exposure="soft" />);
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('src')).toBe(SCRUB_FIGURE_VIDEO_URL);
    expect(video?.muted).toBe(true);
    expect(video?.loop).toBe(true);
    expect(video?.getAttribute('preload')).toBe('auto');
    expect(screen.getByRole('img')).toBeTruthy();
  });

  it('scrubs forward on leftward mouse movement and backward on rightward movement using the seek gate', () => {
    mockMatchMedia({ '(hover: hover) and (pointer: fine)': true });
    const { container } = render(<ScrubFigure variant="dark" sensitivity={1} />);
    const video = container.querySelector('video')!;

    Object.defineProperty(video, 'duration', { configurable: true, value: 4 });
    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });

    let time = 0;
    const sets: number[] = [];
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => time,
      set: (val: number) => {
        sets.push(val);
        time = val;
      },
    });

    // First event anchors prevX without seeking
    fireEvent.mouseMove(window, { clientX: 600 });
    expect(sets).toHaveLength(0);

    // Move left by 250px -> +1.0s forward
    fireEvent.mouseMove(window, { clientX: 350 });
    expect(sets).toHaveLength(1);
    expect(sets[0]).toBeCloseTo(1.0, 2);

    // Seek gate blocks concurrent seek until 'seeked' fires
    fireEvent.mouseMove(window, { clientX: 100 });
    expect(sets).toHaveLength(1);

    fireEvent(video, new Event('seeked'));
    expect(sets).toHaveLength(2);
    expect(sets[1]).toBeCloseTo(2.0, 2);

    // Complete second seek, then move right by 125px -> -0.5s back
    fireEvent(video, new Event('seeked'));
    fireEvent.mouseMove(window, { clientX: 225 });
    expect(sets).toHaveLength(3);
    expect(sets[2]).toBeCloseTo(1.5, 2);
  });

  it('pauses and skips mouse scrubbing under prefers-reduced-motion', () => {
    mockMatchMedia({
      '(prefers-reduced-motion: reduce)': true,
      '(hover: hover) and (pointer: fine)': true,
    });
    const { container } = render(<ScrubFigure />);
    const video = container.querySelector('video')!;
    Object.defineProperty(video, 'duration', { configurable: true, value: 4 });

    let sought = false;
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => 0,
      set: () => {
        sought = true;
      },
    });

    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    fireEvent.mouseMove(window, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 200 });
    expect(sought).toBe(false);
  });

  it('autoplays on touch/non-hover devices when canplay fires', () => {
    mockMatchMedia({ '(hover: hover) and (pointer: fine)': false });
    const { container } = render(<ScrubFigure />);
    const video = container.querySelector('video')!;
    fireEvent(video, new Event('canplay'));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it('renders a graceful CSS fallback when the video fails to load', () => {
    mockMatchMedia({ '(hover: hover) and (pointer: fine)': true });
    const onReady = vi.fn();
    const { container } = render(<ScrubFigure onMediaReady={onReady} />);
    const video = container.querySelector('video')!;
    act(() => {
      fireEvent(video, new Event('error'));
    });
    expect(container.querySelector('.ip-scrub-fallback')).not.toBeNull();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('renders the InPursuit orbital signature overlay and chromatic grade by default', () => {
    mockMatchMedia({ '(hover: hover) and (pointer: fine)': true });
    const { container, rerender } = render(<ScrubFigure variant="dark" />);
    expect(container.querySelector('.ip-scrub-grade')).not.toBeNull();
    expect(container.querySelector('.ip-scrub-signature')).not.toBeNull();
    expect(container.querySelector('.ip-scrub-crest-mark')?.getAttribute('src')).toBe(
      '/inpursuit-mark.svg',
    );

    rerender(<ScrubFigure variant="dark" showSignature={false} />);
    expect(container.querySelector('.ip-scrub-signature')).toBeNull();
    expect(container.querySelector('.ip-scrub-grade')).not.toBeNull();
  });
});
