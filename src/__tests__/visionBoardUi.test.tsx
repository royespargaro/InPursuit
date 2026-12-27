// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { LanguageProvider } from '../context/LanguageContext';
import { VisionBoardSection } from '../components/VisionBoardSection';
import type { AppData, VisionBoardItem } from '../types';

function makeAppData(): AppData {
  return {
    schemaVersion: 3,
    lifeAreas: [{ id: 'area_1', name: 'Growth', description: '', createdAt: '2026-12-01T00:00:00.000Z' }],
    goals: [
      {
        id: 'goal_1',
        lifeAreaId: 'area_1',
        title: 'Run Marathon',
        outcome: 'Finish under 4 hours',
        targetDate: '2027-06-01',
        status: 'active',
        isMainSummit: true,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    projects: [],
    tasks: [],
    habits: [],
    habitLogs: [],
    dailyPlans: [],
    dailyReviews: [],
    ultimateGoal: {
      statement: 'Build a life of deep craft and endurance.',
      pillars: ['Health', 'Craft'],
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  };
}

function seedItems(items: VisionBoardItem[]) {
  localStorage.setItem('inpursuit_vision_board_v1:guest', JSON.stringify(items));
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('VisionBoardSection UI & modal portal', () => {
  it('portals VisionBoardModal to document.body outside main stacking context', () => {
    const onFocusGoal = vi.fn();
    render(
      <LanguageProvider>
        <main className="main-area">
          <VisionBoardSection
            data={makeAppData()}
            today="2026-12-27"
            userId={null}
            onFocusGoal={onFocusGoal}
          />
        </main>
      </LanguageProvider>,
    );

    expect(screen.getByText(/Keep your destination in plain sight/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /add visual/i }));

    const dialog = screen.getByRole('dialog', { name: /add to vision board/i });
    const backdrop = dialog.parentElement!;
    expect(backdrop.parentElement).toBe(document.body);
    expect(document.querySelector('main')?.contains(dialog)).toBe(false);
  });

  it('accepts extensionless HTTPS CDN image URLs in guest mode and shows fallback on broken images', async () => {
    const onFocusGoal = vi.fn();
    render(
      <LanguageProvider>
        <VisionBoardSection
          data={makeAppData()}
          today="2026-12-27"
          userId={null}
          onFocusGoal={onFocusGoal}
        />
      </LanguageProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /pinterest \/ url/i }));
    const dialog = screen.getByRole('dialog', { name: /add to vision board/i });
    const input = within(dialog).getByLabelText(/paste pinterest pin url/i);
    fireEvent.change(input, {
      target: { value: 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=800' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /fetch/i }));

    const preview = within(dialog).getByAltText(/vision preview/i);
    expect(preview.getAttribute('src')).toBe(
      'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=800',
    );
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: /add visual/i }));
    const tileImg = await screen.findByAltText(/vision board image/i);
    fireEvent.error(tileImg);
    expect(screen.getByText(/image unavailable/i)).toBeTruthy();
  });

  it('renders varied bento layout with active goal glow, quick actions, and sparse fill-out prompt', () => {
    const onFocusGoal = vi.fn();
    seedItems([
      {
        id: 'vb_1',
        imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        sourceType: 'upload',
        caption: 'Morning miles',
        goalId: 'goal_1',
        pillar: 'Health',
        order: 0,
        createdAt: '2026-12-27T00:00:00.000Z',
      },
      {
        id: 'vb_2',
        imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        sourceType: 'upload',
        caption: 'Quiet focus studio',
        goalId: null,
        pillar: 'Craft',
        order: 1,
        createdAt: '2026-12-27T00:00:01.000Z',
      },
    ]);

    render(
      <LanguageProvider>
        <VisionBoardSection
          data={makeAppData()}
          today="2026-12-27"
          userId={null}
          focusedGoalId="goal_1"
          onFocusGoal={onFocusGoal}
        />
      </LanguageProvider>,
    );

    const tiles = screen.getAllByRole('listitem');
    expect(tiles).toHaveLength(2);
    expect(tiles[0].className).toContain('is-focused');
    expect(tiles[0].className).toContain('vb-col-7');
    expect(tiles[1].className).toContain('vb-col-5');

    // Sparse filter prompt appears when fewer than 3 images are visible
    expect(screen.getByText(/Drop another pin or upload a photo/i)).toBeTruthy();

    // Quick action: switch Summit peak
    fireEvent.click(within(tiles[0]).getByRole('button', { name: /Switch Summit to Run Marathon/i }));
    expect(onFocusGoal).toHaveBeenCalledWith('goal_1');

    // Quick action: 2-tap remove prevents accidental single click deletion
    fireEvent.click(within(tiles[1]).getByRole('button', { name: /^Remove visual$/i }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(within(tiles[1]).getByRole('button', { name: /Confirm remove visual/i }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});
