import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../context/LanguageContext';
import { ChevronLeft, ChevronRight, X } from './Icon';
import { Button, cx } from './ui';
import './onboarding.css';

export type TourViewTarget = 'today' | 'goals' | 'projects' | 'habits' | 'review' | 'mind' | 'system';

export interface TourStepDef {
  id: string;
  view: TourViewTarget;
  selector: string;
  mobileSelector?: string;
  titleEn: string;
  titleId: string;
  bodyEn: string;
  bodyId: string;
}

export const PRODUCT_TOUR_STEPS: readonly TourStepDef[] = [
  {
    id: 'navigation',
    view: 'today',
    selector: '[data-tour="nav"]',
    mobileSelector: '[data-tour="mobile-nav"]',
    titleEn: 'Dashboard navigation',
    titleId: 'Navigasi ruang kerja',
    bodyEn: 'Switch effortlessly between Today, Plan (Goals, Projects, Habits), Review, Mind Architecture, and System.',
    bodyId: 'Berpindah dengan cepat antara Hari Ini, Rencana (Tujuan, Proyek, Kebiasaan), Evaluasi, Arsitektur Pikiran, dan Sistem.',
  },
  {
    id: 'life-areas',
    view: 'goals',
    selector: '[data-tour="life-areas"]',
    titleEn: 'Life areas',
    titleId: 'Area hidup',
    bodyEn: 'Manage your permanent life pillars here so every goal stays anchored to a domain that matters to you.',
    bodyId: 'Kelola pilar hidup permanen Anda di sini agar setiap tujuan tetap terhubung dengan domain yang penting.',
  },
  {
    id: 'goals',
    view: 'goals',
    selector: '[data-tour="goals-view"]',
    titleEn: 'Goals & goal progress',
    titleId: 'Tujuan & progres tujuan',
    bodyEn: 'Define measurable outcomes, link them to your Ultimate Goal, and track live progress across connected work.',
    bodyId: 'Tetapkan hasil terukur, kaitkan ke Tujuan Akhir Anda, dan pantau progres langsung dari pekerjaan terkait.',
  },
  {
    id: 'projects',
    view: 'projects',
    selector: '[data-tour="projects-view"]',
    titleEn: 'Project management',
    titleId: 'Manajemen proyek',
    bodyEn: 'Break goals into concrete projects capped at three active initiatives so momentum never fragments.',
    bodyId: 'Pecah tujuan menjadi proyek konkret dengan batas maksimal tiga proyek aktif agar momentum tetap terfokus.',
  },
  {
    id: 'habits',
    view: 'habits',
    selector: '[data-tour="habits-view"]',
    titleEn: 'Habit tracking',
    titleId: 'Pelacakan kebiasaan',
    bodyEn: 'Log daily or weekly routines in the consistency matrix to build reliable compounding momentum.',
    bodyId: 'Catat rutinitas harian atau mingguan dalam matriks konsistensi untuk membangun momentum yang stabil.',
  },
  {
    id: 'tasks',
    view: 'today',
    selector: '[data-tour="today-queue"]',
    titleEn: 'Task management',
    titleId: 'Manajemen tugas',
    bodyEn: 'Overdue, due-today, and active-phase tasks appear automatically in one calm execution queue.',
    bodyId: 'Tugas terlambat, hari ini, dan fase aktif muncul otomatis dalam satu antrean eksekusi yang tenang.',
  },
  {
    id: 'daily-planning',
    view: 'today',
    selector: '[data-tour="top-priorities"]',
    titleEn: 'Daily planning',
    titleId: 'Perencanaan harian',
    bodyEn: 'Choose your Top-3 priorities each morning so you finish the day with undeniable progress.',
    bodyId: 'Pilih 3 prioritas utama setiap pagi agar hari Anda berakhir dengan kemajuan yang nyata.',
  },
  {
    id: 'reviews',
    view: 'review',
    selector: '[data-tour="review-view"]',
    titleEn: 'Reviews & reflections',
    titleId: 'Evaluasi & refleksi',
    bodyEn: 'Inspect weekly execution evidence and capture daily wins, blockers, and energy without fluff.',
    bodyId: 'Tinjau bukti eksekusi mingguan dan catat pencapaian, hambatan, serta energi harian Anda.',
  },
  {
    id: 'personal-workspace',
    view: 'mind',
    selector: '[data-tour="mind-view"]',
    titleEn: 'Personal workspace',
    titleId: 'Ruang kerja pribadi',
    bodyEn: 'Explore Mind Architecture—your private canvas for mental models, beliefs, and personal insight.',
    bodyId: 'Jelajahi Arsitektur Pikiran—ruang pribadi Anda untuk model mental, keyakinan, dan wawasan diri.',
  },
  {
    id: 'settings',
    view: 'today',
    selector: '[data-tour="settings-trigger"]',
    titleEn: 'Settings & account management',
    titleId: 'Pengaturan & manajemen akun',
    bodyEn: 'Manage language, cloud sync, backups, restarting onboarding or this tour, workspace reset, and account safety.',
    bodyId: 'Kelola bahasa, sinkronisasi cloud, cadangan, mulai ulang panduan atau tur ini, reset ruang kerja, dan keamanan akun.',
  },
] as const;

interface ProductTourProps {
  onNavigateView: (view: TourViewTarget) => void;
  onComplete: () => void;
  onSkip: () => void;
}

interface RectState {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findTargetElement(step: TourStepDef): HTMLElement | null {
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 900;
  const candidateSelectors = isMobile && step.mobileSelector
    ? [step.mobileSelector, step.selector]
    : [step.selector];
  for (const sel of candidateSelectors) {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return el;
  }
  return null;
}

export function ProductTour({ onNavigateView, onComplete, onSkip }: ProductTourProps) {
  const { language, l } = useLanguage();
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<RectState | null>(null);
  const [cardHeight, setCardHeight] = useState(212);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const step = PRODUCT_TOUR_STEPS[stepIndex];

  useEffect(() => {
    onNavigateView(step.view);
  }, [onNavigateView, step.view]);

  useLayoutEffect(() => {
    let raf = 0;
    const timers: number[] = [];
    let locked = false;

    const measure = () => {
      if (cardRef.current) {
        const nextHeight = cardRef.current.getBoundingClientRect().height;
        if (nextHeight > 0) setCardHeight(nextHeight);
      }
      const el = findTargetElement(step);
      if (!el) {
        setTargetRect(null);
        return false;
      }
      el.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      const pad = 6;
      setTargetRect({
        top: Math.max(6, rect.top - pad),
        left: Math.max(6, rect.left - pad),
        width: Math.min(window.innerWidth - 12, rect.width + pad * 2),
        height: Math.min(window.innerHeight - 12, rect.height + pad * 2),
      });
      return true;
    };

    raf = requestAnimationFrame(() => {
      locked = measure();
    });
    const observer = new MutationObserver(() => {
      if (locked) return;
      if (measure()) {
        locked = true;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    timers.push(
      window.setTimeout(() => { locked = measure(); }, 180),
      window.setTimeout(() => { locked = measure(); }, 450),
    );
    const onResize = () => { measure(); };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      timers.forEach(t => window.clearTimeout(t));
      window.removeEventListener('resize', onResize);
    };
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSkip();
      else if (e.key === 'ArrowRight') {
        if (stepIndex < PRODUCT_TOUR_STEPS.length - 1) setStepIndex(i => i + 1);
        else onComplete();
      } else if (e.key === 'ArrowLeft' && stepIndex > 0) {
        setStepIndex(i => i - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onComplete, onSkip, stepIndex]);

  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const isMobile = viewportW <= 767;
  const safeBottom = isMobile ? 76 : 16;
  const cardWidth = Math.min(368, viewportW - 24);
  let cardTop = Math.max(16, (viewportH - safeBottom - cardHeight) / 2);
  let cardLeft = Math.max(12, (viewportW - cardWidth) / 2);

  if (targetRect && typeof window !== 'undefined') {
    const spaceBelow = viewportH - safeBottom - (targetRect.top + targetRect.height);
    const spaceAbove = targetRect.top - 16;
    if (spaceBelow >= cardHeight + 14) {
      cardTop = targetRect.top + targetRect.height + 14;
    } else if (spaceAbove >= cardHeight + 14) {
      cardTop = Math.max(16, targetRect.top - cardHeight - 14);
    } else {
      cardTop = Math.max(16, Math.min(viewportH - safeBottom - cardHeight, targetRect.top + 14));
    }
    cardLeft = isMobile
      ? 12
      : Math.max(16, Math.min(viewportW - cardWidth - 16, targetRect.left));
  }

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === PRODUCT_TOUR_STEPS.length - 1;

  return createPortal(
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label={l('Interactive product tour', 'Tur interaktif aplikasi')}>
      {targetRect ? (
        <div
          className="tour-spotlight"
          style={{
            top: targetRect.top,
            left: targetRect.left,
            width: targetRect.width,
            height: targetRect.height,
          }}
        />
      ) : (
        <div className="tour-dim" />
      )}

      <div ref={cardRef} className="tour-card" style={{ top: cardTop, left: cardLeft }}>
        <div className="tour-card-head">
          <div>
            <div className="tour-step-tag">
              {l('product tour', 'tur aplikasi')} · {String(stepIndex + 1).padStart(2, '0')} / {String(PRODUCT_TOUR_STEPS.length).padStart(2, '0')}
            </div>
            <h3>{language === 'id' ? step.titleId : step.titleEn}</h3>
          </div>
          <button
            type="button"
            className="icon-btn subtle"
            aria-label={l('Skip tour', 'Lewati tur')}
            onClick={onSkip}
          >
            <X size={15} />
          </button>
        </div>

        <p>{language === 'id' ? step.bodyId : step.bodyEn}</p>

        <div className="tour-progress-dots" aria-hidden="true">
          {PRODUCT_TOUR_STEPS.map((s, idx) => (
            <span
              key={s.id}
              className={cx(
                'tour-progress-dot',
                idx === stepIndex && 'is-active',
                idx < stepIndex && 'is-done',
              )}
            />
          ))}
        </div>

        <div className="tour-actions">
          <button type="button" className="ob-quiet-btn" onClick={onSkip}>
            {l('Skip tour', 'Lewati tur')}
          </button>
          <div className="tour-actions-nav">
            <Button variant="outline" disabled={isFirst} onClick={() => setStepIndex(i => Math.max(0, i - 1))}>
              <ChevronLeft size={14} /> {l('Back', 'Kembali')}
            </Button>
            <Button
              variant="solid"
              onClick={() => (isLast ? onComplete() : setStepIndex(i => i + 1))}
            >
              {isLast ? l('Finish', 'Selesai') : l('Next', 'Lanjut')}
              {!isLast && <ChevronRight size={14} />}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
