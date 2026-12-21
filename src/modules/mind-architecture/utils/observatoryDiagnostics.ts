import type {
  ConflictRecord,
  HypothesisDecision,
  IndexedDataset,
  KnowledgeNode,
  ResolutionQueueItem,
} from '../types/knowledge';

export interface DomainWeatherMetrics {
  domain: string;
  nodeCount: number;
  practicedCount: number; // Q3 + Q4 nodes
  nonStructuralEdges: number;
  datedSourceCount: number;
  latestSourceDate: string | null;
  /** Real normalized signal in [0, 1] derived strictly from Q3/Q4 density, semantic edges, and source recency. */
  intensity: number;
}

export interface IntellectualWeatherSummary {
  byDomain: Record<string, DomainWeatherMetrics>;
  maxLatestDate: string | null;
  datedSourcesTotal: number;
  nodesWithTimestamps: number;
  hasAnySignal: boolean;
}

export interface ContradictionReport {
  recordedConflicts: ConflictRecord[];
  unsupportedGoals: Array<{
    node: KnowledgeNode;
    structuralEdgeCount: number;
    totalEdgeCount: number;
  }>;
  disconnectedNodes: KnowledgeNode[];
  structuralOnlyCount: number;
  redundancyPairs: ResolutionQueueItem[];
  pendingInferredCount: number;
  /** True only when verbatim conversation observations exist for automated semantic contradiction checks. */
  semanticAnalysisAvailable: boolean;
}

/**
 * Computes honest domain-level evidence intensity strictly from real dataset records.
 * Never invents timestamps or activity logs. If no domain has Q3/Q4 evidence, semantic links,
 * or dated sources, hasAnySignal evaluates to false so callers can omit weather styling cleanly.
 */
export function computeIntellectualWeather(
  dataset: IndexedDataset,
  hideSensitive = true
): IntellectualWeatherSummary {
  const datedSourceById = new Map<string, string>();
  let maxLatestDate: string | null = null;
  for (const src of dataset.raw.sources) {
    if (src.date && /^\d{4}-\d{2}-\d{2}/.test(src.date)) {
      const normalized = src.date.slice(0, 10);
      datedSourceById.set(src.id, normalized);
      if (!maxLatestDate || normalized > maxLatestDate) {
        maxLatestDate = normalized;
      }
    }
  }

  let nodesWithTimestamps = 0;
  const domainBuckets = new Map<
    string,
    {
      nodeCount: number;
      practicedCount: number;
      nonStructuralEdges: number;
      datedSourceIds: Set<string>;
      latestSourceDate: string | null;
    }
  >();

  const ensureBucket = (domain: string) => {
    let b = domainBuckets.get(domain);
    if (!b) {
      b = {
        nodeCount: 0,
        practicedCount: 0,
        nonStructuralEdges: 0,
        datedSourceIds: new Set<string>(),
        latestSourceDate: null,
      };
      domainBuckets.set(domain, b);
    }
    return b;
  };

  for (const node of dataset.raw.nodes) {
    if (hideSensitive && dataset.sensitiveNodeIds.has(node.id)) continue;
    if (node.first_observed_at || node.last_observed_at) {
      nodesWithTimestamps += 1;
    }
    const primaryDomain = node.domains[0] ?? '(no domain)';
    const bucket = ensureBucket(primaryDomain);
    bucket.nodeCount += 1;
    if (node.evidence_grade === 'Q3' || node.evidence_grade === 'Q4') {
      bucket.practicedCount += 1;
    }
    for (const sid of node.source_ids) {
      const dateStr = datedSourceById.get(sid);
      if (dateStr) {
        bucket.datedSourceIds.add(sid);
        if (!bucket.latestSourceDate || dateStr > bucket.latestSourceDate) {
          bucket.latestSourceDate = dateStr;
        }
      }
    }
  }

  for (const edge of dataset.raw.edges) {
    if (edge.basis === 'structural') continue;
    if (
      hideSensitive &&
      (dataset.sensitiveNodeIds.has(edge.source) ||
        dataset.sensitiveNodeIds.has(edge.target))
    ) {
      continue;
    }
    const srcNode = dataset.nodeById.get(edge.source);
    const tgtNode = dataset.nodeById.get(edge.target);
    if (srcNode) {
      ensureBucket(srcNode.domains[0] ?? '(no domain)').nonStructuralEdges += 1;
    }
    if (tgtNode && tgtNode.domains[0] !== srcNode?.domains[0]) {
      ensureBucket(tgtNode.domains[0] ?? '(no domain)').nonStructuralEdges += 1;
    }
  }

  let maxRawScore = 0;
  const rawScores = new Map<string, number>();
  for (const [domain, bucket] of domainBuckets.entries()) {
    const practicedRatio = bucket.nodeCount > 0 ? bucket.practicedCount / bucket.nodeCount : 0;
    const semanticDensity = bucket.nodeCount > 0 ? Math.min(1, bucket.nonStructuralEdges / bucket.nodeCount) : 0;
    const sourceCoverage = Math.min(1, bucket.datedSourceIds.size / 4);
    const score = practicedRatio * 0.45 + semanticDensity * 0.35 + sourceCoverage * 0.2;
    rawScores.set(domain, score);
    if (score > maxRawScore) maxRawScore = score;
  }

  const byDomain: Record<string, DomainWeatherMetrics> = {};
  for (const [domain, bucket] of domainBuckets.entries()) {
    const raw = rawScores.get(domain) ?? 0;
    byDomain[domain] = {
      domain,
      nodeCount: bucket.nodeCount,
      practicedCount: bucket.practicedCount,
      nonStructuralEdges: bucket.nonStructuralEdges,
      datedSourceCount: bucket.datedSourceIds.size,
      latestSourceDate: bucket.latestSourceDate,
      intensity: maxRawScore > 0 ? Number((raw / maxRawScore).toFixed(3)) : 0,
    };
  }

  return {
    byDomain,
    maxLatestDate,
    datedSourcesTotal: datedSourceById.size,
    nodesWithTimestamps,
    hasAnySignal: maxRawScore > 0 && (datedSourceById.size > 0 || nodesWithTimestamps > 0),
  };
}

/**
 * Surfaces real structural tensions and evidence gaps present in the loaded dataset:
 * recorded conflicts, goals with zero non-structural support links, disconnected nodes,
 * structural-only nodes, and candidate duplicate pairs in resolution_queue.
 * Does not fabricate semantic contradictions when conversation observations are absent.
 */
export function computeContradictionReport(
  dataset: IndexedDataset,
  hypothesisDecisions: Record<string, HypothesisDecision>,
  hideSensitive = true
): ContradictionReport {
  const unsupportedGoals: ContradictionReport['unsupportedGoals'] = [];
  const disconnectedNodes: KnowledgeNode[] = [];
  let structuralOnlyCount = 0;

  for (const node of dataset.raw.nodes) {
    if (hideSensitive && dataset.sensitiveNodeIds.has(node.id)) continue;
    const edges = (dataset.edgesByNodeId.get(node.id) ?? []).filter(
      (e) =>
        !hideSensitive ||
        (!dataset.sensitiveNodeIds.has(e.source) && !dataset.sensitiveNodeIds.has(e.target))
    );
    const nonStructuralCount = edges.filter((e) => e.basis !== 'structural').length;
    const structuralCount = edges.length - nonStructuralCount;

    if (edges.length === 0) {
      disconnectedNodes.push(node);
    } else if (nonStructuralCount === 0) {
      structuralOnlyCount += 1;
    }

    if (node.type === 'Goal' && nonStructuralCount === 0) {
      unsupportedGoals.push({
        node,
        structuralEdgeCount: structuralCount,
        totalEdgeCount: edges.length,
      });
    }
  }

  const pendingInferredCount = dataset.raw.edges.filter((edge) => {
    if (edge.basis !== 'inferred') return false;
    const d = hypothesisDecisions[edge.id];
    return d !== 'confirmed' && d !== 'rejected';
  }).length;

  const semanticAnalysisAvailable =
    dataset.raw.entity_tables.observations.length > 0 &&
    dataset.raw.entity_tables.positions.length > 0;

  return {
    recordedConflicts: dataset.raw.conflicts,
    unsupportedGoals,
    disconnectedNodes,
    structuralOnlyCount,
    redundancyPairs: dataset.raw.entity_tables.resolution_queue,
    pendingInferredCount,
    semanticAnalysisAvailable,
  };
}
