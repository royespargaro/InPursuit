// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TodayView } from '../views/TodayView';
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

  it('makes summit goal, project milestones, habit orbs, next step, and daily rhythm drawer interactive with real data', () => {
    const today = '2026-12-23';
    const data: AppData = {
      schemaVersion: 3,
      lifeAreas: [{ id: 'a1', name: 'Craft', description: '', createdAt: '2026-12-01T00:00:00.000Z' }],
      goals: [
        {
          id: 'g-primary',
          lifeAreaId: 'a1',
          title: 'Launch Studio v2',
          outcome: 'Public release',
          targetDate: '2027-01-15',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'g-second',
          lifeAreaId: 'a1',
          title: 'Write Essays',
          outcome: 'Publish 4 pieces',
          targetDate: '2027-03-01',
          status: 'active',
          createdAt: '2026-12-02T00:00:00.000Z',
        },
      ],
      projects: [
        {
          id: 'p1',
          goalId: 'g-primary',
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
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      habitLogs: [{ id: 'l1', habitId: 'h1', date: today, status: 'done' }],
      dailyPlans: [],
      dailyReviews: [{ date: today, wins: 'Shipped new hero', blockers: '', notes: '', energy: 4 }],
    };

    const onEditGoal = vi.fn();
    const onOpenProjects = vi.fn();
    const onToggleHabit = vi.fn();
    const onEditTask = vi.fn();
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
        scheduledHabitsCount={1}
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
        onAddTask={() => {}}
        onEditTask={onEditTask}
        onReview={() => {}}
        onOpenGoals={() => {}}
        onOpenProjects={onOpenProjects}
        onEditGoal={onEditGoal}
        onAddGoal={() => {}}
        onOpenMindArchitecture={onOpenMindArchitecture}
      />,
    );

    const world = screen.getByLabelText('Your journey');
    expect(world.textContent).toContain('Launch Studio v2');
    expect(world.textContent).toContain('23 DAYS LEFT');
    expect(world.textContent).toContain('23D DISTANCE');
    expect(world.textContent).toContain('50%');
    expect(world.textContent).toContain('Core Onboarding');
    expect(world.textContent).toContain('50% complete');
    expect(world.textContent).toContain('Test mobile layout');
    expect(world.textContent).toContain('01/01');

    // Clicking the summit goal card opens the goal editor
    fireEvent.click(screen.getByRole('button', { name: /Open summit goal: Launch Studio v2/i }));
    expect(onEditGoal).toHaveBeenCalledWith('g-primary');

    // Clicking the project milestone opens projects
    fireEvent.click(screen.getByRole('button', { name: /Open project Core Onboarding, 50% complete/i }));
    expect(onOpenProjects).toHaveBeenCalledTimes(1);

    // Clicking the habit orb on the mountain toggles the habit
    fireEvent.click(screen.getByRole('button', { name: /Uncheck habit Morning Walk/i }));
    expect(onToggleHabit).toHaveBeenCalledWith(data.habits[0]);

    // Clicking the NEXT STEP bar opens the task editor
    fireEvent.click(screen.getByRole('button', { name: /NEXT STEP/i }));
    expect(onEditTask).toHaveBeenCalledWith('t2');

    // Expanding Daily Rhythm reveals scheduled habits drawer
    fireEvent.click(screen.getByRole('button', { name: /DAILY RHYTHM/i }));
    expect(screen.getByRole('group', { name: /Today scheduled habits/i }).textContent).toContain('Morning Walk');

    // Mind Architecture link remains discoverable
    fireEvent.click(screen.getByRole('button', { name: /Open Mind Architecture/i }));
    expect(onOpenMindArchitecture).toHaveBeenCalledTimes(1);
  });

  it('moves the hiker forward every time a scheduled habit is checked', () => {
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
        { id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: '2026-12-01T00:00:00.000Z' },
        { id: 'h2', name: 'Walk', frequency: 'daily', active: true, createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      habitLogs: [],
      dailyPlans: [],
      dailyReviews: [],
    };

    const renderView = (habitLogs: AppData['habitLogs'], doneCount: number) => (
      <TodayView
        data={{ ...baseData, habitLogs }}
        today={today}
        todayTasks={[]}
        overdueTasks={[]}
        activeHabits={baseData.habits}
        completedHabitIds={new Set(habitLogs.map(log => log.habitId))}
        skippedHabitIds={new Set()}
        doneHabits={doneCount}
        scheduledHabitsCount={2}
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

    const { rerender } = render(renderView([], 0));
    const hiker0 = screen.getByLabelText(/Current position:/i);
    const left0 = Number.parseFloat(hiker0.style.left);
    const top0 = Number.parseFloat(hiker0.style.top);
    expect(hiker0.getAttribute('data-step-count')).toBe('0');

    // Check first habit -> hiker moves forward uphill
    rerender(renderView([{ id: 'l1', habitId: 'h1', date: today, status: 'done' }], 1));
    const hiker1 = screen.getByLabelText(/Current position:/i);
    const left1 = Number.parseFloat(hiker1.style.left);
    const top1 = Number.parseFloat(hiker1.style.top);
    expect(hiker1.getAttribute('data-step-count')).toBe('1');
    expect(left1).toBeGreaterThan(left0);
    expect(top1).toBeLessThan(top0);

    // Check second habit -> hiker advances to the summit
    rerender(
      renderView(
        [
          { id: 'l1', habitId: 'h1', date: today, status: 'done' },
          { id: 'l2', habitId: 'h2', date: today, status: 'done' },
        ],
        2,
      ),
    );
    const hiker2 = screen.getByLabelText(/Current position:/i);
    const left2 = Number.parseFloat(hiker2.style.left);
    const top2 = Number.parseFloat(hiker2.style.top);
    expect(hiker2.getAttribute('data-step-count')).toBe('2');
    expect(left2).toBeGreaterThan(left1);
    expect(top2).toBeLessThan(top1);
  });
});
