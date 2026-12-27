import { useMemo } from 'react';
import {
  ArrowUpRight,
  Download,
  FileInput,
  Settings2,
  Upload,
} from '../components/Icon';
import Icon from '../components/Icon';
import { Button, prettyDate, SectionTitle } from '../components/ui';
import { useHabits } from '../context/HabitContext';
import { useLanguage } from '../context/LanguageContext';
import { isEntitlementActivePro, isLifetimeFounder } from '../services/entitlementService';
import { PersonalOSStudio } from './PersonalOSStudio';

interface SystemViewProps {
  onOpenSettings: () => void;
  onExportBackup: () => void;
  onRestoreBackup: () => void;
  onOpenImportPlan: () => void;
  onOpenMind: () => void;
}

export function SystemView({
  onOpenSettings,
  onExportBackup,
  onRestoreBackup,
  onOpenImportPlan,
  onOpenMind,
}: SystemViewProps) {
  const { locale, l } = useLanguage();
  const {
    data,
    user,
    entitlement,
    syncStatus,
    syncErrorKind,
    lastSyncedAt,
    pendingSync,
    pendingChangesCount,
    incompatibleSchema,
    retrySync,
  } = useHabits();

  const counts = useMemo(
    () => ({
      lifeAreas: data.lifeAreas.length,
      goals: data.goals.length,
      projects: data.projects.length,
      tasks: data.tasks.length,
      habits: data.habits.length,
      reviews: data.dailyReviews.length,
    }),
    [data],
  );

  const syncLabel = !user
    ? l('Local only', 'Lokal saja')
    : syncStatus === 'synced'
      ? l('Cloud direct', 'Cloud langsung')
      : syncStatus === 'syncing' || syncStatus === 'hydrating'
        ? l('Syncing…', 'Menyinkronkan…')
        : syncStatus === 'offline'
          ? l('Offline (cached)', 'Luring (cache SDK)')
          : syncStatus === 'error'
            ? l('Sync paused', 'Sinkronisasi dijeda')
            : l('Ready', 'Siap');

  const cooldownActive = syncErrorKind === 'quota-exceeded';
  const formattedLastSync = lastSyncedAt
    ? prettyDate(lastSyncedAt.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }, locale)
    : l('Not synced yet', 'Belum tersinkron');

  return (
    <div className="view-stack">
      <SectionTitle
        eyebrow={l('principles · capacity · workspace', 'prinsip · kapasitas · ruang kerja')}
        title={l('System', 'Sistem')}
        subtitle={l(
          'Govern how you operate: principles, decisions, capacity rules, backups, and sync health.',
          'Kelola cara Anda beroperasi: prinsip, keputusan, aturan kapasitas, cadangan, dan kesehatan sinkronisasi.',
        )}
      >
        <Button variant="outline" onClick={onOpenSettings}>
          <Settings2 size={15} /> {l('Account & settings', 'Akun & pengaturan')}
        </Button>
      </SectionTitle>

      <div className="review-metrics">
        <div className="review-metric">
          <span>{l('Workspace mode', 'Mode ruang kerja')}</span>
          <b className="text-[clamp(18px,2.2vw,24px)]">{syncLabel}</b>
          <small>
            {user
              ? pendingSync
                ? l(
                    `${Math.max(pendingChangesCount, 1)} change${pendingChangesCount === 1 ? '' : 's'} syncing to Firebase`,
                    `${Math.max(pendingChangesCount, 1)} perubahan sedang dikirim ke Firebase`,
                  )
                : l(`Last confirmed: ${formattedLastSync}`, `Konfirmasi terakhir: ${formattedLastSync}`)
              : l('Saved in this browser. Sign in for cloud storage.', 'Tersimpan di browser ini. Masuk untuk penyimpanan cloud.')}
          </small>
        </div>

        <div className="review-metric">
          <span>{l('Plan tier', 'Paket akun')}</span>
          <b className="text-[clamp(18px,2.2vw,24px)] uppercase">
            {isLifetimeFounder(entitlement)
              ? 'Founder'
              : isEntitlementActivePro(entitlement)
                ? 'Pro'
                : 'Free'}
          </b>
          <small>
            {isLifetimeFounder(entitlement)
              ? l('Lifetime access · no expiry', 'Akses seumur hidup · tanpa kedaluwarsa')
              : isEntitlementActivePro(entitlement)
                ? entitlement.expiresAt
                  ? l(`Active until ${entitlement.expiresAt.slice(0, 10)}`, `Aktif hingga ${entitlement.expiresAt.slice(0, 10)}`)
                  : l('Active entitlement', 'Akses aktif')
                : l('Core execution OS included', 'OS eksekusi inti tersedia')}
          </small>
        </div>

        <div className="review-metric">
          <span>{l('Workspace records', 'Data ruang kerja')}</span>
          <b>
            {counts.goals + counts.projects + counts.tasks + counts.habits}
          </b>
          <small>
            {l(
              `${counts.goals} goals · ${counts.projects} projects · ${counts.tasks} tasks · ${counts.habits} habits`,
              `${counts.goals} tujuan · ${counts.projects} proyek · ${counts.tasks} tugas · ${counts.habits} kebiasaan`,
            )}
          </small>
        </div>

        <div className="review-metric">
          <span>{l('Schema & integrity', 'Skema & integritas')}</span>
          <b>v{user ? 4 : (incompatibleSchema ?? data.schemaVersion)}</b>
          <small>
            {cooldownActive
              ? l('Quota cooldown active — cloud writes resume after reset', 'Jeda kuota aktif — penulisan cloud berlanjut setelah reset')
              : user
                ? l(`Firebase per-item · ${counts.lifeAreas} life areas · ${counts.reviews} reviews`, `Firebase per-item · ${counts.lifeAreas} area hidup · ${counts.reviews} evaluasi`)
                : l(`${counts.lifeAreas} life areas · ${counts.reviews} reviews`, `${counts.lifeAreas} area hidup · ${counts.reviews} evaluasi`)}
          </small>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <div className="eyebrow">{l('workspace controls', 'kontrol ruang kerja')}</div>
            <h2>{l('Quick system actions', 'Aksi cepat sistem')}</h2>
          </div>
          {user && syncStatus === 'error' && incompatibleSchema === null && (
            <button type="button" className="sync-retry-btn" onClick={() => void retrySync()}>
              {l('Retry sync', 'Coba sinkron lagi')}
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2.5 pt-1">
          <Button variant="solid" onClick={onOpenImportPlan}>
            <FileInput size={15} /> {l('Import plan', 'Impor rencana')}
          </Button>
          <Button variant="outline" onClick={onExportBackup}>
            <Download size={15} /> {l('Export backup', 'Ekspor cadangan')}
          </Button>
          <Button variant="outline" onClick={onRestoreBackup}>
            <Upload size={15} /> {l('Restore backup', 'Pulihkan cadangan')}
          </Button>
          <Button variant="outline" onClick={onOpenMind}>
            <Icon name="mind" size={15} /> {l('Open Mind Architecture', 'Buka Arsitektur Pikiran')} <ArrowUpRight size={14} />
          </Button>
        </div>

        {syncErrorKind && syncErrorKind !== 'none' && (
          <p className="mt-3 text-xs text-white/55">
            {l(
              `Current sync state: ${syncErrorKind}. Firebase is your single source of truth; retry once connected or quota resets.`,
              `Status sinkronisasi saat ini: ${syncErrorKind}. Firebase adalah sumber data tunggal Anda; coba lagi saat terhubung atau kuota direset.`,
            )}
          </p>
        )}
      </section>

      <PersonalOSStudio />
    </div>
  );
}
