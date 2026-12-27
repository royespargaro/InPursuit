import { ArrowUpRight, CalendarDays, Check, CheckCircle2, FileInput, Plus, Settings2, Trash2 } from '../components/Icon';
import { Button, cx, Empty, Progress, SectionTitle, shortDate } from '../components/ui';
import { useLanguage } from '../context/LanguageContext';
import type { Goal, LifeArea, Project, Task, UltimateGoal } from '../types';
import { getGoalProgress } from '../utils/intelligence';

interface GoalsViewProps {
  goals: Goal[];
  lifeAreas: LifeArea[];
  projects: Project[];
  tasks: Task[];
  ultimateGoal?: UltimateGoal;
  onOpenUltimateGoal?: () => void;
  onAdd: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string, title: string) => void;
  onManageAreas: () => void;
  onOpenImportPlan?: () => void;
  onToggleCriterion?: (goalId: string, criterionId: string) => void;
}

export function GoalsView({
  goals,
  lifeAreas,
  projects,
  tasks,
  ultimateGoal,
  onOpenUltimateGoal,
  onAdd,
  onEdit,
  onDelete,
  onManageAreas,
  onOpenImportPlan,
  onToggleCriterion,
}: GoalsViewProps) {
  const { locale, l } = useLanguage();
  const active = goals.filter(g => g.status === 'active');
  const inactive = goals.filter(g => g.status !== 'active');
  const goalStatusLabel = (status: Goal['status']) =>
    status === 'completed'
      ? l('completed', 'selesai')
      : status === 'archived'
        ? l('archived', 'diarsipkan')
        : l('active', 'aktif');

  return (
    <div className="view-stack" data-tour="goals-view">
      <SectionTitle
        eyebrow={l('direction · outcomes', 'arah · hasil')}
        title={l('Goals', 'Tujuan')}
        subtitle={l('A goal defines the result. Projects and tasks define the work that gets you there.', 'Tujuan menetapkan hasil akhir. Proyek dan tugas menentukan langkah nyata menuju ke sana.')}
      >
        <div className="project-title-actions">
          {onOpenImportPlan && (
            <Button variant="outline" onClick={onOpenImportPlan}><FileInput size={14} /> {l('Import plan', 'Impor rencana')}</Button>
          )}
          <Button variant="outline" data-tour="life-areas" onClick={onManageAreas}>{l('Manage areas', 'Kelola area')}</Button>
          <Button variant="solid" onClick={onAdd}><Plus size={15} /> {l('New goal', 'Tujuan baru')}</Button>
        </div>
      </SectionTitle>

      {onOpenUltimateGoal && (
        <button
          type="button"
          onClick={onOpenUltimateGoal}
          className="flex w-full items-center justify-between gap-4 border-b border-white/[0.08] bg-transparent px-0 pt-0 pb-6 text-left transition hover:border-white/[0.2]"
        >
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] uppercase tracking-[0.15em] text-[#9ba3b0]">
              00 · {l('ultimate goal · the highest horizon', 'tujuan akhir · cakrawala tertinggi')}
            </div>
            <p className="mt-2 font-[family-name:var(--font-editorial)] text-[clamp(22px,2.8vw,28px)] italic leading-[1.15] tracking-[-0.01em] text-[#f5f5f3]">
              {ultimateGoal?.statement
                || l('Define the life your goals are building toward.', 'Tetapkan kehidupan yang ingin dibangun oleh tujuan-tujuanmu.')}
            </p>
            {ultimateGoal && ultimateGoal.pillars.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.15em] text-[#9ba3b0]">
                {ultimateGoal.pillars.map((pillar, idx) => (
                  <span key={pillar} className="inline-flex items-center gap-2">
                    {idx > 0 && <span className="text-white/20" aria-hidden="true">·</span>}
                    {pillar}
                  </span>
                ))}
              </div>
            )}
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-white/[0.14] px-3 py-1.5 font-sans text-[12px] font-medium text-[#f5f5f3]">
            {ultimateGoal && (ultimateGoal.statement || ultimateGoal.pillars.length > 0)
              ? l('View', 'Lihat')
              : l('Set', 'Atur')}
            <ArrowUpRight size={13} aria-hidden="true" />
          </span>
        </button>
      )}

      {active.length ? (
        <div className="goal-grid">
          {active.map(goal => {
            const metrics = getGoalProgress(goal, projects, tasks);
            const lifeArea = lifeAreas.find(area => area.id === goal.lifeAreaId);
            return (
              <article className="goal-card" key={goal.id}>
                <div className="card-topline">
                  <span className="tag-label">
                    {lifeArea?.name ?? l('UNASSIGNED AREA', 'AREA BELUM DITETAPKAN')}
                    {typeof goal.pillarWeightPct === 'number' ? ` · ${goal.pillarWeightPct}%` : ''}
                    {goal.isMainSummit ? ` · ${l('MAIN SUMMIT', 'PUNCAK UTAMA')}` : ''}
                  </span>
                  <div className="project-actions">
                    <button type="button" className="icon-btn" title={l('Edit goal', 'Ubah tujuan')} aria-label={l(`Edit goal ${goal.title}`, `Ubah tujuan ${goal.title}`)} onClick={() => onEdit(goal.id)}>
                      <Settings2 size={15} />
                    </button>
                    <button type="button" className="icon-btn" title={l('Delete goal', 'Hapus tujuan')} aria-label={l(`Delete goal ${goal.title}`, `Hapus tujuan ${goal.title}`)} onClick={() => onDelete(goal.id, goal.title)}>
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
                <h3>{goal.title}</h3>
                <p>{goal.outcome || l('Define what success looks like.', 'Definisikan wujud keberhasilan tujuan ini.')}</p>
                {goal.ultimateLink && (
                  <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.12em] text-[#9ba3b0]">
                    <span className="truncate">{goal.ultimateLink}</span>
                  </div>
                )}
                <div className="goal-date"><CalendarDays size={14} /> {l('Target', 'Target')} · {goal.targetDate ? shortDate(goal.targetDate, locale) : l('No deadline', 'Tanpa tenggat')}</div>
                {goal.successCriteria && goal.successCriteria.length > 0 && (
                  <div className="goal-extra-list" aria-label={l(`Success criteria for ${goal.title}`, `Kriteria keberhasilan untuk ${goal.title}`)}>
                    <div className="eyebrow">{l('success criteria', 'kriteria keberhasilan')}</div>
                    {goal.successCriteria.map(criterion => (
                      <button
                        key={criterion.id}
                        type="button"
                        className={cx('goal-criterion-row', criterion.done && 'is-done')}
                        onClick={() => onToggleCriterion?.(goal.id, criterion.id)}
                      >
                        <span className={cx('criterion-check', criterion.done && 'checked')}>
                          {criterion.done && <Check size={11} />}
                        </span>
                        <span>{criterion.text}</span>
                      </button>
                    ))}
                  </div>
                )}
                {goal.principles && goal.principles.length > 0 && (
                  <div className="goal-extra-list" aria-label={l(`Principles for ${goal.title}`, `Prinsip untuk ${goal.title}`)}>
                    <div className="eyebrow">{l('principles', 'prinsip')}</div>
                    {goal.principles.map(principle => (
                      <div key={principle.id} className="goal-principle-row">
                        {principle.text}
                      </div>
                    ))}
                  </div>
                )}
                <div className="goal-progress-head">
                  <span>{l('Execution progress', 'Progres eksekusi')}</span>
                  <b>{metrics.percent}%</b>
                </div>
                <Progress value={metrics.percent} />
                <div className="goal-card-foot">
                  <span>
                    {l(
                      `${metrics.linkedProjects} projects · ${metrics.completedTasks}/${metrics.totalTasks} tasks done`,
                      `${metrics.linkedProjects} proyek · ${metrics.completedTasks}/${metrics.totalTasks} tugas selesai`,
                    )}
                  </span>
                  <button type="button" onClick={() => onEdit(goal.id)}>{l('Edit goal', 'Ubah tujuan')} <ArrowUpRight size={13} /></button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <Empty
          title={l('Give your effort a direction.', 'Beri arah pada usaha Anda.')}
          body={l('Create one meaningful outcome. You can connect projects and tasks to it as you go.', 'Buat satu hasil bermakna. Anda bisa menghubungkan proyek dan tugas ke dalamnya sambil berjalan.')}
          action={<Button variant="solid" onClick={onAdd}><Plus size={15} /> {l('Create a goal', 'Buat tujuan')}</Button>}
        />
      )}

      {inactive.length > 0 && (
        <div className="archive-list">
          <div className="eyebrow">{l('completed / archived', 'selesai / diarsipkan')}</div>
          {inactive.map(g => (
            <div key={g.id} className="archive-row">
              <CheckCircle2 size={15} />
              <span>{g.title}</span>
              <small className="archive-status">{goalStatusLabel(g.status)}</small>
              <button type="button" onClick={() => onEdit(g.id)}>{l('Edit', 'Ubah')}</button>
              <button type="button" aria-label={l(`Delete ${g.title}`, `Hapus ${g.title}`)} onClick={() => onDelete(g.id, g.title)}>{l('Delete', 'Hapus')}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
