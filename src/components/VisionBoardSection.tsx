import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Compass, Link2 } from 'lucide-react';
import { Plus, Search, Settings2, Trash2, Upload } from './Icon';
import { VisionBoardModal, type VisionModalTab } from './VisionBoardModal';
import { useLanguage } from '../context/LanguageContext';
import { createId } from '../services/appStore';
import {
  deleteVisionBoardItemFromCloud,
  loadVisionBoardFromCloud,
  MAX_VISION_BOARD_ITEMS,
  readLocalVisionBoard,
  saveVisionBoardItemToCloud,
  updateVisionBoardItemInCloud,
  writeLocalVisionBoard,
} from '../services/visionBoardService';
import type { AppData, VisionBoardItem, VisionBoardSourceType } from '../types';
import { computeJourneyProgress } from '../utils/journeyProgress';
import './vision-board.css';

interface VisionBoardSectionProps {
  data: AppData;
  today: string;
  userId?: string | null;
  focusedGoalId?: string | null;
  onFocusGoal: (goalId: string) => void;
  onOpenUltimateGoal?: () => void;
}

type FilterKey = { kind: 'all' } | { kind: 'goals' } | { kind: 'pillar'; value: string };

interface BentoSlot {
  cols: number;
  rows: number;
  shape: 'panoramic' | 'landscape' | 'wide' | 'square' | 'portrait' | 'strip';
}

// Each pattern packs flush into an exact 12-column × 2-row horizontal band (24 cells, zero orphan holes).
const BENTO_PATTERNS: Record<'p1' | 'p2' | 'p3' | 'p4' | 'p5a' | 'p5b' | 'p6', readonly BentoSlot[]> = {
  p1: [{ cols: 12, rows: 2, shape: 'panoramic' }],
  p2: [
    { cols: 7, rows: 2, shape: 'landscape' },
    { cols: 5, rows: 2, shape: 'wide' },
  ],
  p3: [
    { cols: 5, rows: 2, shape: 'landscape' },
    { cols: 4, rows: 2, shape: 'square' },
    { cols: 3, rows: 2, shape: 'portrait' },
  ],
  p4: [
    { cols: 4, rows: 2, shape: 'square' },
    { cols: 5, rows: 2, shape: 'landscape' },
    { cols: 3, rows: 1, shape: 'strip' },
    { cols: 3, rows: 1, shape: 'strip' },
  ],
  p5a: [
    { cols: 4, rows: 2, shape: 'landscape' },
    { cols: 2, rows: 2, shape: 'portrait' },
    { cols: 3, rows: 1, shape: 'strip' },
    { cols: 3, rows: 2, shape: 'square' },
    { cols: 3, rows: 1, shape: 'strip' },
  ],
  p5b: [
    { cols: 3, rows: 2, shape: 'square' },
    { cols: 4, rows: 2, shape: 'landscape' },
    { cols: 3, rows: 1, shape: 'strip' },
    { cols: 2, rows: 2, shape: 'portrait' },
    { cols: 3, rows: 1, shape: 'strip' },
  ],
  p6: [
    { cols: 4, rows: 2, shape: 'landscape' },
    { cols: 2, rows: 2, shape: 'portrait' },
    { cols: 3, rows: 1, shape: 'strip' },
    { cols: 3, rows: 1, shape: 'strip' },
    { cols: 3, rows: 1, shape: 'strip' },
    { cols: 3, rows: 1, shape: 'strip' },
  ],
};

function buildBentoSlots(count: number): BentoSlot[] {
  const slots: BentoSlot[] = [];
  let remaining = count;
  let band = 0;

  while (remaining > 0) {
    if (remaining === 1) {
      slots.push(...BENTO_PATTERNS.p1);
      remaining -= 1;
    } else if (remaining === 2) {
      slots.push(...BENTO_PATTERNS.p2);
      remaining -= 2;
    } else if (remaining === 3) {
      slots.push(...BENTO_PATTERNS.p3);
      remaining -= 3;
    } else if (remaining === 4) {
      slots.push(...BENTO_PATTERNS.p4);
      remaining -= 4;
    } else if (remaining === 6) {
      slots.push(...BENTO_PATTERNS.p6);
      remaining -= 6;
    } else if (remaining === 7) {
      slots.push(...BENTO_PATTERNS.p4, ...BENTO_PATTERNS.p3);
      remaining -= 7;
    } else {
      slots.push(...(band % 2 === 0 ? BENTO_PATTERNS.p5a : BENTO_PATTERNS.p5b));
      remaining -= 5;
      band += 1;
    }
  }
  return slots;
}

const SHORT_PILLAR_RULES: readonly [RegExp, string][] = [
  [/wealth|financ|money|income|asset|invest|keuangan|kekayaan|finansial/i, 'Wealth'],
  [/educat|learn|study|degree|school|academic|knowledge|belajar|pendidikan|kuliah/i, 'Education'],
  [/venture|startup|business|compan|founder|entrepren|bisnis|usaha/i, 'Ventures'],
  [/career|work|profession|karier|karir/i, 'Career'],
  [/health|fit|wellness|body|endurance|athlet|marathon|gym|sleep|kesehatan|fisik|olahraga/i, 'Health'],
  [/family|parent|home|marriage|child|kids|keluarga|rumah/i, 'Family'],
  [/relation|social|community|friend|love|partner|sosial|hubungan|teman/i, 'People'],
  [/creativ|art|design|music|craft|writ|kreativ|seni|karya/i, 'Craft'],
  [/spirit|mind|mental|peace|calm|faith|meditat|spiritual|jiwa|tenang/i, 'Mind'],
  [/travel|adventur|explor|freedom|world|perjalanan|kebebasan/i, 'Freedom'],
  [/impact|servic|give|legacy|contribut|dampak|kontribusi/i, 'Impact'],
];

const TRAILING_STOP_WORDS = new Set(['&', 'and', 'of', 'for', 'the', 'in', 'to', 'with', 'or', 'dan', 'untuk', 'di']);

function getShortPillarLabel(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  const words = cleaned.split(' ');
  if (words.length <= 2 && cleaned.length <= 16) return cleaned;

  for (const [pattern, short] of SHORT_PILLAR_RULES) {
    if (pattern.test(cleaned)) return short;
  }

  const picked = words.slice(0, 2);
  while (picked.length > 1 && TRAILING_STOP_WORDS.has(picked[picked.length - 1].toLocaleLowerCase())) {
    picked.pop();
  }
  const candidate = picked.join(' ').replace(/[,:;·\-–—/]+$/, '');
  if (candidate.length <= 18) return candidate;
  return picked[0].replace(/[,:;·\-–—/]+$/, '');
}

export function VisionBoardSection({
  data,
  today,
  userId,
  focusedGoalId,
  onFocusGoal,
  onOpenUltimateGoal,
}: VisionBoardSectionProps) {
  const { l } = useLanguage();
  const scope = userId ?? 'guest';

  const [items, setItems] = useState<VisionBoardItem[]>(() => readLocalVisionBoard(scope));
  const [filter, setFilter] = useState<FilterKey>({ kind: 'all' });
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<VisionModalTab>('upload');
  const [editingItem, setEditingItem] = useState<VisionBoardItem | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Set<string>>(() => new Set());
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const deleteArmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (deleteArmTimerRef.current !== null) {
        window.clearTimeout(deleteArmTimerRef.current);
      }
    };
  }, []);

  // Load cached items instantly on account switch, then sync once from Firestore for signed-in owners
  useEffect(() => {
    setItems(readLocalVisionBoard(scope));
    setNotice('');
    if (!userId) return;

    let cancelled = false;
    loadVisionBoardFromCloud(userId)
      .then(cloudItems => {
        if (cancelled) return;
        setItems(cloudItems);
        writeLocalVisionBoard(scope, cloudItems);
      })
      .catch(() => {
        if (!cancelled) {
          setNotice(l('Showing locally cached vision board.', 'Menampilkan papan visi tersimpan lokal.'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [l, scope, userId]);

  const persistLocal = useCallback(
    (next: VisionBoardItem[]) => {
      const ok = writeLocalVisionBoard(scope, next);
      if (!ok) {
        setNotice(
          userId
            ? l('Synced to cloud (local browser cache is full).', 'Tersinkron ke cloud (cache browser penuh).')
            : l('Browser storage is full. Try using smaller images or image links.', 'Penyimpanan browser penuh. Gunakan gambar lebih kecil atau tautan gambar.'),
        );
      } else {
        setNotice('');
      }
    },
    [l, scope, userId],
  );

  // Map goalId -> live summit progress (same math as PursuitWorldView!)
  const goalProgressMap = useMemo(() => {
    const map = new Map<string, { title: string; pct: number; isMain: boolean; status: string }>();
    for (const goal of data.goals) {
      const j = computeJourneyProgress(
        goal,
        data.projects,
        data.tasks,
        data.habits,
        data.habitLogs,
        today,
        data.dailyHabitStepsBackfilledAt
          ? (data.dailyHabitSteps?.[goal.id] ?? {})
          : data.dailyHabitSteps?.[goal.id],
      );
      map.set(goal.id, {
        title: goal.title,
        pct: goal.status === 'completed' ? 100 : Math.round(j.position * 100),
        isMain: Boolean(goal.isMainSummit),
        status: goal.status,
      });
    }
    return map;
  }, [data.dailyHabitSteps, data.dailyHabitStepsBackfilledAt, data.goals, data.habitLogs, data.habits, data.projects, data.tasks, today]);

  const pillars = useMemo(() => {
    const configured = data.ultimateGoal?.pillars ?? [];
    const used = items.map(item => item.pillar).filter((p): p is string => Boolean(p && p.trim()));
    return [...new Set([...configured, ...used])];
  }, [data.ultimateGoal?.pillars, items]);

  const pillarLabels = useMemo(() => {
    const counts = new Map<string, number>();
    const base = new Map<string, string>();
    for (const p of pillars) {
      const label = getShortPillarLabel(p);
      base.set(p, label);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const resolved = new Map<string, string>();
    for (const p of pillars) {
      const label = base.get(p) ?? p;
      if ((counts.get(label) ?? 0) > 1) {
        const distinct = p
          .trim()
          .split(/\s+/)
          .filter(w => !TRAILING_STOP_WORDS.has(w.toLocaleLowerCase()))
          .slice(0, 2)
          .join(' ');
        resolved.set(p, distinct || label);
      } else {
        resolved.set(p, label);
      }
    }
    return resolved;
  }, [pillars]);

  const hasGoalLinkedItems = useMemo(() => items.some(item => Boolean(item.goalId && goalProgressMap.has(item.goalId))), [goalProgressMap, items]);

  const visibleItems = useMemo(() => {
    if (filter.kind === 'all') return items;
    if (filter.kind === 'goals') return items.filter(item => Boolean(item.goalId && goalProgressMap.has(item.goalId)));
    return items.filter(item => item.pillar === filter.value);
  }, [filter, goalProgressMap, items]);

  const bentoSlots = useMemo(() => buildBentoSlots(visibleItems.length), [visibleItems.length]);

  const openAddModal = (tab: VisionModalTab = 'upload') => {
    if (items.length >= MAX_VISION_BOARD_ITEMS) {
      setNotice(l(`Limit reached (${MAX_VISION_BOARD_ITEMS} visuals). Remove one to add more.`, `Batas tercapai (${MAX_VISION_BOARD_ITEMS} gambar). Hapus satu untuk menambah lagi.`));
      return;
    }
    setEditingItem(null);
    setModalTab(tab);
    setModalOpen(true);
  };

  const openEditModal = (item: VisionBoardItem) => {
    setArmedDeleteId(null);
    setEditingItem(item);
    setModalOpen(true);
  };

  const handleSaveNew = async (payload: {
    imageUrl: string;
    sourceType: VisionBoardSourceType;
    sourceUrl?: string;
    attribution?: string;
    caption?: string;
    goalId: string | null;
    pillar?: string;
  }) => {
    const nextOrder = items.reduce((max, item) => Math.max(max, item.order), -1) + 1;
    const nowIso = new Date().toISOString();
    const newItem: VisionBoardItem = {
      id: `vb_${createId()}`,
      imageUrl: payload.imageUrl,
      sourceType: payload.sourceType,
      order: nextOrder,
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(payload.sourceUrl ? { sourceUrl: payload.sourceUrl } : {}),
      ...(payload.attribution ? { attribution: payload.attribution } : {}),
      ...(payload.caption ? { caption: payload.caption } : {}),
      ...(payload.goalId !== null ? { goalId: payload.goalId } : { goalId: null }),
      ...(payload.pillar ? { pillar: payload.pillar } : {}),
    };

    const nextItems = [...items, newItem];
    setItems(nextItems);
    persistLocal(nextItems);

    if (userId) {
      try {
        await saveVisionBoardItemToCloud(userId, newItem);
      } catch {
        setItems(items);
        persistLocal(items);
        throw new Error(l('Could not save to cloud. Check your connection and try again.', 'Gagal menyimpan ke cloud. Periksa koneksi Anda lalu coba lagi.'));
      }
    }
  };

  const handleUpdateItem = async (
    itemId: string,
    patch: { caption: string; goalId: string | null; pillar: string },
  ) => {
    const nowIso = new Date().toISOString();
    const previous = items;
    const nextItems = items.map(item =>
      item.id === itemId
        ? {
            ...item,
            caption: patch.caption || undefined,
            goalId: patch.goalId,
            pillar: patch.pillar || undefined,
            updatedAt: nowIso,
          }
        : item,
    );
    setItems(nextItems);
    persistLocal(nextItems);

    if (userId) {
      try {
        await updateVisionBoardItemInCloud(userId, itemId, {
          caption: patch.caption,
          goalId: patch.goalId,
          pillar: patch.pillar,
          updatedAt: nowIso,
        });
      } catch {
        setItems(previous);
        persistLocal(previous);
        throw new Error(l('Could not update this visual in the cloud.', 'Gagal memperbarui gambar ini di cloud.'));
      }
    }
  };

  const handleMoveItem = (itemId: string, direction: -1 | 1) => {
    const idx = items.findIndex(item => item.id === itemId);
    const target = idx + direction;
    if (idx < 0 || target < 0 || target >= items.length) return;

    const reordered = [...items];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(target, 0, moved);
    const nowIso = new Date().toISOString();
    const normalized = reordered.map((item, i) => ({ ...item, order: i, updatedAt: nowIso }));

    setItems(normalized);
    persistLocal(normalized);
    setEditingItem(normalized[target]);

    if (userId) {
      const a = normalized[idx];
      const b = normalized[target];
      void Promise.all([
        updateVisionBoardItemInCloud(userId, a.id, { order: a.order, updatedAt: nowIso }),
        updateVisionBoardItemInCloud(userId, b.id, { order: b.order, updatedAt: nowIso }),
      ]).catch(() => {
        setNotice(l('Order saved locally; cloud sync will retry next time.', 'Urutan tersimpan lokal; sinkronisasi cloud tertunda.'));
      });
    }
  };

  const handleDeleteItem = (itemId: string) => {
    const previous = items;
    const nextItems = items.filter(item => item.id !== itemId);
    setArmedDeleteId(null);
    setItems(nextItems);
    persistLocal(nextItems);

    if (userId) {
      void deleteVisionBoardItemFromCloud(userId, itemId).catch(() => {
        setItems(previous);
        persistLocal(previous);
        setNotice(l('Could not remove visual from cloud.', 'Gagal menghapus gambar dari cloud.'));
      });
    }
  };

  const handleQuickDeleteClick = (itemId: string) => {
    if (armedDeleteId === itemId) {
      if (deleteArmTimerRef.current !== null) {
        window.clearTimeout(deleteArmTimerRef.current);
        deleteArmTimerRef.current = null;
      }
      handleDeleteItem(itemId);
      return;
    }
    if (deleteArmTimerRef.current !== null) {
      window.clearTimeout(deleteArmTimerRef.current);
    }
    setArmedDeleteId(itemId);
    deleteArmTimerRef.current = window.setTimeout(() => {
      deleteArmTimerRef.current = null;
      setArmedDeleteId(prev => (prev === itemId ? null : prev));
    }, 3200);
  };

  const ultimateStatement = data.ultimateGoal?.statement?.trim();
  const editingIndex = editingItem ? items.findIndex(i => i.id === editingItem.id) : -1;
  const showSparsePrompt = visibleItems.length > 0 && visibleItems.length < 3;
  const activeFilterName =
    filter.kind === 'pillar'
      ? (pillarLabels.get(filter.value) ?? getShortPillarLabel(filter.value))
      : filter.kind === 'goals'
        ? l('Goals', 'Tujuan')
        : l('your board', 'papan visimu');

  return (
    <section className="vb-section" aria-label={l('Vision board', 'Papan visi')}>
      <header className="vb-header">
        <div className="vb-head-copy">
          <div className="vb-eyebrow">
            <span>{l('Vision board', 'Papan visi')}</span>
            <span className="vb-eyebrow-extra" aria-hidden="true">·</span>
            <span className="vb-eyebrow-extra">{l('Overview of everything', 'Gambaran besar')}</span>
            {items.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="vb-count">{items.length}</span>
              </>
            )}
          </div>
          {onOpenUltimateGoal ? (
            <button
              type="button"
              className="vb-anchor-btn"
              onClick={onOpenUltimateGoal}
              title={ultimateStatement || l('Set your Ultimate Goal', 'Tetapkan Tujuan Akhirmu')}
            >
              <span>
                {ultimateStatement || l('Define the life every peak is building toward.', 'Tetapkan kehidupan yang ingin dibangun oleh setiap puncak.')}
              </span>
            </button>
          ) : (
            ultimateStatement && (
              <div className="vb-anchor-btn is-static">
                <span>{ultimateStatement}</span>
              </div>
            )
          )}
        </div>

        <div className="vb-head-actions">
          <button
            type="button"
            className="vb-add-btn"
            onClick={() => openAddModal('upload')}
          >
            <Plus size={13} aria-hidden="true" />
            <span>{l('Add visual', 'Tambah gambar')}</span>
          </button>
        </div>
      </header>

      {items.length > 0 && (pillars.length > 0 || hasGoalLinkedItems) && (
        <div className="vb-filters" role="tablist" aria-label={l('Filter vision board', 'Saring papan visi')}>
          <button
            type="button"
            role="tab"
            aria-selected={filter.kind === 'all'}
            className={`vb-filter-btn${filter.kind === 'all' ? ' is-active' : ''}`}
            onClick={() => setFilter({ kind: 'all' })}
          >
            {l('All', 'Semua')}
          </button>
          {hasGoalLinkedItems && (
            <button
              type="button"
              role="tab"
              aria-selected={filter.kind === 'goals'}
              className={`vb-filter-btn${filter.kind === 'goals' ? ' is-active' : ''}`}
              onClick={() => setFilter({ kind: 'goals' })}
            >
              {l('Goals', 'Tujuan')}
            </button>
          )}
          {pillars.map(p => {
            const shortLabel = pillarLabels.get(p) ?? getShortPillarLabel(p);
            return (
              <button
                key={p}
                type="button"
                role="tab"
                title={p}
                aria-selected={filter.kind === 'pillar' && filter.value === p}
                className={`vb-filter-btn${filter.kind === 'pillar' && filter.value === p ? ' is-active' : ''}`}
                onClick={() => setFilter({ kind: 'pillar', value: p })}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>
      )}

      {visibleItems.length > 0 ? (
        <>
          <div className="vb-bento" role="list" aria-label={l('Vision collage', 'Kolase visi')}>
            {visibleItems.map((item, idx) => {
              const slot = bentoSlots[idx] ?? { cols: 4, rows: 2, shape: 'square' as const };
              const linkedGoal = item.goalId ? goalProgressMap.get(item.goalId) : undefined;
              const isFocused = Boolean(item.goalId && focusedGoalId && item.goalId === focusedGoalId);
              const isConquered = linkedGoal?.status === 'completed';
              const isDeleteArmed = armedDeleteId === item.id;
              const isStrip = slot.shape === 'strip';

              return (
                <article
                  key={item.id}
                  role="listitem"
                  className={[
                    'vb-tile',
                    `vb-col-${slot.cols}`,
                    `vb-row-${slot.rows}`,
                    `vb-shape-${slot.shape}`,
                    linkedGoal ? 'is-goal' : 'is-inspiration',
                    isFocused ? 'is-focused' : '',
                  ].filter(Boolean).join(' ')}
                >
                  <button
                    type="button"
                    className="vb-tile-hit"
                    onClick={() => {
                      if (linkedGoal && item.goalId) onFocusGoal(item.goalId);
                      else openEditModal(item);
                    }}
                    aria-label={
                      linkedGoal
                        ? l(`Focus ${linkedGoal.title} summit (${linkedGoal.pct}%)`, `Fokus puncak ${linkedGoal.title} (${linkedGoal.pct}%)`)
                        : item.caption || l('Edit vision tile', 'Ubah gambar visi')
                    }
                  >
                    {failedImageIds.has(item.id) ? (
                      <div className="vb-tile-fallback" aria-hidden="true">
                        <span>{l('Image unavailable', 'Gambar tidak tersedia')}</span>
                      </div>
                    ) : (
                      <img
                        src={item.imageUrl}
                        alt={item.caption || linkedGoal?.title || item.pillar || l('Vision board image', 'Gambar papan visi')}
                        className="vb-tile-img"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={() => {
                          setFailedImageIds(prev => {
                            if (prev.has(item.id)) return prev;
                            const next = new Set(prev);
                            next.add(item.id);
                            return next;
                          });
                        }}
                      />
                    )}
                    <div className="vb-tile-vignette" aria-hidden="true" />

                    {/* Borderless editorial bottom-left micro-text for pure inspiration tiles */}
                    {item.caption && !linkedGoal && (
                      <div className="vb-caption-dock">
                        <span className="vb-caption-micro">{item.caption}</span>
                      </div>
                    )}

                    {/* Short pillar label for pure inspiration tiles without caption */}
                    {!linkedGoal && !item.caption && item.pillar && (
                      <div className="vb-caption-dock">
                        <span className="vb-caption-micro is-quiet">
                          {pillarLabels.get(item.pillar) ?? getShortPillarLabel(item.pillar)}
                        </span>
                      </div>
                    )}

                    {/* Borderless editorial overlay + flush 2px bottom progress bar on goal-linked tiles */}
                    {linkedGoal && (
                      <>
                        <div className="vb-goal-overlay">
                          {item.caption && !isStrip && (
                            <span className="vb-goal-caption">{item.caption}</span>
                          )}
                          <div className="vb-goal-row">
                            <span className="vb-goal-title">
                              {isFocused ? `${l('Active', 'Aktif')} · ` : ''}
                              {linkedGoal.title}
                            </span>
                            <span className={`vb-goal-pct${isConquered ? ' is-done' : ''}`}>
                              {isConquered ? l('Done', 'Tercapai') : `${linkedGoal.pct}%`}
                            </span>
                          </div>
                        </div>
                        <div className="vb-tile-track" aria-hidden="true">
                          <span
                            className={`vb-tile-fill${isConquered ? ' is-done' : ''}`}
                            style={{ width: `${Math.max(linkedGoal.pct > 0 ? 4 : 0, linkedGoal.pct)}%` }}
                          />
                        </div>
                      </>
                    )}
                  </button>

                  {/* Hover / focus quick action bar (switch Summit peak, edit/link goal, remove) */}
                  <div className="vb-quick-actions" role="group" aria-label={l('Visual actions', 'Aksi gambar')}>
                    {linkedGoal && item.goalId && (
                      <button
                        type="button"
                        className={`vb-action-btn${isFocused ? ' is-active' : ''}`}
                        title={isFocused ? l('Currently on Summit', 'Sedang aktif di Puncak') : l('Switch Summit peak', 'Pindah puncak Summit')}
                        aria-label={l(`Switch Summit to ${linkedGoal.title}`, `Pindah Summit ke ${linkedGoal.title}`)}
                        onClick={e => {
                          e.stopPropagation();
                          onFocusGoal(item.goalId!);
                        }}
                      >
                        <Compass size={12} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="vb-action-btn"
                      aria-label={l('Edit visual', 'Ubah gambar')}
                      title={l('Edit or link goal', 'Ubah atau tautkan tujuan')}
                      onClick={e => {
                        e.stopPropagation();
                        openEditModal(item);
                      }}
                    >
                      <Settings2 size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`vb-action-btn is-danger${isDeleteArmed ? ' is-armed' : ''}`}
                      aria-label={
                        isDeleteArmed
                          ? l('Confirm remove visual', 'Konfirmasi hapus gambar')
                          : l('Remove visual', 'Hapus gambar')
                      }
                      title={
                        isDeleteArmed
                          ? l('Click again to remove', 'Klik lagi untuk menghapus')
                          : l('Remove visual', 'Hapus gambar')
                      }
                      onClick={e => {
                        e.stopPropagation();
                        handleQuickDeleteClick(item.id);
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      {isDeleteArmed && <span className="vb-action-confirm">{l('Remove?', 'Hapus?')}</span>}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {showSparsePrompt && (
            <div className="vb-sparse-prompt" role="note">
              <span>
                {l(
                  `Drop another pin or upload a photo to fill out ${activeFilterName}.`,
                  `Tambahkan tautan atau unggah foto untuk melengkapi ${activeFilterName}.`,
                )}
              </span>
              <div className="vb-sparse-actions">
                <button type="button" className="vb-inline-cta" onClick={() => openAddModal('upload')}>
                  <Upload size={12} aria-hidden="true" />
                  <span>{l('Upload', 'Unggah')}</span>
                </button>
                <button type="button" className="vb-inline-cta" onClick={() => openAddModal('link')}>
                  <Link2 size={12} aria-hidden="true" />
                  <span>{l('Pinterest / URL', 'Pinterest / URL')}</span>
                </button>
              </div>
            </div>
          )}
        </>
      ) : items.length > 0 ? (
        <div className="vb-empty">
          <div className="vb-empty-copy">
            <strong>{l('No visuals in this filter yet.', 'Belum ada gambar di filter ini.')}</strong>
            <small>{l('Drop a pin, upload a photo, or switch back to All to fill out this view.', 'Tambahkan tautan, unggah foto, atau kembali ke Semua untuk melengkapi tampilan ini.')}</small>
          </div>
          <div className="vb-empty-actions">
            <button type="button" className="vb-ghost-btn" onClick={() => openAddModal('upload')}>
              <Upload size={13} aria-hidden="true" />
              <span>{l('Upload', 'Unggah')}</span>
            </button>
            <button type="button" className="vb-ghost-btn" onClick={() => openAddModal('link')}>
              <Link2 size={13} aria-hidden="true" />
              <span>{l('Pinterest / URL', 'Pinterest / URL')}</span>
            </button>
            <button type="button" className="vb-ghost-btn" onClick={() => setFilter({ kind: 'all' })}>
              <span>{l('Show all', 'Tampilkan semua')}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="vb-empty">
          <div className="vb-empty-copy">
            <strong>{l('Keep your destination in plain sight.', 'Jaga tujuanmu tetap di depan mata.')}</strong>
            <small>
              {l(
                'Pin images from your camera roll, Pinterest links, or stock search—each one ties back to your Goals and Ultimate Goal.',
                'Sematkan gambar dari perangkat, tautan Pinterest, atau pencarian foto—masing-masing terhubung ke Tujuan dan Tujuan Akhirmu.',
              )}
            </small>
          </div>
          <div className="vb-empty-actions">
            <button type="button" className="vb-ghost-btn" onClick={() => openAddModal('upload')}>
              <Upload size={13} aria-hidden="true" />
              <span>{l('Upload', 'Unggah')}</span>
            </button>
            <button type="button" className="vb-ghost-btn" onClick={() => openAddModal('link')}>
              <Link2 size={13} aria-hidden="true" />
              <span>{l('Pinterest / URL', 'Pinterest / URL')}</span>
            </button>
            <button type="button" className="vb-ghost-btn" onClick={() => openAddModal('search')}>
              <Search size={13} aria-hidden="true" />
              <span>{l('Search', 'Cari')}</span>
            </button>
          </div>
        </div>
      )}

      {notice && <div className="vb-notice" role="status">{notice}</div>}

      {modalOpen && (
        <VisionBoardModal
          initialTab={modalTab}
          editingItem={editingItem}
          canMoveLeft={editingIndex > 0}
          canMoveRight={editingIndex >= 0 && editingIndex < items.length - 1}
          isSignedIn={Boolean(userId)}
          goals={data.goals}
          ultimateGoal={data.ultimateGoal}
          onClose={() => {
            setModalOpen(false);
            setEditingItem(null);
          }}
          onSaveNew={handleSaveNew}
          onUpdateItem={handleUpdateItem}
          onMoveItem={handleMoveItem}
          onDeleteItem={handleDeleteItem}
        />
      )}
    </section>
  );
}
