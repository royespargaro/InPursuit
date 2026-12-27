// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsModal } from '../components/SettingsModal';
import { HabitContext } from '../context/HabitContext';
import { LanguageProvider } from '../context/LanguageContext';
import { DEFAULT_FREE_ENTITLEMENT, resolveEffectiveEntitlement } from '../services/entitlementService';
import { formatPlanPrice, FOUNDER_LIFETIME_MAX_PURCHASES, PLAN_CATALOG } from '../services/planCatalog';
import { createDefaultData } from '../services/appStore';
import type { EffectiveEntitlement } from '../types';
import { SystemView } from '../views/SystemView';

function renderWithEntitlement(entitlement: EffectiveEntitlement, ui: React.ReactNode) {
  const ctxValue = {
    data: createDefaultData(),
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
    entitlement,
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

describe('Consistent global USD plan pricing & entitlement display across UI', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('displays canonical USD catalogue pricing in SettingsModal without legacy IDR prices', () => {
    renderWithEntitlement(
      DEFAULT_FREE_ENTITLEMENT,
      <SettingsModal onClose={vi.fn()} onOpenSignIn={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /view proposed pro plans/i }));

    const text = document.body.textContent ?? '';
    expect(text).toContain(`${PLAN_CATALOG.free.name} (${formatPlanPrice('free')})`);
    expect(text).toContain(`${PLAN_CATALOG.pro_monthly.name} (${formatPlanPrice('pro_monthly')})`);
    expect(text).toContain(`${PLAN_CATALOG.pro_annual.name} (${formatPlanPrice('pro_annual')})`);
    expect(text).toContain(
      `${PLAN_CATALOG.founder_lifetime.name} (${formatPlanPrice('founder_lifetime')}, limited to ${FOUNDER_LIFETIME_MAX_PURCHASES} purchases)`,
    );
    expect(text).not.toContain('Rp0');
    expect(text).not.toContain('29.000');
    expect(text).not.toContain('249.000');
  });

  it('displays canonical USD catalogue pricing consistently in Bahasa Indonesia', () => {
    renderWithEntitlement(
      DEFAULT_FREE_ENTITLEMENT,
      <SettingsModal onClose={vi.fn()} onOpenSignIn={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /bahasa indonesia/i }));
    fireEvent.click(screen.getByRole('button', { name: /lihat rencana paket pro/i }));

    const text = document.body.textContent ?? '';
    expect(text).toContain(`${PLAN_CATALOG.free.name} (${formatPlanPrice('free', { language: 'id' })})`);
    expect(text).toContain(`${PLAN_CATALOG.pro_monthly.name} (${formatPlanPrice('pro_monthly', { language: 'id' })})`);
    expect(text).toContain(`${PLAN_CATALOG.pro_annual.name} (${formatPlanPrice('pro_annual', { language: 'id' })})`);
    expect(text).toContain(
      `${PLAN_CATALOG.founder_lifetime.name} (${formatPlanPrice('founder_lifetime', { language: 'id' })}, terbatas ${FOUNDER_LIFETIME_MAX_PURCHASES} pembelian)`,
    );
    expect(text).not.toContain('Rp0');
    expect(text).not.toContain('29.000');
    expect(text).not.toContain('249.000');
  });

  it('renders Lifetime Founder distinctly from Free and expiring Pro across SettingsModal and SystemView', () => {
    const founder = resolveEffectiveEntitlement({
      tier: 'pro',
      status: 'active',
      planId: 'founder_lifetime',
      billingType: 'one_time',
      source: 'manual_payment',
      isLifetime: true,
      expiresAt: null,
      updatedBy: 'admin-1',
    });

    renderWithEntitlement(
      founder,
      <>
        <SettingsModal onClose={vi.fn()} onOpenSignIn={vi.fn()} />
        <SystemView
          onOpenSettings={vi.fn()}
          onExportBackup={vi.fn()}
          onRestoreBackup={vi.fn()}
          onOpenImportPlan={vi.fn()}
          onOpenMind={vi.fn()}
        />
      </>,
    );

    expect(screen.getByText('FOUNDER')).toBeTruthy();
    expect(screen.getByText(/Lifetime access \(no expiry\)/i)).toBeTruthy();
    expect(screen.getByText(/Lifetime access · no expiry/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /view proposed pro plans/i })).toBeNull();
  });

  it('renders active expiring Pro with consistent ISO date in SettingsModal and SystemView', () => {
    const annual = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'pro_annual',
        billingType: 'recurring',
        source: 'admin_grant',
        expiresAt: '2027-11-14T00:00:00.000Z',
        updatedBy: 'admin-1',
      },
      Date.parse('2026-12-25T00:00:00.000Z'),
    );

    renderWithEntitlement(
      annual,
      <>
        <SettingsModal onClose={vi.fn()} onOpenSignIn={vi.fn()} />
        <SystemView
          onOpenSettings={vi.fn()}
          onExportBackup={vi.fn()}
          onRestoreBackup={vi.fn()}
          onOpenImportPlan={vi.fn()}
          onOpenMind={vi.fn()}
        />
      </>,
    );

    expect(screen.getByText('Pro')).toBeTruthy();
    expect(screen.getAllByText(/active until 2027-11-14/i).length).toBe(2);
  });

  it('renders expired Pro with past-tense ISO expired date in SettingsModal', () => {
    const expired = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'pro_monthly',
        billingType: 'recurring',
        source: 'manual_payment',
        expiresAt: '2026-12-14T00:00:00.000Z',
        updatedBy: 'admin-1',
      },
      Date.parse('2026-12-25T00:00:00.000Z'),
    );

    renderWithEntitlement(
      expired,
      <SettingsModal onClose={vi.fn()} onOpenSignIn={vi.fn()} />,
    );

    expect(screen.getByText(/expired 2026-12-14/i)).toBeTruthy();
    expect(screen.queryByText(/expires 2026-12-14/i)).toBeNull();
  });
});
