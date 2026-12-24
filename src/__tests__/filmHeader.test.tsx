// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FilmHeader, type HeroGoalSummary } from '../components/FilmHeader';
import type { KnowledgeDataset } from '../modules/mind-architecture/types/knowledge';

const DATASET_PATH = resolve(process.cwd(), 'public/assets/aistudio/knowledge_extraction_v3_2556cc71.json');

const sampleGoals: HeroGoalSummary[] = [
  {
    id: 'goal-1',
    title: 'Launch v2 workspace',
    areaName: 'Career',
    percent: 64,
    completedTasks: 7,
    totalTasks: 11,
    targetDate: '2026-12-01',
  },
  {
    id: 'goal-2',
    title: 'Run half marathon',
    areaName: 'Health',
    percent: 40,
    completedTasks: 4,
    totalTasks: 10,
    targetDate: '2026-12-15',
  },
  {
    id: 'goal-3',
    title: 'Publish monthly essays',
    areaName: 'Creative',
    percent: 75,
    completedTasks: 3,
    totalTasks: 4,
    targetDate: '2026-12-30',
  },
  {
    id: 'goal-4',
    title: 'Build emergency reserve',
    areaName: 'Finance',
    percent: 20,
    completedTasks: 1,
    totalTasks: 5,
    targetDate: '',
  },
];

describe('FilmHeader Horizon goal strip & live Mind Architecture hero', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders synced active goals without a layout switcher and triggers goal callbacks', () => {
    const onOpenGoal = vi.fn();
    const onOpenGoals = vi.fn();

    render(
      <FilmHeader
        eyebrow="Thursday 12 November"
        title="good morning"
        subtitle="Choose what matters."
        goals={sampleGoals}
        onOpenGoal={onOpenGoal}
        onOpenGoals={onOpenGoals}
      />,
    );

    // Switcher controls are removed
    expect(screen.queryByRole('group', { name: 'Goal header layout preview' })).toBeNull();

    // Displays up to 3 active goals and links to all goals
    expect(screen.getByText('goals · 4 active')).toBeTruthy();
    expect(screen.getByText(/Launch v2 workspace/)).toBeTruthy();
    expect(screen.getByText(/Run half marathon/)).toBeTruthy();
    expect(screen.getByText(/Publish monthly essays/)).toBeTruthy();
    expect(screen.queryByText(/Build emergency reserve/)).toBeNull();
    expect(screen.getByText('64%')).toBeTruthy();

    fireEvent.click(screen.getByText(/Launch v2 workspace/).closest('button')!);
    expect(onOpenGoal).toHaveBeenCalledWith('goal-1');

    fireEvent.click(screen.getByRole('button', { name: 'All 4 goals →' }));
    expect(onOpenGoals).toHaveBeenCalledTimes(1);
  });

  it('shows compact empty state and triggers onAddGoal when no active goals exist', () => {
    const onAddGoal = vi.fn();

    render(
      <FilmHeader
        eyebrow="Thursday 12 November"
        title="good morning"
        subtitle="Choose what matters."
        goals={[]}
        onAddGoal={onAddGoal}
      />,
    );

    expect(screen.getByText('No active goals synced yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set first goal →' }));
    expect(onAddGoal).toHaveBeenCalledTimes(1);
  });

  it('renders live Architecture of Mind constellation and triggers onOpenMindArchitecture', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const raw = JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as KnowledgeDataset;
    const onOpenMindArchitecture = vi.fn();

    render(
      <FilmHeader
        eyebrow="Thursday 12 November"
        title="good morning"
        subtitle="Choose what matters."
        initialData={raw}
        onOpenMindArchitecture={onOpenMindArchitecture}
      />,
    );

    expect(screen.getByText('live mind')).toBeTruthy();
    expect(screen.getByText('303 nodes · 357 links')).toBeTruthy();

    const exploreBtn = screen.getByRole('button', { name: /Explore mind map/i });
    fireEvent.click(exploreBtn);

    const canvas = screen.getByLabelText('Live Architecture of Mind constellation');
    fireEvent.click(canvas);

    expect(onOpenMindArchitecture).toHaveBeenCalledTimes(2);
  });

  it('keeps linked projects converging into primary goal while rendering unrelated projects on independent parallel tracks, with contextual next action and separate habit rhythm', () => {
    const onEditTask = vi.fn();
    const onOpenGoal = vi.fn();

    render(
      <FilmHeader
        eyebrow="Thursday 12 November"
        title="good morning"
        subtitle="Choose what matters."
        goals={sampleGoals.slice(0, 3)}
        projects={[
          {
            id: 'p-linked',
            title: 'Release Sprint',
            goalId: 'goal-1',
            completedTasks: 7,
            totalTasks: 11,
            percent: 64,
          },
          {
            id: 'p-other',
            title: 'Training Block',
            goalId: 'goal-2',
            completedTasks: 4,
            totalTasks: 10,
            percent: 40,
          },
          {
            id: 'p-indep',
            title: 'Studio Cleanup',
            goalId: null,
            completedTasks: 1,
            totalTasks: 4,
            percent: 25,
          },
        ]}
        nextTask={{ id: 't-next', title: 'Ship onboarding flow', projectId: 'p-linked' }}
        doneHabits={4}
        scheduledHabitsCount={6}
        onEditTask={onEditTask}
        onOpenGoal={onOpenGoal}
      />,
    );

    // Primary converging zone contains only the linked project + primary goal terminus
    const primaryZone = document.querySelector('.fh-primary-zone')!;
    expect(primaryZone.textContent).toContain('Release Sprint');
    expect(primaryZone.textContent).toContain('Launch v2 workspace');
    expect(primaryZone.textContent).not.toContain('Training Block');
    expect(primaryZone.textContent).not.toContain('Studio Cleanup');

    // Parallel list holds unrelated projects honestly paired with their actual goal or Independent
    const parallel = document.querySelector('.fh-parallel-list')!;
    expect(parallel.textContent).toContain('Training Block');
    expect(parallel.textContent).toContain('Run half marathon');
    expect(parallel.textContent).toContain('Studio Cleanup');
    expect(parallel.textContent).toContain('Independent journey');
    expect(parallel.textContent).toContain('Publish monthly essays');

    // Contextual next action fires onEditTask
    fireEvent.click(screen.getByRole('button', { name: /Ship onboarding flow/i }));
    expect(onEditTask).toHaveBeenCalledWith('t-next');

    // Detached habit rhythm readout
    expect(screen.getByText('4 / 6 today')).toBeTruthy();
  });
});
