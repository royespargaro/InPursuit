// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ContradictionEnginePanel } from '../modules/mind-architecture/components/ContradictionEnginePanel';
import type { KnowledgeDataset } from '../modules/mind-architecture/types/knowledge';
import { indexDataset } from '../modules/mind-architecture/utils/dataset';
import {
  computeContradictionReport,
  computeIntellectualWeather,
} from '../modules/mind-architecture/utils/observatoryDiagnostics';

const DATASET_PATH = resolve(
  process.cwd(),
  'public/assets/aistudio/knowledge_extraction_v3_2556cc71.json'
);

function loadIndexedRealDataset() {
  const raw = JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as KnowledgeDataset;
  return indexDataset(raw);
}

describe('observatoryDiagnostics & ContradictionEnginePanel', () => {
  afterEach(() => {
    cleanup();
  });

  it('computes honest Intellectual Weather strictly from real Q3/Q4, semantic edges, and dated sources', () => {
    const dataset = loadIndexedRealDataset();
    const weather = computeIntellectualWeather(dataset, false);

    expect(weather.hasAnySignal).toBe(true);
    expect(weather.datedSourcesTotal).toBe(18);
    expect(weather.nodesWithTimestamps).toBe(0);
    expect(weather.maxLatestDate).toBe('2026-11-27');

    const intensities = Object.values(weather.byDomain).map((d) => d.intensity);
    expect(Math.max(...intensities)).toBe(1);
    expect(Math.min(...intensities)).toBeGreaterThanOrEqual(0);

    // Clone with all source dates stripped -> hasAnySignal must drop to false
    const undatedRaw: KnowledgeDataset = {
      ...dataset.raw,
      sources: dataset.raw.sources.map((s) => ({ ...s, date: null })),
      nodes: dataset.raw.nodes.map((n) => ({
        ...n,
        first_observed_at: null,
        last_observed_at: null,
      })),
    };
    const undatedWeather = computeIntellectualWeather(indexDataset(undatedRaw), false);
    expect(undatedWeather.hasAnySignal).toBe(false);
    expect(undatedWeather.datedSourcesTotal).toBe(0);
    expect(undatedWeather.maxLatestDate).toBeNull();
  });

  it('reports real archive conflicts, unsupported goals, disconnected nodes, and redundancies', () => {
    const dataset = loadIndexedRealDataset();
    const report = computeContradictionReport(dataset, {}, false);

    expect(report.recordedConflicts.length).toBe(dataset.raw.conflicts.length);
    expect(report.recordedConflicts.length).toBe(7);
    expect(report.redundancyPairs.length).toBe(dataset.raw.entity_tables.resolution_queue.length);
    expect(report.disconnectedNodes.length).toBe(19);
    expect(report.unsupportedGoals.length).toBe(17);
    expect(report.semanticAnalysisAvailable).toBe(false);

    // Confirming or rejecting inferred edges reduces pendingInferredCount
    const firstInferred = dataset.raw.edges.find((e) => e.basis === 'inferred');
    expect(firstInferred).toBeTruthy();
    const afterConfirm = computeContradictionReport(
      dataset,
      firstInferred ? { [firstInferred.id]: 'confirmed' } : {},
      false
    );
    expect(afterConfirm.pendingInferredCount).toBe(report.pendingInferredCount - 1);
  });

  it('renders ContradictionEnginePanel tabs and invokes onFocusNodeInGraph when clicking a flagged item', () => {
    const dataset = loadIndexedRealDataset();
    const onFocusNodeInGraph = vi.fn();
    render(
      <ContradictionEnginePanel
        dataset={dataset}
        hypothesisDecisions={{}}
        hideSensitive={false}
        onFocusNodeInGraph={onFocusNodeInGraph}
      />
    );

    expect(screen.getByText('Contradictions, Gaps & Redundancies')).toBeTruthy();
    expect(
      screen.getByText(/Automated cross-claim semantic analysis is reserved/i)
    ).toBeTruthy();

    // Switch to Unsupported Goals tab and click first goal row
    fireEvent.click(screen.getByRole('button', { name: /Unsupported Goals/i }));
    const firstUnsupported = computeContradictionReport(dataset, {}, false).unsupportedGoals[0];
    expect(firstUnsupported).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(firstUnsupported.node.title, 'i') }));
    expect(onFocusNodeInGraph).toHaveBeenCalledWith(firstUnsupported.node.id);

    // Switch to Disconnected tab
    fireEvent.click(screen.getByRole('button', { name: /Disconnected/i }));
    const firstIsolated = computeContradictionReport(dataset, {}, false).disconnectedNodes[0];
    expect(screen.getByText(firstIsolated.title)).toBeTruthy();

    // Switch to Redundancies tab
    fireEvent.click(screen.getByRole('button', { name: /Redundancies/i }));
    const firstPair = dataset.raw.entity_tables.resolution_queue[0];
    const nodeA = dataset.nodeById.get(firstPair.node_a);
    expect(nodeA).toBeTruthy();
    if (nodeA) {
      expect(screen.getAllByText(nodeA.title).length).toBeGreaterThan(0);
    }
  });
});
