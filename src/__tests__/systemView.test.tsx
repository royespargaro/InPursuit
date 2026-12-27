// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HabitContext } from '../context/HabitContext';
import { LanguageProvider } from '../context/LanguageContext';
import { DEFAULT_FREE_ENTITLEMENT } from '../services/entitlementService';
import type { AppData } from '../types';
import { ReviewView } from '../views/ReviewView';
import { SystemView } from '../views/SystemView';

const sampleData: AppData = {
  schemaVersion: 3,
  lifeAreas: [{ id: 'la-1', name: 'Craft', description: '', createdAt: '2026-11-01T00:00:00.000Z' }],
  goals: [
    {
      id: 'g-1',
      lifeAreaId: 'la-1',
      title: 'Ship reliable Personal OS',
      outcome: 'Daily execution clarity',
      targetDate: '',
      status: 'active',
      createdAt: '2026-11-01T00:00:00.000Z',
    },
  ],
  projects: [],
  tasks: [],
  habits: [],
  habitLogs: [],
  dailyPlans: [],
  dailyReviews: [],
};

function renderWithProviders(ui: React.ReactNode) {
  const ctxValue = {
    data: sampleData,
    updateData: vi.fn(),
    saveData: vi.fn(),
    user: null,
    authReady: true,
    syncStatus: 'local' as const,
    syncError: '',
    syncErrorKind: 'none' as const,
    lastSyncedAt: null,
    pendingSync: false,
    pendingChangesCount: 0,
    conflict: null,
    entitlement: DEFAULT_FREE_ENTITLEMENT,
    deletionPhase: 'idle' as const,
    incompatibleSchema: null,
    exportRecoveryBackup: vi.fn(async () => {}),
    accountNotice: '',
    clearAccountNotice: vi.fn(),
    resolveConflict: vi.fn(async () => {}),
    retrySync: vi.fn(async () => {}),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    resetWorkspaceData: vi.fn(async () => {}),
    deleteAccount: vi.fn(async () => {}),
    storageNotice: '',
    authNotice: '',
  };

  return render(
    <LanguageProvider>
      <HabitContext.Provider value={ctxValue}>{ui}</HabitContext.Provider>
    </LanguageProvider>,
  );
}

describe('SystemView & ReviewView integration', () => {
  afterEach(() => {
    cleanup();
  });

  it('links from ReviewView to System instead of duplicating PersonalOSStudio inline', () => {
    const onOpenSystem = vi.fn();
    renderWithProviders(
      <ReviewView
        data={sampleData}
        today="2026-11-18"
        onWrite={vi.fn()}
        onDeleteReview={vi.fn()}
        onOpenSystem={onOpenSystem}
      />,
    );

    const openSystemBtn = screen.getByRole('button', { name: /open system/i });
    fireEvent.click(openSystemBtn);
    expect(onOpenSystem).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /direction/i })).toBeNull();
  });

  it('renders workspace overview, quick actions, and PersonalOSStudio inside SystemView', () => {
    const onOpenSettings = vi.fn();
    const onExportBackup = vi.fn();
    const onRestoreBackup = vi.fn();
    const onOpenImportPlan = vi.fn();
    const onOpenMind = vi.fn();

    renderWithProviders(
      <SystemView
        onOpenSettings={onOpenSettings}
        onExportBackup={onExportBackup}
        onRestoreBackup={onRestoreBackup}
        onOpenImportPlan={onOpenImportPlan}
        onOpenMind={onOpenMind}
      />,
    );

    expect(screen.getByText('Local only')).toBeTruthy();
    expect(screen.getByText('Free')).toBeTruthy();
    expect(screen.getByText('v3')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Direction$/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /account & settings/i }));
    fireEvent.click(screen.getByRole('button', { name: /export backup/i }));
    fireEvent.click(screen.getByRole('button', { name: /restore backup/i }));
    fireEvent.click(screen.getByRole('button', { name: /import plan/i }));
    fireEvent.click(screen.getByRole('button', { name: /open mind architecture/i }));

    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onExportBackup).toHaveBeenCalledTimes(1);
    expect(onRestoreBackup).toHaveBeenCalledTimes(1);
    expect(onOpenImportPlan).toHaveBeenCalledTimes(1);
    expect(onOpenMind).toHaveBeenCalledTimes(1);
  });
});
