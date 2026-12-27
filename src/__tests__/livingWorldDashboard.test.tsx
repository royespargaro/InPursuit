// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TodayView } from '../views/TodayView';
import { UltimateGoalModal } from '../components/UltimateGoalModal';
import { sanitizeAppData } from '../services/appStore';
import type { AppData } from '../types';

const emptyAppData = (): AppData => ({
  schemaVersion: 3,
  lifeAreas: [],
  goals: [],
  projects: [],
  tasks: [],
  habits: [],
  habitLogs: [],
  dailyPlans: [],
  dailyReviews: [],
});

describe('Living World mountain dashboard experience', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders an honest empty mountain state with direct goal creation CTA when no goals exist', () => {
    const onAddGoal = vi.fn();

    render(
      <TodayView
        data={emptyAppData()}
        today="2026-12-23"
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={[]}
        completedHabitIds={new Set()}
        skippedHabitIds={new Set()}
        doneHabits={0}
        scheduledHabitsCount={0}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={() => {}}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={() => {}}
        onEditTask={() => {}}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onEditGoal={() => {}}
        onAddGoal={onAddGoal}
      />,
    );

    expect(screen.getByRole('heading', { name: /Begin your climb/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Create your summit goal/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Set your first goal/i }));
    expect(onAddGoal).toHaveBeenCalledTimes(1);
  });

  it('keeps peaks fixed on focus switch, uses tappable project/habit dots with one inspector card, and displays pace marker', () => {
    const today = '2026-12-23';
    const data: AppData = {
      schemaVersion: 3,
      lifeAreas: [{ id: 'a1', name: 'Craft', description: '', createdAt: '2026-12-01T00:00:00.000Z' }],
      goals: [
        {
          id: 'g-second',
          lifeAreaId: 'a1',
          title: 'Write Essays',
          outcome: 'Publish four essays',
          targetDate: '2027-01-05',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'g-main',
          lifeAreaId: 'a1',
          title: 'Launch Studio v2',
          outcome: 'Public release',
          targetDate: '2027-02-01',
          status: 'active',
          isMainSummit: true,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      projects: [
        {
          id: 'p1',
          goalId: 'g-main',
          title: 'Core Onboarding',
          description: '',
          dueDate: '2027-01-05',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      tasks: [
        {
          id: 't1',
          projectId: 'p1',
          title: 'Polish hero copy',
          dueDate: today,
          priority: 'high',
          status: 'done',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: '2026-12-23T08:00:00.000Z',
        },
        {
          id: 't2',
          projectId: 'p1',
          title: 'Test mobile layout',
          dueDate: today,
          priority: 'high',
          status: 'todo',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: null,
        },
      ],
      habits: [
        {
          id: 'h1',
          name: 'Morning Walk',
          frequency: 'daily',
          active: true,
          goalId: 'g-main',
          createdAt: '2026-12-23T00:00:00.000Z',
        },
        {
          id: 'h-core',
          name: 'Hydrate',
          frequency: 'daily',
          active: true,
          goalId: null,
          createdAt: '2026-12-23T00:00:00.000Z',
        },
      ],
      habitLogs: [{ id: 'l1', habitId: 'h1', date: today, status: 'done' }],
      dailyPlans: [],
      dailyReviews: [{ date: today, wins: 'Shipped new hero', blockers: '', notes: '', energy: 4 }],
    };

    const onEditGoal = vi.fn();
    const onOpenProjects = vi.fn();
    const onEditProject = vi.fn();
    const onToggleHabit = vi.fn();
    const onEditTask = vi.fn();
    const onAddTask = vi.fn();
    const onOpenMindArchitecture = vi.fn();

    render(
      <TodayView
        data={data}
        today={today}
        todayTasks={data.tasks}
        overdueTasks={[]}
        activeHabits={data.habits}
        completedHabitIds={new Set(['h1'])}
        skippedHabitIds={new Set()}
        doneHabits={1}
        scheduledHabitsCount={2}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={onToggleHabit}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={onAddTask}
        onEditTask={onEditTask}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onOpenProjects={onOpenProjects}
        onEditProject={onEditProject}
        onEditGoal={onEditGoal}
        onAddGoal={() => {}}
        onOpenMindArchitecture={onOpenMindArchitecture}
      />,
    );

    const world = screen.getByLabelText('Your journey');
    // Main summit pin puts Launch Studio v2 on peak 0 even though Write Essays has an earlier deadline
    expect(world.textContent).toContain('MAIN SUMMIT');
    expect(screen.getByRole('heading', { name: /Launch Studio v2/i })).toBeTruthy();
    expect(screen.getByLabelText(/Pace marker at/i)).toBeTruthy();

    const mainBtnBefore = screen.getByRole('button', { name: /Open summit goal: Launch Studio v2/i });
    const leftBtnBefore = screen.getByRole('button', { name: /Focus summit goal: Write Essays/i });
    const mainPosBefore = mainBtnBefore.style.left;
    const leftPosBefore = leftBtnBefore.style.left;

    // Select the project dot -> compact inspector card displays its details
    fireEvent.click(screen.getByRole('button', { name: /Select project Core Onboarding, 50% complete/i }));
    expect(world.textContent).toContain('PROJECT ON PATH');
    expect(world.textContent).toContain('50% complete · 1/2 tasks');

    fireEvent.click(screen.getByRole('button', { name: /^Open$/i }));
    expect(onEditProject).toHaveBeenCalledWith('p1');
    expect(onOpenProjects).not.toHaveBeenCalled();

    // Formula breakdown popover toggles on TRAIL POSITION header tap
    fireEvent.click(screen.getByRole('button', { name: /Toggle trail position formula breakdown/i }));
    expect(screen.getByRole('region', { name: /Trail position breakdown/i })).toBeTruthy();

    // Click linked habit orb on Today's ridge -> toggles habit & updates inspector card
    fireEvent.click(screen.getByRole('button', { name: /Uncheck habit Morning Walk/i }));
    expect(onToggleHabit).toHaveBeenCalledWith(data.habits[0]);
    expect(world.textContent).toContain("TODAY'S RIDGE STEP");

    // Core unlinked habit is NOT on Today's ridge
    expect(screen.queryByRole('button', { name: /Complete habit Hydrate/i })).toBeNull();

    // NEXT STEP while focused on Launch Studio v2 opens its linked task
    fireEvent.click(screen.getByRole('button', { name: /NEXT STEP/i }));
    expect(onEditTask).toHaveBeenCalledWith('t2');

    // Tap secondary peak -> focus switches to Write Essays, peaks DO NOT move!
    fireEvent.click(leftBtnBefore);
    expect(screen.getByRole('heading', { name: /Write Essays/i })).toBeTruthy();
    const mainBtnAfter = screen.getByRole('button', { name: /Focus summit goal: Launch Studio v2/i });
    const leftBtnAfter = screen.getByRole('button', { name: /Open summit goal: Write Essays/i });
    expect(mainBtnAfter.style.left).toBe(mainPosBefore);
    expect(leftBtnAfter.style.left).toBe(leftPosBefore);

    // Strict per-goal scoping: Write Essays has no linked tasks so it must NOT leak Launch Studio v2's task
    const nextBarAfterSwitch = screen.getByRole('button', { name: /NEXT STEP/i });
    expect(nextBarAfterSwitch.textContent).toContain('Add next step for Write Essays');
    fireEvent.click(nextBarAfterSwitch);
    expect(onAddTask).toHaveBeenCalledTimes(1);

    // Tapping the already-focused peak opens the goal editor
    fireEvent.click(leftBtnAfter);
    expect(onEditGoal).toHaveBeenCalledWith('g-second');

    // Duplicate Open Mind Architecture button removed from Today's focus queue header
    expect(screen.queryByRole('button', { name: /Open Mind Architecture/i })).toBeNull();
  });

  it('moves the hiker forward only for linked habits and hides pace marker when goal has no deadline', () => {
    const today = '2026-12-23';
    const baseData: AppData = {
      schemaVersion: 3,
      lifeAreas: [],
      goals: [
        {
          id: 'g1',
          lifeAreaId: '',
          title: 'Build Momentum',
          outcome: 'Stay consistent',
          targetDate: '2027-01-22',
          status: 'active',
          createdAt: '2026-12-23T00:00:00.000Z',
        },
      ],
      projects: [],
      tasks: [],
      habits: [
        { id: 'h1', name: 'Read', frequency: 'daily', active: true, goalId: 'g1', createdAt: '2026-12-23T00:00:00.000Z' },
        { id: 'h2', name: 'Walk', frequency: 'daily', active: true, goalId: 'g1', createdAt: '2026-12-23T00:00:00.000Z' },
        { id: 'h-core', name: 'Core Stretch', frequency: 'daily', active: true, goalId: null, createdAt: '2026-12-23T00:00:00.000Z' },
      ],
      habitLogs: [],
      dailyPlans: [],
      dailyReviews: [],
    };

    const renderView = (goalTargetDate: string, habitLogs: AppData['habitLogs']) => (
      <TodayView
        data={{
          ...baseData,
          goals: [{ ...baseData.goals[0], targetDate: goalTargetDate }],
          habitLogs,
        }}
        today={today}
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={baseData.habits}
        completedHabitIds={new Set(habitLogs.map(log => log.habitId))}
        skippedHabitIds={new Set()}
        doneHabits={habitLogs.length}
        scheduledHabitsCount={3}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={() => {}}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={() => {}}
        onEditTask={() => {}}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onEditGoal={() => {}}
        onAddGoal={() => {}}
      />
    );

    const { rerender } = render(renderView('2027-01-22', []));
    const pos0 = Number.parseFloat(screen.getByLabelText(/Current position:/i).getAttribute('data-position')!);
    expect(pos0).toBe(0);

    // Core unlinked habit does NOT move the hiker
    rerender(renderView('2027-01-22', [{ id: 'lc', habitId: 'h-core', date: today, status: 'done' }]));
    expect(Number.parseFloat(screen.getByLabelText(/Current position:/i).getAttribute('data-position')!)).toBe(0);

    // Linked habits move the hiker forward
    rerender(renderView('2027-01-22', [{ id: 'l1', habitId: 'h1', date: today, status: 'done' }]));
    const pos1 = Number.parseFloat(screen.getByLabelText(/Current position:/i).getAttribute('data-position')!);
    expect(pos1).toBeGreaterThan(pos0);

    rerender(
      renderView('2027-01-22', [
        { id: 'l1', habitId: 'h1', date: today, status: 'done' },
        { id: 'l2', habitId: 'h2', date: today, status: 'done' },
      ]),
    );
    const pos2 = Number.parseFloat(screen.getByLabelText(/Current position:/i).getAttribute('data-position')!);
    expect(pos2).toBeGreaterThan(pos1);

    // Without deadline: pace marker hidden and habit-only hiker stays at base camp
    rerender(
      renderView('', [
        { id: 'l1', habitId: 'h1', date: today, status: 'done' },
        { id: 'l2', habitId: 'h2', date: today, status: 'done' },
      ]),
    );
    expect(screen.queryByLabelText(/Pace marker at/i)).toBeNull();
    expect(Number.parseFloat(screen.getByLabelText(/Current position:/i).getAttribute('data-position')!)).toBe(0);
  });

  it('shows +1 more indicator when more than three active goals exist', () => {
    const today = '2026-12-23';
    const data: AppData = {
      ...emptyAppData(),
      goals: ['Alpha', 'Beta', 'Gamma', 'Delta'].map((title, idx) => ({
        id: `g-${idx}`,
        lifeAreaId: '',
        title,
        outcome: '',
        targetDate: `2027-0${idx + 1}-15`,
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
      })),
    };

    render(
      <TodayView
        data={data}
        today={today}
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={[]}
        completedHabitIds={new Set()}
        skippedHabitIds={new Set()}
        doneHabits={0}
        scheduledHabitsCount={0}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={() => {}}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={() => {}}
        onEditTask={() => {}}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onEditGoal={() => {}}
        onAddGoal={() => {}}
      />,
    );

    const world = screen.getByLabelText('Your journey');
    expect(world.textContent).toContain('3 SUMMITS VISIBLE');
    expect(world.textContent).toContain('+1 more');
  });

  it('supports user-defined Ultimate Goal horizon with zero hardcoded personal goals', () => {
    const today = '2026-12-23';
    const onOpenUltimateGoal = vi.fn();
    const baseData: AppData = {
      ...emptyAppData(),
      goals: [
        {
          id: 'g1',
          lifeAreaId: null,
          title: 'Build Craft',
          outcome: 'Ship consistently',
          targetDate: '2027-02-01',
          ultimateLink: 'Supports long-term independence',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'g-done',
          lifeAreaId: null,
          title: 'Complete First Course',
          outcome: 'Foundations mastered',
          targetDate: '2026-12-10',
          status: 'completed',
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    };

    const { rerender } = render(
      <TodayView
        data={baseData}
        today={today}
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={[]}
        completedHabitIds={new Set()}
        skippedHabitIds={new Set()}
        doneHabits={0}
        scheduledHabitsCount={0}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={() => {}}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={() => {}}
        onEditTask={() => {}}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onEditGoal={() => {}}
        onAddGoal={() => {}}
        onOpenUltimateGoal={onOpenUltimateGoal}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Set your Ultimate Goal/i }));
    fireEvent.click(screen.getByRole('button', { name: /Set Ultimate Goal horizon/i }));
    expect(onOpenUltimateGoal).toHaveBeenCalledTimes(2);

    const sanitized = sanitizeAppData({
      ...baseData,
      ultimateGoal: {
        statement: 'Live with integrity and creative autonomy',
        pillars: ['Craft', 'Family', 'Health'],
        updatedAt: '2026-12-23T08:00:00.000Z',
      },
    });
    expect(sanitized.ultimateGoal?.pillars).toEqual(['Craft', 'Family', 'Health']);
    expect(sanitized.goals[0].ultimateLink).toBe('Supports long-term independence');

    rerender(
      <TodayView
        data={sanitized}
        today={today}
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={[]}
        completedHabitIds={new Set()}
        skippedHabitIds={new Set()}
        doneHabits={0}
        scheduledHabitsCount={0}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={() => {}}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={() => {}}
        onEditTask={() => {}}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onEditGoal={() => {}}
        onAddGoal={() => {}}
        onOpenUltimateGoal={onOpenUltimateGoal}
      />,
    );

    const world = screen.getByLabelText('Your journey');
    expect(world.textContent).toContain('Craft · Family · Health');

    const onSave = vi.fn();
    render(
      <UltimateGoalModal
        ultimateGoal={sanitized.ultimateGoal}
        goals={sanitized.goals}
        onClose={() => {}}
        onSave={onSave}
        onEditGoal={() => {}}
        onAddGoal={() => {}}
      />,
    );
    expect(screen.getAllByText('Live with integrity and creative autonomy').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Supports long-term independence')).toBeTruthy();
    expect(screen.getByText('Complete First Course')).toBeTruthy();
  });

  it('orders Next step by overdue first, then due today, then priority, then due date within the focused goal', () => {
    const today = '2026-12-23';
    const data: AppData = {
      schemaVersion: 3,
      lifeAreas: [],
      goals: [
        {
          id: 'g-focus',
          lifeAreaId: null,
          title: 'Main Goal',
          outcome: 'Ship cleanly',
          targetDate: '2027-01-31',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'g-other',
          lifeAreaId: null,
          title: 'Other Goal',
          outcome: 'Later',
          targetDate: '2027-02-28',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      projects: [
        {
          id: 'p-focus',
          goalId: 'g-focus',
          title: 'Focus Project',
          description: '',
          dueDate: '',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'p-other',
          goalId: 'g-other',
          title: 'Other Project',
          description: '',
          dueDate: '',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      tasks: [
        // Unrelated goal has a very overdue high-priority task — must NEVER leak
        {
          id: 't-other-overdue',
          projectId: 'p-other',
          title: 'Other goal urgent',
          dueDate: '2026-12-01',
          priority: 'high',
          status: 'todo',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: null,
        },
        // Focused goal tasks across buckets
        {
          id: 't-today-high',
          projectId: 'p-focus',
          title: 'Due today high',
          dueDate: today,
          priority: 'high',
          status: 'todo',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: null,
        },
        {
          id: 't-overdue-low',
          projectId: 'p-focus',
          title: 'Overdue low',
          dueDate: '2026-12-20',
          priority: 'low',
          status: 'todo',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: null,
        },
        {
          id: 't-overdue-high-later',
          projectId: 'p-focus',
          title: 'Overdue high later',
          dueDate: '2026-12-22',
          priority: 'high',
          status: 'todo',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: null,
        },
        {
          id: 't-overdue-high-earlier',
          projectId: 'p-focus',
          title: 'Overdue high earlier',
          dueDate: '2026-12-19',
          priority: 'high',
          status: 'todo',
          createdAt: '2026-12-01T00:00:00.000Z',
          completedAt: null,
        },
      ],
      habits: [],
      habitLogs: [],
      dailyPlans: [],
      dailyReviews: [],
    };

    const onEditTask = vi.fn();
    render(
      <TodayView
        data={data}
        today={today}
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={[]}
        completedHabitIds={new Set()}
        skippedHabitIds={new Set()}
        doneHabits={0}
        scheduledHabitsCount={0}
        priorityTasks={[]}
        priorityIds={[]}
        showOnboarding={false}
        onDismissOnboarding={() => {}}
        onApplyTemplate={() => {}}
        onToggleHabit={() => {}}
        onToggleSkipHabit={() => {}}
        onToggleTask={() => {}}
        onRestoreTask={() => {}}
        onMoveToToday={() => {}}
        onPriorities={() => {}}
        onAddTask={() => {}}
        onEditTask={onEditTask}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onEditGoal={() => {}}
        onAddGoal={() => {}}
      />,
    );

    const nextBtn = screen.getByRole('button', { name: /NEXT STEP/i });
    expect(nextBtn.textContent).toContain('Overdue high earlier');
    fireEvent.click(nextBtn);
    expect(onEditTask).toHaveBeenCalledWith('t-overdue-high-earlier');
  });
});
