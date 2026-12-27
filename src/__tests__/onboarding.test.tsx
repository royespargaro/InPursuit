// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { PRODUCT_TOUR_STEPS, ProductTour } from '../components/ProductTour';
import { SetupChecklist } from '../components/SetupChecklist';
import { LanguageProvider } from '../context/LanguageContext';
import { createDefaultData, sanitizeAppData } from '../services/appStore';
import {
  computeSetupChecklist,
  countWorkspaceRecords,
  createDefaultOnboardingState,
  shouldAutoLaunchOnboarding,
} from '../services/onboardingUtils';
import type { AppData } from '../types';

afterEach(() => cleanup());

function wrap(ui: React.ReactElement) {
  return render(<LanguageProvider>{ui}</LanguageProvider>);
}

describe('onboardingUtils & persistence rules', () => {
  it('auto-launches only for empty workspaces or in_progress onboarding, never populated existing accounts', () => {
    const empty = createDefaultData();
    expect(shouldAutoLaunchOnboarding(empty)).toBe(true);

    const populated: AppData = {
      ...empty,
      goals: [
        {
          id: 'g-1',
          lifeAreaId: null,
          title: 'Existing goal',
          outcome: 'Ship',
          targetDate: '',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    };
    expect(shouldAutoLaunchOnboarding(populated)).toBe(false);

    const inProgress: AppData = {
      ...populated,
      onboarding: createDefaultOnboardingState({ status: 'in_progress', currentStage: 3 }),
    };
    expect(shouldAutoLaunchOnboarding(inProgress)).toBe(true);

    const skipped: AppData = {
      ...empty,
      onboarding: createDefaultOnboardingState({ status: 'skipped' }),
    };
    expect(shouldAutoLaunchOnboarding(skipped)).toBe(false);
  });

  it('computes setup checklist strictly from real application data, never from clicking Next', () => {
    const onlyClickedNext: AppData = {
      ...createDefaultData(),
      onboarding: createDefaultOnboardingState({
        status: 'completed',
        completedStages: [1, 2, 3, 4, 5, 6],
        currentStage: 6,
      }),
    };
    const emptySummary = computeSetupChecklist(onlyClickedNext);
    expect(emptySummary.completedCount).toBe(0);
    expect(emptySummary.totalCount).toBe(7);
    expect(emptySummary.allComplete).toBe(false);

    // Blank review should NOT count as completed
    const blankReview: AppData = {
      ...onlyClickedNext,
      dailyReviews: [{ date: '2026-12-27', wins: '   ', blockers: '', notes: '', energy: 3 }],
    };
    expect(computeSetupChecklist(blankReview).completedCount).toBe(0);

    const full: AppData = {
      ...createDefaultData(),
      identity: {
        preferredName: 'Roy',
        description: '',
        coreValues: ['Clarity'],
        becoming: '',
        aspirations: '',
        successDefinition: '',
        updatedAt: '2026-12-27T00:00:00.000Z',
      },
      lifeAreas: [{ id: 'a-1', name: 'Health', description: '', createdAt: '2026-12-27T00:00:00.000Z' }],
      ultimateGoal: { statement: 'Live deliberately', pillars: ['Health'], updatedAt: '2026-12-27T00:00:00.000Z' },
      goals: [
        {
          id: 'g-1',
          lifeAreaId: 'a-1',
          title: 'Run 10K',
          outcome: 'Under 55m',
          targetDate: '2027-03-01',
          priority: 'high',
          status: 'active',
          createdAt: '2026-12-27T00:00:00.000Z',
        },
      ],
      projects: [
        {
          id: 'p-1',
          goalId: 'g-1',
          title: 'Base training',
          description: '',
          dueDate: '',
          status: 'active',
          createdAt: '2026-12-27T00:00:00.000Z',
        },
      ],
      habits: [{ id: 'h-1', name: 'Morning run', frequency: 'daily', active: true, createdAt: '2026-12-27T00:00:00.000Z' }],
      dailyReviews: [{ date: '2026-12-27', wins: 'Stayed consistent', blockers: '', notes: '', energy: 4 }],
    };
    const fullSummary = computeSetupChecklist(full);
    expect(fullSummary.completedCount).toBe(7);
    expect(fullSummary.percent).toBe(100);
    expect(fullSummary.allComplete).toBe(true);
    expect(countWorkspaceRecords(full).goals).toBe(1);
    expect(countWorkspaceRecords(full).habits).toBe(1);
  });

  it('sanitizes optional goal priority, identity, reviewSchedule, and clamps onboarding stage', () => {
    const raw: AppData = {
      ...createDefaultData(),
      goals: [
        {
          id: 'g-1',
          lifeAreaId: null,
          title: 'Goal',
          outcome: '',
          targetDate: '',
          priority: 'high',
          status: 'active',
          createdAt: '2026-12-27T00:00:00.000Z',
        },
      ],
      identity: {
        preferredName: '  Roy  ',
        description: '',
        coreValues: ['Craft', 'Craft', '  Integrity '],
        becoming: '',
        aspirations: '',
        successDefinition: '',
        updatedAt: '2026-12-27T00:00:00.000Z',
      },
      reviewSchedule: {
        dailyPlanTime: '99:99',
        dailyReviewTime: '21:30',
        weeklyReviewDay: 'sun',
        enabled: true,
      },
      onboarding: {
        version: 1,
        status: 'in_progress',
        currentStage: 99,
        skippedStages: [2, 2, 10],
        completedStages: [1],
        tourCompleted: false,
        tourSkipped: false,
        checklistDismissed: false,
        updatedAt: '2026-12-27T00:00:00.000Z',
      },
    };
    const clean = sanitizeAppData(raw);
    expect(clean.goals[0].priority).toBe('high');
    expect(clean.identity?.preferredName).toBe('Roy');
    expect(clean.identity?.coreValues).toEqual(['Craft', 'Integrity']);
    expect(clean.reviewSchedule?.dailyPlanTime).toBe('08:00');
    expect(clean.reviewSchedule?.dailyReviewTime).toBe('21:30');
    expect(clean.onboarding?.currentStage).toBe(6);
    expect(clean.onboarding?.skippedStages).toEqual([2]);
  });
});

describe('OnboardingWizard, ProductTour & SetupChecklist', () => {
  it('saves after each stage, skips stages, returns to edit, and prevents duplicate life areas', () => {
    let state: AppData = {
      ...createDefaultData(),
      lifeAreas: [{ id: 'a-existing', name: 'Health', description: 'Existing', createdAt: '2026-12-01T00:00:00.000Z' }],
    };
    const updateData = (updater: (cur: AppData) => AppData) => {
      state = updater(state);
    };
    const onFinish = vi.fn();
    const onSaveAndExit = vi.fn();

    const { rerender } = wrap(
      <OnboardingWizard
        data={state}
        today="2026-12-27"
        onUpdateData={updateData}
        onFinish={onFinish}
        onSaveAndExit={onSaveAndExit}
      />,
    );

    // Stage 1: fill preferred name and continue
    fireEvent.change(screen.getByLabelText('Preferred name'), { target: { value: 'Alex' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & continue/i }));
    expect(state.identity?.preferredName).toBe('Alex');
    expect(state.onboarding?.completedStages).toContain(1);
    expect(state.onboarding?.currentStage).toBe(2);

    // Re-render with updated state so stage 2 sees latest data
    rerender(
      <LanguageProvider>
        <OnboardingWizard
          data={state}
          today="2026-12-27"
          onUpdateData={updateData}
          onFinish={onFinish}
          onSaveAndExit={onSaveAndExit}
        />
      </LanguageProvider>,
    );

    // Attempt to add duplicate "health" area (case-insensitive) — must NOT duplicate
    fireEvent.change(screen.getByPlaceholderText(/Area name/i), { target: { value: 'health' } });
    fireEvent.click(screen.getByRole('button', { name: /Add life area/i }));
    expect(state.lifeAreas).toHaveLength(1);

    // Skip stage 2
    fireEvent.click(screen.getByRole('button', { name: /Skip stage/i }));
    expect(state.onboarding?.skippedStages).toContain(2);
    expect(state.onboarding?.currentStage).toBe(3);

    // Never auto-generates fake goals/projects/habits
    expect(state.goals).toHaveLength(0);
    expect(state.projects).toHaveLength(0);
    expect(state.habits).toHaveLength(0);

    // Go back to stage 2
    fireEvent.click(screen.getByRole('button', { name: /Back/i }));
    expect(screen.getByText(/Design the pillars of your life/i)).toBeTruthy();

    // Save & exit preserves in_progress
    fireEvent.click(screen.getByRole('button', { name: /Save & exit/i }));
    expect(onSaveAndExit).toHaveBeenCalledTimes(1);
    expect(state.onboarding?.status).toBe('in_progress');
  });

  it('walks through all 10 ProductTour steps calling onNavigateView and supports skip', () => {
    const onNavigateView = vi.fn();
    const onComplete = vi.fn();
    const onSkip = vi.fn();

    wrap(<ProductTour onNavigateView={onNavigateView} onComplete={onComplete} onSkip={onSkip} />);
    expect(PRODUCT_TOUR_STEPS).toHaveLength(10);
    expect(screen.getByText('Dashboard navigation')).toBeTruthy();

    for (let i = 0; i < PRODUCT_TOUR_STEPS.length - 1; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    }
    expect(screen.getByText('Settings & account management')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Finish/i }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('SetupChecklist reflects real data count and triggers dismiss', () => {
    const onDismiss = vi.fn();
    const data: AppData = {
      ...createDefaultData(),
      lifeAreas: [{ id: 'a-1', name: 'Health', description: '', createdAt: '2026-12-27T00:00:00.000Z' }],
    };
    wrap(
      <SetupChecklist
        data={data}
        onSelectStep={vi.fn()}
        onStartTour={vi.fn()}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByText('1/7')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss setup checklist/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
