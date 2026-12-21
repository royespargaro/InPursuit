// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
afterEach(cleanup);
import { EditorModal } from '../components/EditorModal';
import { LifeAreasModal } from '../components/LifeAreasModal';
import { LanguageProvider } from '../context/LanguageContext';
import { HabitContext } from '../context/HabitContext';
import { PersonalOSStudio } from '../views/PersonalOSStudio';
import { createDefaultData, sanitizeAppData, WORKSPACE_LIMITS } from '../services/appStore';
import { applyImportedPlanToWorkspace } from '../utils/planImportMerge';
import {
  createDefaultMindWorkspaceRecord,
  MAX_FIRESTORE_MIND_BYTES,
  prepareFirestoreMindPayload,
} from '../modules/mind-architecture/services/mindStore';
import { createEmptyMindDataset } from '../modules/mind-architecture/services/mindBuilder';
import { MindEditorModal } from '../modules/mind-architecture/components/MindEditorModal';
import { indexDataset } from '../modules/mind-architecture/utils/dataset';
import type { AppData, Extraction, Goal, Habit, Task } from '../types';

function makeBaseData(): AppData {
  return {
    ...createDefaultData(),
    goals: [
      {
        id: 'g1',
        lifeAreaId: null,
        title: 'Goal 1',
        outcome: 'Outcome',
        targetDate: '2026-12-31',
        status: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
        successCriteria: [{ id: 'sc-1', text: 'Ship v1', done: true }],
      },
    ],
    projects: [
      {
        id: 'p1',
        goalId: 'g1',
        title: 'Phase 1',
        description: '',
        startDate: '2026-11-10',
        dueDate: '2026-11-20',
        status: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    tasks: [
      {
        id: 't1',
        projectId: 'p1',
        title: 'Task 1',
        dueDate: '2026-11-15',
        priority: 'medium',
        status: 'todo',
        targetQuantity: 10,
        completedQuantity: 4,
        createdAt: '2026-01-01T00:00:00.000Z',
        completedAt: null,
      },
    ],
    habits: [
      {
        id: 'h1',
        name: 'Run',
        frequency: 'daily',
        cadence: 'specific_days',
        days: ['mon', 'wed'],
        active: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  };
}

describe('data input & sync regression fixes', () => {
  it('sanitizes malformed dates, NaN numbers, half-empty timeBlocks, and keeps newest PersonalOS items', () => {
    const raw = createDefaultData();
    raw.goals.push({
      id: 'g-bad',
      lifeAreaId: null,
      title: 'G',
      outcome: '',
      targetDate: 'not-a-date',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    raw.projects.push({
      id: 'p-bad',
      goalId: 'g-bad',
      title: 'P',
      description: '',
      startDate: 'invalid',
      dueDate: '99/99/2026',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    raw.tasks.push({
      id: 't-bad',
      projectId: 'p-bad',
      title: 'T',
      dueDate: 'next friday',
      priority: 'low',
      status: 'todo',
      createdAt: '2026-01-01T00:00:00.000Z',
      completedAt: null,
    });
    raw.habits.push({
      id: 'h-bad',
      name: 'H',
      frequency: 'daily',
      active: true,
      timeBlock: { start: '07:00', end: '' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    raw.dailyReviews.push({
      date: '2026-11-15',
      wins: 'Progress',
      blockers: '',
      notes: '',
      energy: Number.NaN,
    });
    raw.personalOS = {
      principles: Array.from({ length: 205 }, (_, i) => ({
        id: `pr-${i}`,
        title: `Title ${i}`,
        statement: `Statement ${i}`,
        reason: '',
        behaviors: '',
        contradictions: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })),
      decisions: [
        {
          id: 'd1',
          title: 'D',
          context: '',
          options: '',
          choice: 'Yes',
          assumptions: '',
          prediction: '',
          reviewAt: 'bad-date',
          outcome: '',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      claims: [
        {
          id: 'c1',
          claim: 'Claim',
          domain: 'Test',
          source: 'Self-reported',
          evidence: '',
          confidence: Number.NaN,
          status: 'provisional',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      reflections: [
        {
          id: 'r1',
          date: 'bad',
          prompt: 'Q',
          answer: 'A',
          interpretation: '',
          interpretationStatus: 'hypothesis',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      capacity: {
        dailyMinutes: Number.NaN,
        focusMinutes: Number.NaN,
        taskEstimates: {},
      },
    };

    const clean = sanitizeAppData(raw);
    expect(clean.goals.find(g => g.id === 'g-bad')?.targetDate).toBe('');
    expect(clean.projects.find(p => p.id === 'p-bad')?.dueDate).toBe('');
    expect(clean.projects.find(p => p.id === 'p-bad')?.startDate).toBeUndefined();
    expect(clean.tasks.find(t => t.id === 't-bad')?.dueDate).toBe('');
    expect(clean.habits.find(h => h.id === 'h-bad')?.timeBlock).toBeUndefined();
    expect(clean.dailyReviews[0].energy).toBe(3);
    expect(clean.personalOS?.principles).toHaveLength(200);
    expect(clean.personalOS?.principles[0].id).toBe('pr-0');
    expect(clean.personalOS?.decisions[0].reviewAt).toBe('');
    expect(clean.personalOS?.claims[0].confidence).toBe(0);
    expect(clean.personalOS?.reflections[0].date).toBe('');
    expect(clean.personalOS?.capacity.dailyMinutes).toBe(360);
    expect(clean.personalOS?.capacity.focusMinutes).toBe(90);
  });

  it('sanitizes malformed dates, quantities, and half-empty time_block in applyImportedPlanToWorkspace', () => {
    const draft: Extraction = {
      goals: [{ title: 'A'.repeat(300), life_area: 'Health', source_quote: 'q' }],
      phases: [
        {
          title: 'Phase X',
          start: 'Hari 1',
          end: 'not-iso',
          theme: 'Build',
          source_quote: 'q',
        },
      ],
      habits: [
        {
          title: 'Stretch',
          cadence: 'daily',
          target_count: 5,
          days: ['mon'],
          time_block: { start: '07:00', end: '' },
          source_quote: 'q',
        },
      ],
      tasks: [
        {
          title: 'Write',
          due: 'tomorrow',
          priority: 'high',
          target_quantity: 0,
          source_quote: 'q',
        },
      ],
      success_criteria: [],
      principles: [],
      clarifications: [],
    };

    const { nextData } = applyImportedPlanToWorkspace(createDefaultData(), draft, {
      today: '2026-11-15',
      importId: 'imp-1',
    });

    expect(nextData.goals[0].title).toHaveLength(240);
    expect(nextData.projects[0].startDate).toBeUndefined();
    expect(nextData.projects[0].dueDate).toBe('');
    expect(nextData.habits[0].targetCount).toBeUndefined();
    expect(nextData.habits[0].days).toBeUndefined();
    expect(nextData.habits[0].timeBlock).toBeUndefined();
    expect(nextData.tasks[0].dueDate).toBe('');
    expect(nextData.tasks[0].targetQuantity).toBeUndefined();
  });

  it('checks UTF-8 byte length in prepareFirestoreMindPayload for multi-byte content', () => {
    const record = createDefaultMindWorkspaceRecord('Tester', false);
    record.profile.mode = 'custom';
    const dataset = createEmptyMindDataset('custom-1.0');
    // Each emoji is 2 UTF-16 code units but 4 UTF-8 bytes
    const heavyDesc = '🧠'.repeat(700); // 1400 UTF-16 units, 2800 UTF-8 bytes
    for (let i = 0; i < 290; i += 1) {
      dataset.nodes.push({
        id: `n-${i}`,
        title: `Node ${i}`,
        type: 'Concept',
        domains: ['Test'],
        level: 3,
        engagement: 'explored',
        lifecycle: null,
        lifecycle_basis: 'user_authored',
        description: heavyDesc,
        source_ids: [],
        evidence_classes: ['E2_user_summary'],
        confidence: 'high',
        mentions: 1,
        aliases: [],
        evidence_grade: 'Q2',
        first_observed_at: null,
        last_observed_at: null,
        observation_ids: [],
        question_ids: [],
      });
    }
    record.customDataset = dataset;

    const encoded = JSON.stringify(record);
    expect(encoded.length).toBeLessThan(MAX_FIRESTORE_MIND_BYTES);
    expect(new TextEncoder().encode(encoded).length).toBeGreaterThan(MAX_FIRESTORE_MIND_BYTES);
    expect(() => prepareFirestoreMindPayload(record)).toThrow(/cloud sync limit/i);
  });

  it('gives duplicate goal successCriteria distinct IDs and handles inline + Area Enter cleanly in EditorModal', () => {
    const onSave = vi.fn();
    const onCreateLifeArea = vi.fn(() => 'area-new');

    render(
      <LanguageProvider>
        <EditorModal
          kind="goal"
          id="g1"
          reviewDate="2026-11-15"
          today="2026-11-15"
          data={makeBaseData()}
          activeProjectCount={1}
          newTaskProjectId={null}
          onClose={vi.fn()}
          onCreateLifeArea={onCreateLifeArea}
          onDeleteItem={vi.fn()}
          onSave={onSave}
        />
      </LanguageProvider>,
    );

    // Inline + Area Enter key must add area, not submit parent Goal form
    fireEvent.click(screen.getByRole('button', { name: '+ Area' }));
    const areaInput = screen.getByPlaceholderText('New life area name');
    fireEvent.change(areaInput, { target: { value: 'Mindfulness' } });
    fireEvent.keyDown(areaInput, { key: 'Enter' });
    expect(onCreateLifeArea).toHaveBeenCalledWith('Mindfulness');
    expect(onSave).not.toHaveBeenCalled();

    // Duplicate criteria lines must receive distinct IDs
    const criteriaBox = screen.getByLabelText(/Success criteria/i);
    fireEvent.change(criteriaBox, { target: { value: 'Ship v1\nShip v1' } });
    fireEvent.click(screen.getByRole('button', { name: /Save goal/i }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const savedGoal = onSave.mock.calls[0][1] as Goal;
    expect(savedGoal.successCriteria).toHaveLength(2);
    expect(savedGoal.successCriteria![0].id).not.toBe(savedGoal.successCriteria![1].id);
  });

  it('shows validation error on invalid task targetQuantity and supports specific_days habits and project date check', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <LanguageProvider>
        <EditorModal
          kind="task"
          id="t1"
          reviewDate="2026-11-15"
          today="2026-11-15"
          data={makeBaseData()}
          activeProjectCount={1}
          newTaskProjectId={null}
          onClose={vi.fn()}
          onCreateLifeArea={vi.fn(() => '')}
          onDeleteItem={vi.fn()}
          onSave={onSave}
        />
      </LanguageProvider>,
    );

    const qtyInput = screen.getByLabelText(/Target quantity/i);
    fireEvent.change(qtyInput, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Save task/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/at least 1/i);

    fireEvent.change(qtyInput, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /Save task/i }));
    expect((onSave.mock.calls[0][1] as Task).targetQuantity).toBe(12);

    onSave.mockClear();
    rerender(
      <LanguageProvider>
        <EditorModal
          key="project"
          kind="project"
          id="p1"
          reviewDate="2026-11-15"
          today="2026-11-15"
          data={makeBaseData()}
          activeProjectCount={1}
          newTaskProjectId={null}
          onClose={vi.fn()}
          onCreateLifeArea={vi.fn(() => '')}
          onDeleteItem={vi.fn()}
          onSave={onSave}
        />
      </LanguageProvider>,
    );
    fireEvent.change(screen.getByLabelText(/Due date/i), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByRole('button', { name: /Save project/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/earlier than the project start date/i);

    onSave.mockClear();
    rerender(
      <LanguageProvider>
        <EditorModal
          key="habit"
          kind="habit"
          id="h1"
          reviewDate="2026-11-15"
          today="2026-11-15"
          data={makeBaseData()}
          activeProjectCount={1}
          newTaskProjectId={null}
          onClose={vi.fn()}
          onCreateLifeArea={vi.fn(() => '')}
          onDeleteItem={vi.fn()}
          onSave={onSave}
        />
      </LanguageProvider>,
    );
    expect(screen.getByLabelText(/Schedule type/i)).toHaveValue('specific_days');
    fireEvent.click(screen.getByRole('button', { name: 'fri' }));
    fireEvent.click(screen.getByRole('button', { name: /Save habit/i }));
    const savedHabit = onSave.mock.calls[0][1] as Habit;
    expect(savedHabit.cadence).toBe('specific_days');
    expect(savedHabit.days).toEqual(['mon', 'wed', 'fri']);
    expect('targetCount' in savedHabit).toBe(false);
  });

  it('enforces max life area count and Enter-to-add in LifeAreasModal', () => {
    const onAddArea = vi.fn();
    const areas = Array.from({ length: WORKSPACE_LIMITS.lifeAreas }, (_, i) => ({
      id: `a-${i}`,
      name: `Area ${i}`,
      description: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    }));

    render(
      <LanguageProvider>
        <LifeAreasModal
          lifeAreas={areas}
          goals={[]}
          onClose={vi.fn()}
          onAddArea={onAddArea}
          onUpdateArea={vi.fn()}
          onRequestDeleteArea={vi.fn()}
        />
      </LanguageProvider>,
    );

    const input = screen.getByPlaceholderText(/Creativity, Family, Finance/i);
    fireEvent.change(input, { target: { value: 'Overflow' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAddArea).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/50/);
  });

  it('fixes PersonalOSStudio Indonesian locale, rapid consecutive updates, capacity validation, and empty behavior state', () => {
    window.localStorage.setItem('inpursuit.language.v1', 'id');
    let state: AppData = {
      ...createDefaultData(),
      habits: [],
      personalOS: {
        principles: [
          {
            id: 'pr-1',
            title: 'Focus',
            statement: 'Protect deep work.',
            reason: 'Quality matters.',
            behaviors: 'Block mornings.',
            contradictions: '',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        decisions: [],
        claims: [],
        reflections: [],
        capacity: { dailyMinutes: 360, focusMinutes: 90, taskEstimates: {} },
      },
    };
    const updateData = (updater: (current: AppData) => AppData) => {
      state = updater(state);
    };

    const habitCtx = {
      data: state,
      updateData,
      isSyncing: false,
      syncStatus: 'local' as const,
      syncError: null,
      lastSyncedAt: null,
      pendingSync: false,
      pendingConflict: null,
      incompatibleSchema: null,
      loadWarning: '',
      dismissLoadWarning: vi.fn(),
      retrySync: vi.fn(async () => undefined),
      resolveConflict: vi.fn(async () => undefined),
      replaceAllData: vi.fn(),
      resetWorkspace: vi.fn(),
      deleteAccountData: vi.fn(async () => ({ ok: true })),
    };

    render(
      <LanguageProvider>
        <HabitContext.Provider value={habitCtx as never}>
          <PersonalOSStudio />
        </HabitContext.Provider>
      </LanguageProvider>,
    );

    // Indonesian labels render properly (previously locale === 'id' was always false)
    expect(screen.getByRole('button', { name: 'Arah' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kapasitas' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Perilaku' })).toBeInTheDocument();

    // Two consecutive edits without re-render preserve BOTH changes (no stale closure overwrite)
    const titleInput = screen.getByDisplayValue('Focus');
    const statementBox = screen.getByLabelText(/Pernyataan prinsip/i);
    fireEvent.change(titleInput, { target: { value: 'Deep Focus' } });
    fireEvent.blur(titleInput);
    fireEvent.change(statementBox, { target: { value: 'Two hours daily.' } });
    fireEvent.blur(statementBox);
    expect(state.personalOS?.principles[0].title).toBe('Deep Focus');
    expect(state.personalOS?.principles[0].statement).toBe('Two hours daily.');

    // Invalid capacity input shows inline alert instead of silent coercion
    fireEvent.click(screen.getByRole('button', { name: 'Kapasitas' }));
    const capInput = screen.getByLabelText(/Menit kerja tersedia/i);
    fireEvent.change(capInput, { target: { value: '5' } });
    fireEvent.blur(capInput);
    expect(screen.getByRole('alert')).toHaveTextContent(/30–1440/);
    expect(state.personalOS?.capacity.dailyMinutes).toBe(360);

    // Empty behavior tab shows helpful message instead of blank list
    fireEvent.click(screen.getByRole('button', { name: 'Perilaku' }));
    expect(screen.getByText(/Belum ada kebiasaan aktif/i)).toBeInTheDocument();
    window.localStorage.removeItem('inpursuit.language.v1');
  });

  it('rejects blank workspace title in MindEditorModal', () => {
    const onUpdateProfile = vi.fn();
    const record = createDefaultMindWorkspaceRecord('Tester', false);
    const dataset = indexDataset(createEmptyMindDataset('custom-1.0'));

    render(
      <MindEditorModal
        isOpen
        initialTab="setup"
        profile={record.profile}
        dataset={dataset}
        canSeedFromGoals={false}
        onClose={vi.fn()}
        onUpdateProfile={onUpdateProfile}
        onSwitchToSample={vi.fn()}
        onStartBlank={vi.fn()}
        onCloneSample={vi.fn()}
        onSeedFromGoals={vi.fn()}
        onUpsertNode={vi.fn(() => 'n1')}
        onAddEdge={vi.fn()}
        onAddSource={vi.fn()}
        onImportBatch={vi.fn()}
        onImportJson={vi.fn(() => true)}
      />,
    );

    const titleInput = screen.getByPlaceholderText('My Mind Architecture');
    fireEvent.change(titleInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Identity/i }));
    expect(onUpdateProfile).not.toHaveBeenCalled();
    expect(screen.getByText(/Workspace title cannot be empty/i)).toBeInTheDocument();
  });
});
