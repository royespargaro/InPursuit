import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Compass,
  GitFork,
  Layers,
  Unlink,
} from 'lucide-react';
import type { HypothesisDecision, IndexedDataset } from '../types/knowledge';
import { getDomainTheme, GRADE_META } from '../utils/dataset';
import { computeContradictionReport } from '../utils/observatoryDiagnostics';

export interface ContradictionEnginePanelProps {
  dataset: IndexedDataset;
  hypothesisDecisions: Record<string, HypothesisDecision>;
  hideSensitive: boolean;
  onFocusNodeInGraph: (nodeId: string) => void;
  compact?: boolean;
}

type DiagnosticTab = 'conflicts' | 'unsupported' | 'disconnected' | 'redundancies';

export const ContradictionEnginePanel: React.FC<ContradictionEnginePanelProps> = ({
  dataset,
  hypothesisDecisions,
  hideSensitive,
  onFocusNodeInGraph,
  compact = false,
}) => {
  const [activeTab, setActiveTab] = useState<DiagnosticTab>('conflicts');

  const report = useMemo(
    () => computeContradictionReport(dataset, hypothesisDecisions, hideSensitive),
    [dataset, hypothesisDecisions, hideSensitive]
  );

  const tabs: Array<{ id: DiagnosticTab; label: string; count: number }> = [
    { id: 'conflicts', label: 'Conflicts', count: report.recordedConflicts.length },
    { id: 'unsupported', label: 'Unsupported Goals', count: report.unsupportedGoals.length },
    { id: 'disconnected', label: 'Disconnected', count: report.disconnectedNodes.length },
    { id: 'redundancies', label: 'Redundancies', count: report.redundancyPairs.length },
  ];

  const visibleLimit = compact ? 6 : 60;

  return (
    <section
      aria-label="Integrity and contradiction diagnostics"
      className="rounded-2xl border border-white/[0.08] bg-[#0b0d13] overflow-hidden"
    >
      {/* Header & Honest Epistemic Boundary */}
      <div className="flex flex-col gap-4 border-b border-white/[0.07] p-5 sm:p-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-[#9ba3b0]">
            <span className="text-[#c5b9ea]">Integrity Diagnostics</span>
            <span aria-hidden="true">·</span>
            <span>Structural records only</span>
          </div>
          <h2 className="mt-1.5 font-display text-base sm:text-lg font-semibold tracking-tight text-[#f5f5f3] text-balance">
            Contradictions, Gaps & Redundancies
          </h2>
          <p className="mt-1.5 max-w-[68ch] text-xs leading-relaxed text-[#9ba3b0]">
            Surfaces conflicts recorded in the archive alongside goals without semantic support links, isolated nodes, and queued duplicate pairs.
            {!report.semanticAnalysisAvailable &&
              ' Automated cross-claim semantic analysis is reserved until original conversation observations are ingested.'}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-5 shrink-0 font-mono tabular-nums">
          <div>
            <p className="text-[10px] text-[#8c96a4]">Conflicts</p>
            <p className="mt-0.5 text-lg font-semibold text-[#e6a57a]">
              {report.recordedConflicts.length}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-[#8c96a4]">Goals w/o links</p>
            <p className="mt-0.5 text-lg font-semibold text-[#d4ff3a]">
              {report.unsupportedGoals.length}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-[#8c96a4]">Isolated</p>
            <p className="mt-0.5 text-lg font-semibold text-[#8fc3df]">
              {report.disconnectedNodes.length}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-[#8c96a4]">Queued pairs</p>
            <p className="mt-0.5 text-lg font-semibold text-[#b8abdf]">
              {report.redundancyPairs.length}
            </p>
          </div>
        </div>
      </div>

      {/* Category Switcher */}
      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-white/[0.06] bg-[#080a0f] px-4 py-2 sm:px-6">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex min-h-[36px] sm:min-h-[32px] items-center gap-1.5 rounded-lg px-3 py-1 text-xs whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-white/[0.09] text-[#f5f5f3] font-medium'
                  : 'text-[#8c96a4] hover:text-[#f5f5f3]'
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-[10px] text-[#8c96a4] tabular-nums">
                {tab.count}
              </span>
            </button>
          );
        })}
        <span className="ml-auto hidden lg:inline font-mono text-[10px] text-[#7c8494] whitespace-nowrap shrink-0">
          {report.structuralOnlyCount} taxonomy-only nodes · {report.pendingInferredCount} inferred pending
        </span>
      </div>

      {/* Results Body */}
      <div className="divide-y divide-white/[0.06]">
        {activeTab === 'conflicts' && (
          report.recordedConflicts.length === 0 ? (
            <div className="p-6 text-xs text-[#9ba3b0]">
              No source conflicts are recorded in this dataset.
            </div>
          ) : (
            report.recordedConflicts.slice(0, visibleLimit).map((c) => (
              <div
                key={c.topic}
                className="grid grid-cols-1 gap-3 px-5 py-4 sm:px-6 md:grid-cols-12 md:items-start"
              >
                <div className="md:col-span-3">
                  <div className="flex items-center gap-1.5 text-[#e6a57a]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="text-xs font-medium text-[#f5f5f3]">{c.topic}</span>
                  </div>
                  <p className="mt-1 font-mono text-[10px] text-[#e6a57a]">
                    {c.resolution}
                  </p>
                </div>
                <div className="md:col-span-4 text-xs text-[#d6d9e0]">
                  <span className="font-mono text-[10px] text-[#7c8494]">Export record</span>
                  <p className="mt-1 leading-relaxed">{c.this_export}</p>
                </div>
                <div className="md:col-span-5 text-xs text-[#9ba3b0]">
                  <span className="font-mono text-[10px] text-[#7c8494]">Secondary record</span>
                  <p className="mt-1 leading-relaxed">
                    {c.other_source || 'Multiple conflicting summary records preserved'}
                  </p>
                </div>
              </div>
            ))
          )
        )}

        {activeTab === 'unsupported' && (
          report.unsupportedGoals.length === 0 ? (
            <div className="p-6 text-xs text-[#9ba3b0]">
              Every goal node carries at least one non-structural semantic connection.
            </div>
          ) : (
            report.unsupportedGoals.slice(0, visibleLimit).map(({ node, structuralEdgeCount }) => {
              const theme = getDomainTheme(node.domains[0]);
              const grade = GRADE_META[node.evidence_grade];
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => onFocusNodeInGraph(node.id)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-3.5 sm:px-6 text-left hover:bg-white/[0.03] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <Compass className="h-3.5 w-3.5 shrink-0" style={{ color: theme.color }} />
                      <span className="font-medium text-[#f5f5f3]">{node.title}</span>
                      <span className="text-[#6b7385]" aria-hidden="true">·</span>
                      <span className="font-mono text-[10px] text-[#9ba3b0]">
                        {theme.shortName}
                      </span>
                      <span className="text-[#6b7385]" aria-hidden="true">·</span>
                      <span className="font-mono text-[10px]" style={{ color: grade?.color }}>
                        {node.evidence_grade}
                      </span>
                    </div>
                    <p className="mt-1 pl-5 text-[11px] text-[#9ba3b0] line-clamp-1">
                      0 semantic links ({structuralEdgeCount} structural taxonomy {structuralEdgeCount === 1 ? 'edge' : 'edges'} only)
                    </p>
                  </div>
                  <ArrowUpRight className="h-3.5 w-3.5 text-[#7c8494] shrink-0" />
                </button>
              );
            })
          )
        )}

        {activeTab === 'disconnected' && (
          report.disconnectedNodes.length === 0 ? (
            <div className="p-6 text-xs text-[#9ba3b0]">
              All visible nodes are connected to at least one edge.
            </div>
          ) : (
            report.disconnectedNodes.slice(0, visibleLimit).map((node) => {
              const grade = GRADE_META[node.evidence_grade];
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => onFocusNodeInGraph(node.id)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-3.5 sm:px-6 text-left hover:bg-white/[0.03] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <Unlink className="h-3.5 w-3.5 text-[#8fc3df] shrink-0" />
                      <span className="font-medium text-[#f5f5f3]">{node.title}</span>
                      <span className="text-[#6b7385]" aria-hidden="true">·</span>
                      <span className="font-mono text-[10px] text-[#9ba3b0]">{node.type}</span>
                      <span className="text-[#6b7385]" aria-hidden="true">·</span>
                      <span className="font-mono text-[10px]" style={{ color: grade?.color }}>
                        {node.evidence_grade}
                      </span>
                    </div>
                    <p className="mt-1 pl-5 text-[11px] text-[#9ba3b0] line-clamp-1">
                      {node.description || 'No edges recorded in this archive version.'}
                    </p>
                  </div>
                  <ArrowUpRight className="h-3.5 w-3.5 text-[#7c8494] shrink-0" />
                </button>
              );
            })
          )
        )}

        {activeTab === 'redundancies' && (
          report.redundancyPairs.length === 0 ? (
            <div className="p-6 text-xs text-[#9ba3b0]">
              No candidate duplicate pairs are queued for review.
            </div>
          ) : (
            report.redundancyPairs.slice(0, visibleLimit).map((rq) => {
              const nodeA = dataset.nodeById.get(rq.node_a);
              const nodeB = dataset.nodeById.get(rq.node_b);
              return (
                <div
                  key={rq.id}
                  className="grid grid-cols-1 gap-2.5 px-5 py-3.5 sm:px-6 md:grid-cols-12 md:items-center text-xs"
                >
                  <div className="md:col-span-5 flex items-center gap-2 min-w-0">
                    <GitFork className="h-3.5 w-3.5 text-[#b8abdf] shrink-0" />
                    <button
                      type="button"
                      onClick={() => onFocusNodeInGraph(rq.node_a)}
                      className="font-medium text-[#f5f5f3] hover:text-[#d4ff3a] text-left truncate"
                    >
                      {nodeA?.title ?? rq.node_a}
                    </button>
                  </div>
                  <div className="md:col-span-4 min-w-0">
                    <button
                      type="button"
                      onClick={() => onFocusNodeInGraph(rq.node_b)}
                      className="text-[#d6d9e0] hover:text-[#d4ff3a] text-left truncate block max-w-full"
                    >
                      {nodeB?.title ?? rq.node_b}
                    </button>
                  </div>
                  <div className="md:col-span-3 md:text-right font-mono text-[10px] text-[#9ba3b0]">
                    {rq.reason} · {rq.status}
                  </div>
                </div>
              );
            })
          )
        )}
      </div>

      {/* Future-ready semantic layer footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-[#080a0f] px-5 py-3 sm:px-6 text-[11px] text-[#8c96a4]">
        <span className="inline-flex items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 text-[#7c8494] shrink-0" />
          <span>
            {report.semanticAnalysisAvailable
              ? 'Observation & position layers detected.'
              : 'Future-ready semantic contradiction layer · awaiting dated conversation observations.'}
          </span>
        </span>
        {compact && (
          <span className="font-mono text-[10px] text-[#7c8494]">
            Showing up to {visibleLimit} per category
          </span>
        )}
      </div>
    </section>
  );
};
