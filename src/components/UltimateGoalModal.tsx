import { useState, type FormEvent } from 'react';
import { Compass } from 'lucide-react';
import { ArrowUpRight, Check, CheckCircle2, Plus, Sparkles } from './Icon';
import { Button, Field, Modal } from './ui';
import { useLanguage } from '../context/LanguageContext';
import type { Goal, UltimateGoal } from '../types';

interface UltimateGoalModalProps {
  ultimateGoal?: UltimateGoal;
  goals: Goal[];
  onClose: () => void;
  onSave: (next: UltimateGoal | undefined) => void;
  onEditGoal: (id: string) => void;
  onAddGoal: () => void;
}

function parsePillars(raw: string): string[] {
  return [...new Set(
    raw
      .split(/[,\n]+/)
      .map(item => item.trim().slice(0, 40))
      .filter(Boolean),
  )].slice(0, 6);
}

export function UltimateGoalModal({
  ultimateGoal,
  goals,
  onClose,
  onSave,
  onEditGoal,
  onAddGoal,
}: UltimateGoalModalProps) {
  const { l } = useLanguage();
  const hasSaved = Boolean(ultimateGoal && (ultimateGoal.statement.trim() || ultimateGoal.pillars.length > 0));
  const [editing, setEditing] = useState(!hasSaved);
  const [statement, setStatement] = useState(ultimateGoal?.statement ?? '');
  const [pillarsText, setPillarsText] = useState(ultimateGoal?.pillars.join(', ') ?? '');

  const activeGoals = goals.filter(g => g.status === 'active');
  const completedGoals = goals.filter(g => g.status === 'completed');
  const previewPillars = parsePillars(pillarsText);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanStatement = statement.trim().slice(0, 400);
    const cleanPillars = parsePillars(pillarsText);
    if (!cleanStatement && cleanPillars.length === 0) {
      onSave(undefined);
    } else {
      onSave({
        statement: cleanStatement,
        pillars: cleanPillars,
        updatedAt: new Date().toISOString(),
      });
    }
    onClose();
  };

  return (
    <Modal
      eyebrow={l('horizon · no deadline · no percentage', 'cakrawala · tanpa tenggat · tanpa persentase')}
      title={l('Ultimate Goal', 'Tujuan Akhir')}
      onClose={onClose}
      className="max-w-xl"
    >
      {editing ? (
        <form className="editor-form" onSubmit={handleSubmit} noValidate>
          <p className="text-[13px] leading-relaxed text-[#9ba3b0]">
            {l(
              'Define the highest horizon your smaller goals serve. It stays above your daily progress math so every climb has a reason.',
              'Tetapkan cakrawala tertinggi yang dilayani tujuan-tujuan kecilmu. Ini berada di atas hitungan progres harian agar setiap pendakian punya arah.',
            )}
          </p>
          <Field label={l('Your Ultimate Goal statement', 'Pernyataan Tujuan Akhir')}>
            <textarea
              autoFocus
              rows={3}
              maxLength={400}
              value={statement}
              onChange={e => setStatement(e.target.value)}
              placeholder={l('Describe the life or calling you are climbing toward...', 'Gambarkan kehidupan atau panggilan yang sedang kamu tuju...')}
            />
          </Field>
          <Field label={l('Core pillars (comma separated, up to 6)', 'Pilar utama (pisahkan koma, maks 6)')}>
            <input
              type="text"
              value={pillarsText}
              onChange={e => setPillarsText(e.target.value)}
              placeholder={l('e.g. Health, Craft, Family, Contribution', 'mis. Kesehatan, Karya, Keluarga, Kontribusi')}
            />
          </Field>
          {previewPillars.length > 0 && (
            <div className="flex flex-wrap gap-1.5" aria-label={l('Pillar preview', 'Pratinjau pilar')}>
              {previewPillars.map(pillar => (
                <span
                  key={pillar}
                  className="rounded-full border border-white/15 bg-white/[0.04] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-[#f5f5f3]"
                >
                  {pillar}
                </span>
              ))}
            </div>
          )}
          <div className="modal-actions">
            {hasSaved && (
              <Button
                variant="danger"
                className="modal-delete-left"
                onClick={() => {
                  onSave(undefined);
                  onClose();
                }}
              >
                {l('Clear', 'Hapus')}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => (hasSaved ? setEditing(false) : onClose())}
            >
              {l('Cancel', 'Batal')}
            </Button>
            <Button variant="solid" type="submit">
              <Check size={15} /> {l('Save Ultimate Goal', 'Simpan Tujuan Akhir')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="rounded-2xl border border-white/12 bg-white/[0.025] p-5">
            <div className="mb-2 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#9ba3b0]">
              <Compass size={13} className="text-[#f5f5f3]/80" aria-hidden="true" />
              <span>{l('The highest horizon', 'Cakrawala tertinggi')}</span>
            </div>
            <p className="font-[family-name:var(--font-editorial)] text-[clamp(24px,3.6vw,32px)] leading-[1.12] tracking-[-0.02em] text-[#f5f5f3]">
              {ultimateGoal?.statement || l('Guided by your chosen pillars.', 'Dipandu oleh pilar pilihanmu.')}
            </p>
            {ultimateGoal && ultimateGoal.pillars.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {ultimateGoal.pillars.map(pillar => (
                  <span
                    key={pillar}
                    className="rounded-full border border-white/14 bg-white/[0.04] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-[#f5f5f3]/90"
                  >
                    {pillar}
                  </span>
                ))}
              </div>
            )}
          </div>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#9ba3b0]">
                {l('Active climbs leading here', 'Pendakian aktif menuju ke sini')} ({activeGoals.length})
              </span>
              <button
                type="button"
                className="text-action"
                onClick={() => {
                  onClose();
                  onAddGoal();
                }}
              >
                <Plus size={12} /> {l('Add goal', 'Tambah tujuan')}
              </button>
            </div>
            {activeGoals.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {activeGoals.map(goal => (
                  <button
                    key={goal.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onEditGoal(goal.id);
                    }}
                    className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-2.5 text-left transition hover:border-[#d4ff3a]/45 hover:bg-white/[0.04]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium text-[#f5f5f3]">
                        {goal.title}
                      </div>
                      <div className="mt-0.5 text-[11.5px] leading-snug text-[#9ba3b0]">
                        {goal.ultimateLink
                          ? goal.ultimateLink
                          : goal.outcome || l('No connection note added yet.', 'Belum ada catatan keterkaitan.')}
                      </div>
                    </div>
                    <ArrowUpRight size={14} className="mt-0.5 shrink-0 text-[#9ba3b0]" aria-hidden="true" />
                  </button>
                ))}
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-white/12 px-3.5 py-3 text-[12.5px] text-[#9ba3b0]">
                {l(
                  'Add a concrete goal with a deadline to start climbing toward this horizon.',
                  'Tambahkan tujuan konkret dengan tenggat untuk mulai mendaki menuju cakrawala ini.',
                )}
              </p>
            )}
          </section>

          {completedGoals.length > 0 && (
            <section className="flex flex-col gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#9ba3b0]">
                {l('Summits conquered', 'Puncak yang telah tercapai')} ({completedGoals.length})
              </span>
              <div className="flex flex-col gap-1.5">
                {completedGoals.map(goal => (
                  <button
                    key={goal.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onEditGoal(goal.id);
                    }}
                    className="flex items-center gap-2.5 rounded-xl border border-[#d4ff3a]/22 bg-[#d4ff3a]/[0.05] px-3.5 py-2 text-left text-[13px] text-[#f5f5f3] transition hover:border-[#d4ff3a]/45"
                  >
                    <CheckCircle2 size={14} className="shrink-0 text-[#d4ff3a]" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{goal.title}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <div className="modal-actions">
            <Button variant="outline" onClick={() => setEditing(true)}>
              <Sparkles size={14} /> {l('Edit Ultimate Goal', 'Ubah Tujuan Akhir')}
            </Button>
            <Button variant="solid" onClick={onClose}>
              {l('Done', 'Selesai')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
