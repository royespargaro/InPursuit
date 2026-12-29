import { useEffect, useRef, useState } from 'react';
import { LogOut } from 'lucide-react';
import { useHabits } from '../context/HabitContext';
import { useLanguage } from '../context/LanguageContext';
import { useModalFocus } from '../hooks/useModalFocus';
import {
  isEntitlementActivePro,
  isLifetimeFounder,
} from '../services/entitlementService';
import {
  cancelServerPaymentRequest,
  createServerPaymentRequest,
  generateIdempotencyKey,
  listMyPaymentRequests,
} from '../services/paymentClient';
import {
  formatPlanPrice,
  getOrderedPlans,
  PLAN_CATALOG,
} from '../services/planCatalog';
import type { PaymentRequestV2, PaymentRequestV2Status, PurchasablePlanId } from '../types';
import { getReadableAuthError } from '../utils/authErrors';
import { countWorkspaceRecords } from '../services/onboardingUtils';
import { User, X } from './Icon';
import { LegalModal } from './LegalModal';
import { GoogleCalendarSettings } from '../modules/calendar/components/GoogleCalendarSettings';
import './onboarding.css';

interface SettingsModalProps {
  onClose: () => void;
  onOpenSignIn: () => void;
  onExportBackup?: () => void;
  onRestoreBackup?: () => void;
  onShowOnboarding?: () => void;
  onRestartOnboarding?: () => void;
  onStartTour?: () => void;
}

export const SettingsModal = ({
  onClose,
  onOpenSignIn,
  onExportBackup,
  onRestoreBackup,
  onShowOnboarding,
  onRestartOnboarding,
  onStartTour,
}: SettingsModalProps) => {
  const { language, locale, setLanguage, l } = useLanguage();
  const {
    data,
    user,
    signIn,
    signOut,
    resetWorkspaceData,
    deleteAccount,
    syncStatus,
    syncError,
    syncErrorKind,
    lastSyncedAt,
    pendingSync,
    pendingChangesCount,
    retrySync,
    entitlement,
    deletionPhase,
    incompatibleSchema,
    exportRecoveryBackup,
  } = useHabits();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [failedPhotoUrl, setFailedPhotoUrl] = useState<string | null>(null);
  const [confirmPendingSignOut, setConfirmPendingSignOut] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetPhrase, setResetPhrase] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState('');
  const [legalDoc, setLegalDoc] = useState<'privacy' | 'terms' | null>(null);
  const [showPlanOverview, setShowPlanOverview] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<PurchasablePlanId>('pro_monthly');
  const [paymentRefInput, setPaymentRefInput] = useState('');
  const [paymentNoteInput, setPaymentNoteInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [paymentRequests, setPaymentRequests] = useState<PaymentRequestV2[]>([]);
  const [paymentInstructions, setPaymentInstructions] = useState<string | null>(null);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsBusy, setPaymentsBusy] = useState(false);
  const [paymentsError, setPaymentsError] = useState('');
  const [paymentsNotice, setPaymentsNotice] = useState('');

  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocus(modalRef, onClose, busy || paymentsBusy || legalDoc !== null);

  const avatarPhotoUrl = user?.photoURL && user.photoURL !== failedPhotoUrl ? user.photoURL : null;
  const activePro = isEntitlementActivePro(entitlement);
  const lifetimeFounder = isLifetimeFounder(entitlement);
  const orderedPlans = getOrderedPlans();
  const purchasablePlans = orderedPlans.filter(
    (plan): plan is (typeof orderedPlans)[number] & { id: PurchasablePlanId } => plan.id !== 'free',
  );
  const pendingForSelectedPlan = paymentRequests.some(
    item => item.planId === selectedPlanId && item.status === 'pending',
  );

  useEffect(() => {
    if (!showPlanOverview || !user || user.emailVerified === false || lifetimeFounder) {
      return;
    }
    let cancelled = false;
    setPaymentsLoading(true);
    setPaymentsError('');
    void listMyPaymentRequests()
      .then(result => {
        if (cancelled) return;
        setPaymentRequests(result.requests);
        setPaymentInstructions(result.paymentInstructions);
      })
      .catch(err => {
        if (cancelled) return;
        setPaymentsError(
          err instanceof Error
            ? err.message
            : l('Could not load payment requests right now.', 'Tidak dapat memuat permintaan pembayaran saat ini.'),
        );
      })
      .finally(() => {
        if (!cancelled) setPaymentsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showPlanOverview, user, lifetimeFounder, l]);

  const paymentStatusLabel = (status: PaymentRequestV2Status): string => {
    switch (status) {
      case 'pending':
        return l('Pending review', 'Menunggu tinjauan');
      case 'approved':
        return l('Approved', 'Disetujui');
      case 'rejected':
        return l('Rejected', 'Ditolak');
      case 'cancelled':
        return l('Cancelled', 'Dibatalkan');
      case 'expired':
        return l('Expired', 'Kedaluwarsa');
    }
  };

  const handleSubmitPaymentRequest = async () => {
    if (paymentsBusy || pendingForSelectedPlan || !user || user.emailVerified === false) return;
    setPaymentsError('');
    setPaymentsNotice('');
    setPaymentsBusy(true);
    try {
      const result = await createServerPaymentRequest({
        planId: selectedPlanId,
        idempotencyKey,
        referenceCode: paymentRefInput,
        note: paymentNoteInput,
      });
      setPaymentRequests(prev => {
        const withoutDup = prev.filter(item => item.id !== result.request.id);
        return [result.request, ...withoutDup];
      });
      setPaymentInstructions(result.paymentInstructions);
      setPaymentRefInput('');
      setPaymentNoteInput('');
      setIdempotencyKey(generateIdempotencyKey());
      setPaymentsNotice(
        result.idempotentReplay
          ? l('Your existing payment request was retrieved.', 'Permintaan pembayaran Anda yang sudah ada ditampilkan kembali.')
          : l('Payment request submitted for admin review.', 'Permintaan pembayaran telah dikirim untuk ditinjau admin.'),
      );
    } catch (err) {
      setPaymentsError(
        err instanceof Error
          ? err.message
          : l('Could not submit payment request.', 'Tidak dapat mengirim permintaan pembayaran.'),
      );
    } finally {
      setPaymentsBusy(false);
    }
  };

  const handleCancelPaymentRequest = async (requestId: string) => {
    if (paymentsBusy) return;
    setPaymentsError('');
    setPaymentsNotice('');
    setPaymentsBusy(true);
    try {
      const result = await cancelServerPaymentRequest(requestId);
      setPaymentRequests(prev => prev.map(item => (item.id === requestId ? result.request : item)));
      setPaymentsNotice(l('Payment request cancelled.', 'Permintaan pembayaran dibatalkan.'));
    } catch (err) {
      setPaymentsError(
        err instanceof Error
          ? err.message
          : l('Could not cancel payment request.', 'Tidak dapat membatalkan permintaan pembayaran.'),
      );
    } finally {
      setPaymentsBusy(false);
    }
  };

  const handleSignIn = async () => {
    setError('');
    setBusy(true);
    try {
      await signIn();
      onClose();
    } catch (err) {
      setError(getReadableAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async (force = false) => {
    if (pendingSync && !force) {
      setConfirmPendingSignOut(true);
      return;
    }
    setError('');
    setBusy(true);
    try {
      await signOut({ force });
      onOpenSignIn();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not sign out right now.', 'Tidak dapat keluar saat ini.'));
    } finally {
      setBusy(false);
    }
  };

  const handleResetWorkspace = async () => {
    if (resetPhrase.trim().toUpperCase() !== 'RESET') {
      setError(
        l(
          'Type RESET to clear your personal workspace data.',
          'Ketik RESET untuk mengosongkan data ruang kerja pribadi Anda.',
        ),
      );
      return;
    }
    setError('');
    setBusy(true);
    try {
      await resetWorkspaceData();
      setResetPhrase('');
      setShowResetConfirm(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not reset workspace data.', 'Tidak dapat mereset data ruang kerja.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deletePhrase.trim().toUpperCase() !== 'DELETE') {
      setError(
        l(
          'Type DELETE to permanently remove your cloud account and workspace.',
          'Ketik DELETE untuk menghapus akun cloud dan ruang kerja Anda secara permanen.',
        ),
      );
      return;
    }
    setError('');
    setBusy(true);
    try {
      await deleteAccount();
      onOpenSignIn();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Account deletion failed. Please try again.', 'Penghapusan akun gagal. Silakan coba lagi.'));
    } finally {
      setBusy(false);
    }
  };

  const recordCounts = countWorkspaceRecords(data);

  const handleRetrySync = async () => {
    setError('');
    setBusy(true);
    try {
      await retrySync();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not retry synchronization.', 'Tidak dapat mencoba ulang sinkronisasi.'));
    } finally {
      setBusy(false);
    }
  };

  const handleExportRecovery = async () => {
    setError('');
    setBusy(true);
    try {
      await exportRecoveryBackup();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not export recovery backup.', 'Tidak dapat mengekspor cadangan pemulihan.'));
    } finally {
      setBusy(false);
    }
  };

  const syncSummary = () => {
    if (!user) {
      return l(
        'Local-only mode. Sign in with Google to synchronize across devices.',
        'Mode lokal saja. Masuk dengan Google untuk sinkronisasi antarperangkat.',
      );
    }
    if (incompatibleSchema !== null) {
      return l(
        `Cloud workspace uses schema v${incompatibleSchema}. Sync writes are locked to protect your data—export a recovery backup below.`,
        `Ruang kerja cloud menggunakan skema v${incompatibleSchema}. Penulisan sinkronisasi dikunci untuk melindungi data Anda—ekspor cadangan pemulihan di bawah.`,
      );
    }
    if (syncStatus === 'synced') {
      return lastSyncedAt
        ? l(
            `Cloud sync active · last confirmed ${new Date(lastSyncedAt).toLocaleString()}`,
            `Sinkronisasi cloud aktif · terakhir dikonfirmasi ${new Date(lastSyncedAt).toLocaleString(locale)}`,
          )
        : l('Cloud sync active.', 'Sinkronisasi cloud aktif.');
    }
    if (syncStatus === 'syncing' || syncStatus === 'hydrating') {
      return l('Synchronizing changes with Firestore…', 'Menyinkronkan perubahan ke Firestore…');
    }
    if (syncStatus === 'offline') {
      const queuedCount = Math.max(pendingChangesCount ?? 0, pendingSync ? 1 : 0);
      return pendingSync
        ? l(
            `Currently offline (${queuedCount} pending change${queuedCount === 1 ? '' : 's'}). Changes are stored on this device and will upload automatically when reconnected.`,
            `Sedang luring (${queuedCount} perubahan tertunda). Perubahan tersimpan di perangkat ini dan akan otomatis diunggah saat terhubung kembali.`,
          )
        : l(
            'Currently offline. Using cached workspace on this device.',
            'Sedang luring. Menggunakan ruang kerja yang tersimpan di perangkat ini.',
          );
    }
    if (syncStatus === 'deleting') return l('Deleting your cloud account and workspace data…', 'Menghapus akun cloud dan data ruang kerja Anda…');
    if (syncStatus === 'conflict') return l('A workspace conflict needs your confirmation.', 'Terdapat konflik ruang kerja yang memerlukan konfirmasi Anda.');
    if (syncErrorKind === 'quota-exceeded') {
      return syncError || l(
        'Cloud sync paused: daily Firestore quota was exceeded. Changes remain saved on this device.',
        'Sinkronisasi cloud dijeda: kuota harian Firestore terlampaui. Perubahan tetap tersimpan di perangkat ini.',
      );
    }
    if (syncErrorKind === 'auth-unverified') {
      return syncError || l(
        'Email verification is required before writing to cloud sync.',
        'Verifikasi email diperlukan sebelum menulis ke sinkronisasi cloud.',
      );
    }
    return syncError || l('Cloud synchronization failed. Your changes remain safe on this device.', 'Sinkronisasi cloud gagal. Perubahan Anda tetap aman di perangkat ini.');
  };

  return (
    <>
      <div className="modal-backdrop" onMouseDown={() => { if (!busy) onClose(); }}>
        <div
          ref={modalRef}
          tabIndex={-1}
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          onMouseDown={e => e.stopPropagation()}
        >
          <div className="modal-head">
            <div>
              <div className="eyebrow">{l('workspace · account', 'ruang kerja · akun')}</div>
              <h2 id="settings-title">{l('Settings', 'Pengaturan')}</h2>
            </div>
            <button className="icon-btn" type="button" aria-label={l('Close settings', 'Tutup pengaturan')} disabled={busy} onClick={onClose}>
              <X size={18} />
            </button>
          </div>

          <div className="settings-stack">
            <div className="settings-card">
              <div className="settings-avatar">
                {avatarPhotoUrl ? (
                  <img
                    className="settings-avatar-img"
                    src={avatarPhotoUrl}
                    alt={user?.displayName ?? user?.email ?? l('Account profile', 'Profil akun')}
                    referrerPolicy="no-referrer"
                    onError={() => setFailedPhotoUrl(avatarPhotoUrl)}
                  />
                ) : (
                  <User size={18} />
                )}
              </div>
              <div className="settings-card-copy">
                <p className="settings-card-title">{user ? (user.displayName || l('Signed in', 'Sudah masuk')) : l('Local workspace', 'Ruang kerja lokal')}</p>
                <p className="settings-card-sub">{user ? (user.email ?? l('Connected account', 'Akun terhubung')) : l('Saved in this browser only', 'Tersimpan di browser ini saja')}</p>
              </div>
              <span className="tier-badge">
                {lifetimeFounder ? l('FOUNDER', 'FOUNDER') : activePro ? 'PRO' : l('FREE', 'GRATIS')}
              </span>
            </div>

            <div className="settings-backup-box">
              <div className="eyebrow">{l('language · bahasa', 'bahasa · language')}</div>
              <p className="settings-note">
                {l('Choose your preferred interface language.', 'Pilih bahasa antarmuka yang Anda inginkan.')}
              </p>
              <div className="segmented" role="group" aria-label={l('Language preference', 'Preferensi bahasa')}>
                <button
                  type="button"
                  className={language === 'en' ? 'selected' : ''}
                  aria-pressed={language === 'en'}
                  onClick={() => setLanguage('en')}
                >
                  English
                </button>
                <button
                  type="button"
                  className={language === 'id' ? 'selected' : ''}
                  aria-pressed={language === 'id'}
                  onClick={() => setLanguage('id')}
                >
                  Bahasa Indonesia
                </button>
              </div>
            </div>

            <div className="settings-sync-box">
              <div className="eyebrow">{l('synchronization', 'sinkronisasi')}</div>
              <p className="settings-note">{syncSummary()}</p>
              {user && incompatibleSchema !== null && (
                <button type="button" className="text-action" disabled={busy} onClick={() => void handleExportRecovery()}>
                  {l(`Export v${incompatibleSchema} recovery backup`, `Ekspor cadangan pemulihan v${incompatibleSchema}`)}
                </button>
              )}
              {user && incompatibleSchema === null && (syncStatus === 'error' || (syncStatus === 'offline' && pendingSync)) && (
                <button type="button" className="text-action" disabled={busy} onClick={() => void handleRetrySync()}>
                  {l('Retry sync now', 'Coba sinkronisasi sekarang')}
                </button>
              )}
            </div>

            <div className="settings-backup-box">
              <div className="eyebrow">{l('plan & tier', 'paket & tingkatan')}</div>
              <p className="settings-note">
                {l('Current tier:', 'Paket saat ini:')} <strong>{entitlement.planLabel}</strong>
                {lifetimeFounder
                  ? l(' · Lifetime access (no expiry)', ' · Akses seumur hidup (tanpa kedaluwarsa)')
                  : entitlement.expiresAt
                    ? entitlement.isExpired
                      ? l(` · expired ${entitlement.expiresAt.slice(0, 10)}`, ` · berakhir ${entitlement.expiresAt.slice(0, 10)}`)
                      : activePro
                        ? l(` · active until ${entitlement.expiresAt.slice(0, 10)}`, ` · aktif hingga ${entitlement.expiresAt.slice(0, 10)}`)
                        : entitlement.status === 'revoked'
                          ? l(` · ended ${entitlement.expiresAt.slice(0, 10)}`, ` · dihentikan ${entitlement.expiresAt.slice(0, 10)}`)
                          : ''
                    : ''}
                .{' '}
                {l('Your workspace and JSON backups are always yours on any tier.', 'Ruang kerja dan cadangan JSON selalu menjadi milik Anda di paket apa pun.')}
              </p>
              {!activePro && (
                <button type="button" className="text-action" onClick={() => setShowPlanOverview(v => !v)}>
                  {showPlanOverview ? l('Hide plan roadmap', 'Sembunyikan rencana paket') : l('View proposed Pro plans', 'Lihat rencana paket Pro')}
                </button>
              )}
              {showPlanOverview && !activePro && (
                <div className="upgrade-preview-box">
                  <p className="settings-note">
                    {l(
                      `Proposed global pricing (USD): ${orderedPlans
                        .map(plan =>
                          plan.purchaseLimit
                            ? `${plan.name} (${formatPlanPrice(plan, { language: 'en' })}, limited to ${plan.purchaseLimit} purchases)`
                            : `${plan.name} (${formatPlanPrice(plan, { language: 'en' })})`,
                        )
                        .join(', ')}. Self-serve checkout and payment verification are not enabled yet—all current features and portable backups remain unlocked on Free.`,
                      `Rencana harga global (USD): ${orderedPlans
                        .map(plan =>
                          plan.purchaseLimit
                            ? `${plan.name} (${formatPlanPrice(plan, { language: 'id' })}, terbatas ${plan.purchaseLimit} pembelian)`
                            : `${plan.name} (${formatPlanPrice(plan, { language: 'id' })})`,
                        )
                        .join(', ')}. Pembayaran mandiri belum diaktifkan—seluruh fitur saat ini dan ekspor cadangan tetap terbuka pada paket Gratis.`,
                    )}
                  </p>

                  {!user ? (
                    <p className="settings-note">
                      {l('Sign in with a verified account to submit a plan request.', 'Masuk dengan akun terverifikasi untuk mengirim permintaan paket.')}
                    </p>
                  ) : user.emailVerified === false ? (
                    <p className="settings-note">
                      {l('Verify your email address before submitting a plan request.', 'Verifikasi alamat email Anda sebelum mengirim permintaan paket.')}
                    </p>
                  ) : (
                    <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
                      <label className="block">
                        <span className="mb-1 block text-xs text-white/60">
                          {l('Plan to request (canonical USD price)', 'Paket yang diminta (harga USD resmi)')}
                        </span>
                        <select
                          className="w-full rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white"
                          value={selectedPlanId}
                          disabled={paymentsBusy}
                          onChange={e => {
                            setSelectedPlanId(e.target.value as PurchasablePlanId);
                            setIdempotencyKey(generateIdempotencyKey());
                            setPaymentsNotice('');
                          }}
                        >
                          {purchasablePlans.map(plan => (
                            <option key={plan.id} value={plan.id}>
                              {plan.name} — {formatPlanPrice(plan, { language })}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block">
                        <span className="mb-1 block text-xs text-white/60">
                          {l('Payment reference (optional)', 'Referensi pembayaran (opsional)')}
                        </span>
                        <input
                          type="text"
                          className="w-full rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white"
                          value={paymentRefInput}
                          maxLength={120}
                          disabled={paymentsBusy}
                          placeholder={l('Transfer or receipt code', 'Kode transfer atau bukti')}
                          onChange={e => setPaymentRefInput(e.target.value)}
                        />
                      </label>

                      <label className="block">
                        <span className="mb-1 block text-xs text-white/60">
                          {l('Note (optional)', 'Catatan (opsional)')}
                        </span>
                        <input
                          type="text"
                          className="w-full rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white"
                          value={paymentNoteInput}
                          maxLength={500}
                          disabled={paymentsBusy}
                          placeholder={l('Optional context for reviewer', 'Catatan opsional untuk peninjau')}
                          onChange={e => setPaymentNoteInput(e.target.value)}
                        />
                      </label>

                      {paymentInstructions && (
                        <p className="settings-note">{paymentInstructions}</p>
                      )}

                      {paymentsError && (
                        <p className="modal-error" role="alert">{paymentsError}</p>
                      )}

                      {paymentsNotice && (
                        <p className="settings-note text-emerald-300" role="status">{paymentsNotice}</p>
                      )}

                      <button
                        type="button"
                        className="ui-btn ui-btn-outline"
                        disabled={paymentsBusy || paymentsLoading || pendingForSelectedPlan}
                        onClick={() => void handleSubmitPaymentRequest()}
                      >
                        {paymentsBusy
                          ? l('Submitting…', 'Mengirim…')
                          : pendingForSelectedPlan
                            ? l('Request already pending', 'Permintaan sedang diproses')
                            : l(
                                `Request ${PLAN_CATALOG[selectedPlanId].name} (${formatPlanPrice(selectedPlanId, { language: 'en' })})`,
                                `Ajukan ${PLAN_CATALOG[selectedPlanId].name} (${formatPlanPrice(selectedPlanId, { language: 'id' })})`,
                              )}
                      </button>

                      {paymentsLoading && (
                        <p className="settings-note">{l('Loading your requests…', 'Memuat permintaan Anda…')}</p>
                      )}

                      {!paymentsLoading && paymentRequests.length > 0 && (
                        <div className="space-y-2 border-t border-white/10 pt-2">
                          <div className="eyebrow">{l('your requests', 'permintaan Anda')}</div>
                          {paymentRequests.map(reqItem => (
                            <div key={reqItem.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 px-2.5 py-2 text-xs">
                              <div>
                                <div className="font-medium text-white">
                                  {PLAN_CATALOG[reqItem.planId].name} · {formatPlanPrice(reqItem.planId, { language })}
                                </div>
                                <div className="text-white/60">
                                  {paymentStatusLabel(reqItem.status)} · {reqItem.createdAt.slice(0, 10)}
                                  {reqItem.rejectionReason ? ` · ${reqItem.rejectionReason}` : ''}
                                </div>
                              </div>
                              {reqItem.status === 'pending' && (
                                <button
                                  type="button"
                                  className="text-action"
                                  disabled={paymentsBusy}
                                  onClick={() => void handleCancelPaymentRequest(reqItem.id)}
                                >
                                  {l('Cancel request', 'Batalkan permintaan')}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <GoogleCalendarSettings userId={user?.uid ?? null} userEmail={user?.email ?? null} />

            {(onShowOnboarding || onRestartOnboarding || onStartTour) && (
              <div className="settings-backup-box">
                <div className="eyebrow">{l('guided setup', 'panduan awal')}</div>
                <p className="settings-note">
                  {l(
                    'Restart onboarding or the product tour anytime without duplicating or deleting your data.',
                    'Mulai ulang panduan awal atau tur aplikasi kapan saja tanpa menduplikasi atau menghapus data Anda.',
                  )}
                </p>
                <div className="settings-backup-actions">
                  {onRestartOnboarding && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-outline"
                      onClick={() => {
                        onRestartOnboarding();
                        onClose();
                      }}
                    >
                      {l('Restart onboarding', 'Mulai ulang panduan')}
                    </button>
                  )}
                  {onStartTour && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-outline"
                      onClick={() => {
                        onStartTour();
                        onClose();
                      }}
                    >
                      {l('Start product tour', 'Mulai tur aplikasi')}
                    </button>
                  )}
                  {onShowOnboarding && !onRestartOnboarding && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-outline"
                      onClick={() => {
                        onShowOnboarding();
                        onClose();
                      }}
                    >
                      {l('Show onboarding guide', 'Tampilkan panduan awal')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {(onExportBackup || onRestoreBackup) && (
              <div className="settings-backup-box">
                <div className="eyebrow">{l('portable backups', 'cadangan portabel')}</div>
                <p className="settings-note">
                  {l(
                    'Export or restore versioned JSON snapshots of your entire workspace.',
                    'Ekspor atau pulihkan cadangan JSON berversi dari seluruh ruang kerja Anda.',
                  )}
                </p>
                <div className="settings-backup-actions">
                  {onExportBackup && (
                    <button type="button" className="ui-btn ui-btn-outline" onClick={onExportBackup}>
                      {l('Export backup', 'Ekspor cadangan')}
                    </button>
                  )}
                  {onRestoreBackup && (
                    <button
                      type="button"
                      className="ui-btn ui-btn-outline"
                      onClick={() => {
                        onClose();
                        onRestoreBackup();
                      }}
                    >
                      {l('Restore backup', 'Pulihkan cadangan')}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="settings-caution-box">
              <div className="eyebrow">{l('reset workspace data', 'reset data ruang kerja')}</div>
              <p className="settings-note">
                {user
                  ? l(
                      'Clears your personal workspace records while keeping your Google account signed in. Other accounts are never affected.',
                      'Menghapus data ruang kerja pribadi Anda sambil menjaga akun Google tetap masuk. Akun lain tidak pernah terpengaruh.',
                    )
                  : l(
                      'Clears your local workspace stored in this browser. Export a JSON backup first if you want a copy.',
                      'Menghapus data ruang kerja lokal di browser ini. Ekspor cadangan JSON terlebih dahulu jika ingin menyimpan salinannya.',
                    )}
              </p>
              {!showResetConfirm ? (
                <button type="button" className="text-action settings-caution-btn" onClick={() => setShowResetConfirm(true)}>
                  {l('Reset personal workspace data…', 'Reset data ruang kerja pribadi…')}
                </button>
              ) : (
                <div className="delete-account-confirm">
                  <p className="settings-confirm-counts">
                    {l(
                      `This will remove: ${recordCounts.lifeAreas} life areas, ${recordCounts.goals} goals, ${recordCounts.projects} projects, ${recordCounts.tasks} tasks, ${recordCounts.habits} habits, ${recordCounts.habitLogs} logs, ${recordCounts.dailyReviews} reviews, ${recordCounts.principles} principles, ${recordCounts.decisions} decisions, ${recordCounts.claims} claims, ${recordCounts.reflections} reflections, plus your Vision Board & Mind Architecture.`,
                      `Tindakan ini akan menghapus: ${recordCounts.lifeAreas} area hidup, ${recordCounts.goals} tujuan, ${recordCounts.projects} proyek, ${recordCounts.tasks} tugas, ${recordCounts.habits} kebiasaan, ${recordCounts.habitLogs} catatan, ${recordCounts.dailyReviews} evaluasi, ${recordCounts.principles} prinsip, ${recordCounts.decisions} keputusan, ${recordCounts.claims} klaim, ${recordCounts.reflections} refleksi, serta Papan Visi & Arsitektur Pikiran.`,
                    )}
                  </p>
                  <input
                    className="settings-field-input"
                    type="text"
                    placeholder={l('Type RESET to confirm', 'Ketik RESET untuk konfirmasi')}
                    value={resetPhrase}
                    onChange={e => setResetPhrase(e.target.value)}
                  />
                  <div className="settings-backup-actions">
                    <button
                      type="button"
                      className="ui-btn ui-btn-outline"
                      disabled={busy}
                      onClick={() => {
                        setShowResetConfirm(false);
                        setResetPhrase('');
                      }}
                    >
                      {l('Cancel', 'Batal')}
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-danger"
                      disabled={busy || resetPhrase.trim().toUpperCase() !== 'RESET'}
                      onClick={() => void handleResetWorkspace()}
                    >
                      {busy ? l('Resetting…', 'Mereset…') : l('Confirm workspace reset', 'Konfirmasi reset ruang kerja')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {confirmPendingSignOut && (
              <div className="settings-danger-box" role="alert">
                <div className="eyebrow">{l('unsynced changes detected', 'perubahan belum tersinkron')}</div>
                <p className="settings-note">
                  {l(
                    'Recent edits on this device have not finished syncing to the cloud yet. Export a backup or retry sync before signing out.',
                    'Perubahan terbaru di perangkat ini belum selesai disinkronkan ke cloud. Ekspor cadangan atau coba sinkronisasi ulang sebelum keluar.',
                  )}
                </p>
                <div className="settings-backup-actions">
                  <button
                    type="button"
                    className="ui-btn ui-btn-outline"
                    disabled={busy}
                    onClick={async () => {
                      await handleRetrySync();
                      setConfirmPendingSignOut(false);
                    }}
                  >
                    {l('Retry sync first', 'Coba sinkronisasi dulu')}
                  </button>
                  <button
                    type="button"
                    className="ui-btn ui-btn-danger"
                    disabled={busy}
                    onClick={() => void handleSignOut(true)}
                  >
                    {l('Sign out anyway', 'Tetap keluar')}
                  </button>
                </div>
              </div>
            )}

            {user && (
              <div className="settings-danger-box">
                <div className="eyebrow">{l('account deletion', 'penghapusan akun')}</div>
                <p className="settings-note">
                  {l(
                    'Permanently delete your cloud workspace and account credentials. Export a JSON backup first if you want a copy.',
                    'Hapus ruang kerja cloud dan kredensial akun Anda secara permanen. Ekspor cadangan JSON terlebih dahulu jika Anda ingin menyimpan salinannya.',
                  )}
                </p>
                {!showDeleteConfirm ? (
                  <button type="button" className="text-action danger-text" onClick={() => setShowDeleteConfirm(true)}>
                    {l('Delete cloud account & data…', 'Hapus akun & data cloud…')}
                  </button>
                ) : (
                  <div className="delete-account-confirm">
                    <input
                      className="settings-field-input"
                      type="text"
                      placeholder={l('Type DELETE to confirm', 'Ketik DELETE untuk konfirmasi')}
                      value={deletePhrase}
                      onChange={e => setDeletePhrase(e.target.value)}
                    />
                    <div className="settings-backup-actions">
                      <button type="button" className="ui-btn ui-btn-outline" disabled={busy} onClick={() => setShowDeleteConfirm(false)}>
                        {l('Cancel', 'Batal')}
                      </button>
                      <button
                        type="button"
                        className="ui-btn ui-btn-danger"
                        disabled={busy || deletePhrase.trim().toUpperCase() !== 'DELETE'}
                        onClick={() => void handleDeleteAccount()}
                      >
                        {busy
                          ? deletionPhase === 'reauthenticating'
                            ? l('Confirming identity…', 'Mengonfirmasi identitas…')
                            : deletionPhase === 'deleting-firestore'
                              ? l('Deleting cloud data…', 'Menghapus data cloud…')
                              : l('Removing account…', 'Menghapus akun…')
                          : deletionPhase === 'partial-failure'
                            ? l('Retry permanent deletion', 'Coba ulang penghapusan permanen')
                            : l('Permanently delete', 'Hapus permanen')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="legal-links-row">
              <button type="button" className="text-link" onClick={() => setLegalDoc('privacy')}>{l('Privacy Policy', 'Kebijakan Privasi')}</button>
              <span aria-hidden="true">·</span>
              <button type="button" className="text-link" onClick={() => setLegalDoc('terms')}>{l('Terms of Service', 'Ketentuan Layanan')}</button>
            </div>

            {(error || (user && syncError)) && <p className="settings-error" role="alert">{error || syncError}</p>}

            <div className="modal-actions">
              {!user && (
                <button
                  className="ui-btn ui-btn-outline"
                  type="button"
                  onClick={() => {
                    onOpenSignIn();
                    onClose();
                  }}
                >
                  {l('Sign-in screen', 'Halaman masuk')}
                </button>
              )}
              <button className="ui-btn ui-btn-outline" type="button" onClick={onClose}>
                {l('Close', 'Tutup')}
              </button>
              {user ? (
                <button className="ui-btn ui-btn-outline" type="button" disabled={busy} onClick={() => void handleSignOut(false)}>
                  <LogOut size={15} /> {busy ? l('Signing out…', 'Keluar…') : l('Sign out', 'Keluar')}
                </button>
              ) : (
                <button className="ui-btn ui-btn-solid" type="button" disabled={busy} onClick={handleSignIn}>
                  <User size={15} /> {busy ? l('Connecting…', 'Menghubungkan…') : l('Sign in with Google', 'Masuk dengan Google')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {legalDoc && <LegalModal section={legalDoc} onClose={() => setLegalDoc(null)} />}
    </>
  );
};
