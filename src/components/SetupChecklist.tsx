import { useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { computeSetupChecklist, type SetupChecklistId } from '../services/onboardingUtils';
import type { AppData } from '../types';
import { Check, ChevronRight, X } from './Icon';
import { cx, Progress } from './ui';
import './onboarding.css';

interface SetupChecklistProps {
  data: AppData;
  onSelectStep: (id: SetupChecklistId, onboardingStage?: number) => void;
  onStartTour: () => void;
  onDismiss: () => void;
}

export function SetupChecklist({ data, onSelectStep, onStartTour, onDismiss }: SetupChecklistProps) {
  const { language, l } = useLanguage();
  const [collapsed, setCollapsed] = useState(false);

  const summary = computeSetupChecklist(data);

  if (data.onboarding?.checklistDismissed) return null;

  return (
    <section
      className="panel setup-checklist-panel"
      aria-label={l('Workspace setup checklist', 'Daftar periksa penyiapan ruang kerja')}
    >
      <div className="setup-checklist-head">
        <div className="setup-checklist-title">
          <div className="eyebrow">
            {summary.allComplete
              ? l('setup complete · ready to execute', 'penyiapan selesai · siap dieksekusi')
              : l('setup checklist · live progress', 'daftar periksa · progres nyata')}
          </div>
          <h2>
            {summary.allComplete
              ? l('Your InPursuit operating system is initialized.', 'Sistem operasi InPursuit Anda sudah siap.')
              : l('Finish initializing your operating system', 'Lengkapi inisialisasi sistem operasi Anda')}
          </h2>
        </div>
        <div className="setup-checklist-controls">
          <span className="count-pill" aria-live="polite">
            {summary.completedCount}/{summary.totalCount}
          </span>
          <button
            type="button"
            className="ob-quiet-btn"
            onClick={() => setCollapsed(v => !v)}
          >
            {collapsed ? l('Show', 'Tampilkan') : l('Collapse', 'Ringkas')}
          </button>
          <button
            type="button"
            className="icon-btn subtle"
            aria-label={l('Dismiss setup checklist', 'Tutup daftar periksa penyiapan')}
            onClick={onDismiss}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <Progress value={summary.percent} />

      {!collapsed && (
        <>
          <div className="setup-checklist-list">
            {summary.items.map(item => (
              <button
                key={item.id}
                type="button"
                className={cx('setup-check-row', item.completed && 'is-complete')}
                onClick={() => onSelectStep(item.id, item.onboardingStage)}
              >
                <span className={cx('setup-check-circle', item.completed && 'is-complete')} aria-hidden="true">
                  {item.completed && <Check size={12} />}
                </span>
                <span className="setup-check-copy">
                  <strong>{language === 'id' ? item.labelId : item.labelEn}</strong>
                  <small>{language === 'id' ? item.hintId : item.hintEn}</small>
                </span>
                {!item.completed && <ChevronRight size={14} className="setup-check-arrow" aria-hidden="true" />}
              </button>
            ))}
          </div>

          <div className="setup-checklist-foot">
            <span className="setup-checklist-foot-note">
              {l(
                'Items check off automatically from your real workspace data.',
                'Item tercentang otomatis berdasarkan data ruang kerja nyata Anda.',
              )}
            </span>
            <button type="button" className="text-action inline-flex items-center gap-1" onClick={onStartTour}>
              {l('Take product tour', 'Mulai tur aplikasi')} <ChevronRight size={13} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}
