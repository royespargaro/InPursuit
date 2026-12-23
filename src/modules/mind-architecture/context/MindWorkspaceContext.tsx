import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { HabitContext } from '../../../context/HabitContext';
import type { AppData } from '../../../types';
import type {
  HypothesisDecision,
  IndexedDataset,
  KnowledgeDataset,
  MindWorkspaceProfile,
  MindWorkspaceRecord,
  RecentExplorationEntry,
  MindSourceRecord,
  MindObservation,
  MindClaim,
  MindEvidenceLink,
  MindRelationship,
} from '../types/knowledge';
import { computeCelestialLayout, indexDataset, type CelestialLayout } from '../utils/dataset';
import {
  DEFAULT_MIND_DATASET_URL,
  getCachedMindBundle,
  loadMindBundle,
} from '../utils/datasetCache';
import {
  addMindEdge,
  addMindSource,
  mergeExecutionSnapshotIntoDataset,
  cloneDatasetForCustomization,
  createEmptyMindDataset,
  deleteMindEdge,
  deleteMindNode,
  mergeExtractedBatchIntoDataset,
  upsertMindNode,
  type AddMindEdgeInput,
  type ExtractedMindBatch,
  type UpsertMindNodeInput,
} from '../services/mindBuilder';
import {
  computeMindWorkspaceHash,
  createDefaultMindProfile,
  loadLocalMindSyncMeta,
  loadLocalMindWorkspace,
  MAX_RECENT_EXPLORATIONS,
  sanitizeKnowledgeDataset,
  saveLocalMindSyncMeta,
  saveLocalMindWorkspace,
} from '../services/mindStore';
import {
  addMindSource as addModelSourceRecord,
  addMindObservation as addModelObservationRecord,
  createMindClaim as createModelClaimRecord,
  attachMindEvidence as attachModelEvidenceRecord,
  reviewMindClaim as reviewModelClaimRecord,
  addMindRelationship as addModelRelationshipRecord,
  reviewMindRelationship as reviewModelRelationshipRecord,
  captureSelfReport as captureSelfReportRecord,
  supersedeMindClaim as supersedeMindClaimRecord,
} from '../services/mindModel';
import {
  classifySyncError,
  clearProjectQuotaCooldown,
  isOfflineError,
  isQuotaExceededError,
  pushMindWorkspaceToFirestore,
  readProjectQuotaCooldownUntil,
  recordProjectQuotaCooldown,
  subscribeToMindWorkspace,
} from '../services/mindSyncService';

export type MindSyncState = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

export interface MindWorkspaceContextValue {
  record: MindWorkspaceRecord;
  sampleDataset: KnowledgeDataset | null;
  activeDataset: KnowledgeDataset | null;
  indexed: IndexedDataset | null;
  layout: CelestialLayout | null;
  loadError: string | null;
  isLoadingSample: boolean;
  syncState: MindSyncState;
  syncNotice: string | null;
  executionData: AppData | null;
  canSeedFromGoals: boolean;
  retryLoadSample: () => Promise<void>;
  updateProfile: (patch: Partial<Pick<MindWorkspaceProfile, 'title' | 'subtitle'>>) => void;
  switchToSampleMode: () => void;
  startBlankMind: (title?: string) => void;
  cloneSampleToCustom: () => void;
  seedFromInPursuitGoals: () => void;
  upsertNode: (input: UpsertMindNodeInput, ifSample?: 'blank' | 'clone') => string;
  removeNode: (nodeId: string) => void;
  addEdge: (input: AddMindEdgeInput, ifSample?: 'blank' | 'clone') => void;
  removeEdge: (edgeId: string) => void;
  addSource: (
    input: { title: string; sourceType: string; excerpt?: string; date?: string },
    ifSample?: 'blank' | 'clone'
  ) => void;
  importExtractedBatch: (batch: ExtractedMindBatch, ifSample?: 'blank' | 'clone') => void;
  importJsonDataset: (raw: unknown, title?: string) => boolean;
  updateHypothesis: (edgeId: string, decision: HypothesisDecision) => void;
  resetHypotheses: () => void;
  addModelSource: (source: MindSourceRecord) => void;
  addModelObservation: (observation: MindObservation) => void;
  createModelClaim: (input: Omit<MindClaim, 'status' | 'evidence' | 'createdAt' | 'updatedAt'>) => void;
  captureSelfReport: (input: Parameters<typeof captureSelfReportRecord>[1]) => void;
  supersedeModelClaim: (claimId: string, replacement: Parameters<typeof supersedeMindClaimRecord>[2], evidenceLink: Parameters<typeof supersedeMindClaimRecord>[3], eventId: string, note?: string) => void;
  attachModelEvidence: (claimId: string, link: MindEvidenceLink) => void;
  reviewModelClaim: (claimId: string, action: 'confirm' | 'challenge' | 'reject' | 'defer', eventId: string, note?: string) => void;
  addModelRelationship: (relationship: MindRelationship) => void;
  reviewModelRelationship: (relationshipId: string, decision: 'accept_link' | 'reject_link', eventId: string, note?: string) => void;
  recordExploration: (nodeId: string) => void;
}

const MindWorkspaceContext = createContext<MindWorkspaceContextValue | null>(null);

const CLOUD_SYNC_DEBOUNCE_MS = 850;

export function MindWorkspaceProvider({ children }: { children: React.ReactNode }) {
  const habitCtx = useContext(HabitContext);
  const user = habitCtx?.user ?? null;
  const authReady = habitCtx?.authReady ?? true;
  const appData = habitCtx?.data ?? null;

  const scope = user?.uid ?? 'guest';
  const ownerName = user?.displayName ?? user?.email?.split('@')[0] ?? undefined;

  const [record, setRecord] = useState<MindWorkspaceRecord>(() =>
    loadLocalMindWorkspace(scope, ownerName)
  );
  const [sampleDataset, setSampleDataset] = useState<KnowledgeDataset | null>(() => {
    const cached = getCachedMindBundle(DEFAULT_MIND_DATASET_URL);
    return cached?.raw ?? null;
  });
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<MindSyncState>(() =>
    user ? 'syncing' : 'local'
  );
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const initialMeta = loadLocalMindSyncMeta(scope);
  const dirtyRef = useRef(initialMeta.pendingSync);
  const lastSyncedHashRef = useRef<string | null>(initialMeta.lastSyncedHash);
  const scopeRef = useRef(scope);
  const recordRef = useRef(record);
  recordRef.current = record;
  const pushTimerRef = useRef<number | null>(null);
  const quotaBlockedUntilRef = useRef<number>(
    Math.max(initialMeta.quotaCooldownUntil ?? 0, readProjectQuotaCooldownUntil())
  );

  const fetchSampleArchive = useCallback(async () => {
    const cached = getCachedMindBundle(DEFAULT_MIND_DATASET_URL);
    if (cached) {
      setSampleDataset(cached.raw);
      setLoadError(null);
      return;
    }
    setIsLoadingSample(true);
    setLoadError(null);
    try {
      const loaded = await loadMindBundle(DEFAULT_MIND_DATASET_URL);
      if (loaded) {
        setSampleDataset(loaded.raw);
      } else {
        setLoadError('Unable to load reference intellectual archive.');
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load reference intellectual archive.'
      );
    } finally {
      setIsLoadingSample(false);
    }
  }, []);

  useEffect(() => {
    if (record.profile.mode !== 'sample') return;
    void fetchSampleArchive();
  }, [fetchSampleArchive, record.profile.mode]);

  // Reload per-user local cache & durable sync meta on account switch
  useEffect(() => {
    scopeRef.current = scope;
    if (pushTimerRef.current !== null) {
      window.clearTimeout(pushTimerRef.current);
      pushTimerRef.current = null;
    }
    const localRecord = loadLocalMindWorkspace(scope, ownerName);
    const meta = loadLocalMindSyncMeta(scope);
    dirtyRef.current = meta.pendingSync;
    lastSyncedHashRef.current = meta.lastSyncedHash;
    const effectiveCooldown = Math.max(meta.quotaCooldownUntil ?? 0, readProjectQuotaCooldownUntil());
    quotaBlockedUntilRef.current = effectiveCooldown;
    recordRef.current = localRecord;
    setRecord(localRecord);
    if (user && Date.now() < effectiveCooldown) {
      setSyncNotice('Cloud quota reached — saved locally on this device.');
      setSyncState('error');
    } else {
      setSyncNotice(null);
      setSyncState(user ? (typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'syncing') : 'local');
    }
  }, [scope, ownerName, user]);

  const scheduleCloudPush = useCallback(
    (nextRecord: MindWorkspaceRecord) => {
      const targetUid = user?.uid;
      if (!user || !targetUid || user.emailVerified === false) {
        setSyncState(user && user.emailVerified === false ? 'error' : 'local');
        if (user && user.emailVerified === false) {
          setSyncNotice('Verify email to sync Mind Architecture to cloud.');
        }
        return;
      }

      const nextHash = computeMindWorkspaceHash(nextRecord);
      if (lastSyncedHashRef.current === nextHash && !dirtyRef.current) {
        setSyncState('synced');
        setSyncNotice(null);
        return;
      }

      const effectiveCooldown = Math.max(quotaBlockedUntilRef.current, readProjectQuotaCooldownUntil());
      quotaBlockedUntilRef.current = effectiveCooldown;
      if (Date.now() < effectiveCooldown) {
        saveLocalMindSyncMeta(targetUid, {
          pendingSync: true,
          lastSyncedHash: lastSyncedHashRef.current,
          lastSyncedAt: loadLocalMindSyncMeta(targetUid).lastSyncedAt,
          quotaCooldownUntil: effectiveCooldown,
        });
        setSyncState('error');
        setSyncNotice('Daily cloud quota exceeded — changes saved locally.');
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncState('offline');
        setSyncNotice('Offline — changes saved on this device.');
        return;
      }

      if (pushTimerRef.current !== null) {
        window.clearTimeout(pushTimerRef.current);
      }
      setSyncState('syncing');

      pushTimerRef.current = window.setTimeout(() => {
        pushTimerRef.current = null;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setSyncState('offline');
          return;
        }
        void pushMindWorkspaceToFirestore(targetUid, nextRecord)
          .then(() => {
            if (scopeRef.current !== targetUid) return;
            const syncedAt = new Date().toISOString();
            const syncedHash = computeMindWorkspaceHash(nextRecord);
            const currentHash = computeMindWorkspaceHash(recordRef.current);
            const stillDirty = currentHash !== syncedHash;
            dirtyRef.current = stillDirty;
            lastSyncedHashRef.current = syncedHash;
            quotaBlockedUntilRef.current = 0;
            clearProjectQuotaCooldown();
            saveLocalMindSyncMeta(targetUid, {
              pendingSync: stillDirty,
              lastSyncedHash: syncedHash,
              lastSyncedAt: syncedAt,
              quotaCooldownUntil: null,
            });
            if (!stillDirty) {
              setSyncState('synced');
              setSyncNotice(null);
            } else {
              scheduleCloudPush(recordRef.current);
            }
          })
          .catch((err) => {
            if (scopeRef.current !== targetUid) return;
            const classified = classifySyncError(err);
            if (classified.kind === 'offline') {
              setSyncState('offline');
              setSyncNotice('Offline — changes saved on this device.');
            } else if (classified.kind === 'quota-exceeded') {
              const until = recordProjectQuotaCooldown();
              quotaBlockedUntilRef.current = until;
              saveLocalMindSyncMeta(targetUid, {
                pendingSync: true,
                lastSyncedHash: lastSyncedHashRef.current,
                lastSyncedAt: loadLocalMindSyncMeta(targetUid).lastSyncedAt,
                quotaCooldownUntil: until,
              });
              setSyncState('error');
              setSyncNotice('Daily cloud quota exceeded — changes saved locally.');
            } else if (classified.kind === 'auth-unverified') {
              setSyncState('error');
              setSyncNotice('Verify email to sync Mind Architecture to cloud.');
            } else {
              setSyncState('error');
              setSyncNotice(
                err instanceof Error && err.message.includes('KB')
                  ? err.message
                  : classified.userMessage || 'Cloud sync failed — saved locally.'
              );
            }
          });
      }, CLOUD_SYNC_DEBOUNCE_MS);
    },
    [user]
  );

  // Subscribe to user-scoped Firestore Mind Architecture doc when signed in
  useEffect(() => {
    if (!authReady || !user) {
      setSyncState('local');
      return;
    }

    let cancelled = false;
    const unsubscribe = subscribeToMindWorkspace(
      user.uid,
      ownerName,
      (snapshot) => {
        if (cancelled) return;
        const isServerConfirmed = !snapshot.fromCache && !snapshot.hasPendingWrites;
        if (snapshot.record) {
          const remoteHash = computeMindWorkspaceHash(snapshot.record);
          if (dirtyRef.current) {
            if (!snapshot.fromCache) {
              const localHash = computeMindWorkspaceHash(recordRef.current);
              if (localHash === remoteHash) {
                dirtyRef.current = false;
                lastSyncedHashRef.current = remoteHash;
                saveLocalMindSyncMeta(user.uid, {
                  pendingSync: false,
                  lastSyncedHash: remoteHash,
                  lastSyncedAt: snapshot.record.updatedAt ?? new Date().toISOString(),
                  quotaCooldownUntil: null,
                });
                setSyncState('synced');
                setSyncNotice(null);
              } else {
                // Flush pending local Mind changes after remote hydration
                scheduleCloudPush(recordRef.current);
              }
            }
            return;
          }

          const current = recordRef.current;
          const isStaleRemote =
            Boolean(current.updatedAt) &&
            Boolean(snapshot.record.updatedAt) &&
            current.updatedAt > snapshot.record.updatedAt;
          if (!isStaleRemote) {
            recordRef.current = snapshot.record;
            saveLocalMindWorkspace(user.uid, snapshot.record);
            setRecord(snapshot.record);
          }

          if (isServerConfirmed) {
            lastSyncedHashRef.current = remoteHash;
            saveLocalMindSyncMeta(user.uid, {
              pendingSync: false,
              lastSyncedHash: remoteHash,
              lastSyncedAt: snapshot.record.updatedAt ?? new Date().toISOString(),
              quotaCooldownUntil: null,
            });
            setSyncState('synced');
            setSyncNotice(null);
          } else {
            setSyncState(
              typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'syncing'
            );
          }
        } else {
          // User does not have a Mind doc in Firestore yet
          if (dirtyRef.current && !snapshot.fromCache) {
            scheduleCloudPush(recordRef.current);
            return;
          }
          setSyncState(
            isServerConfirmed
              ? 'synced'
              : typeof navigator !== 'undefined' && navigator.onLine === false
                ? 'offline'
                : 'syncing'
          );
        }
      },
      (err) => {
        if (cancelled) return;
        if (isOfflineError(err)) {
          setSyncState('offline');
          setSyncNotice('Offline — changes stay saved on this device.');
        } else if (isQuotaExceededError(err)) {
          const until = recordProjectQuotaCooldown();
          quotaBlockedUntilRef.current = until;
          saveLocalMindSyncMeta(user.uid, {
            ...loadLocalMindSyncMeta(user.uid),
            quotaCooldownUntil: until,
          });
          setSyncState('error');
          setSyncNotice('Cloud quota reached — saved locally on this device.');
        } else {
          setSyncState('error');
          setSyncNotice('Cloud sync paused — saved locally on this device.');
        }
      }
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [authReady, user, ownerName, scheduleCloudPush]);

  // Flush dirty Mind Architecture changes when connectivity/focus resumes
  useEffect(() => {
    const handleResume = () => {
      if (!user || !dirtyRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (Date.now() < quotaBlockedUntilRef.current) return;
      scheduleCloudPush(recordRef.current);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') handleResume();
    };
    window.addEventListener('online', handleResume);
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleResume);
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user, scheduleCloudPush]);

  useEffect(() => {
    return () => {
      if (pushTimerRef.current !== null) {
        window.clearTimeout(pushTimerRef.current);
      }
    };
  }, []);

  const commitRecord = useCallback(
    (updater: (prev: MindWorkspaceRecord) => MindWorkspaceRecord, pushToCloud = true) => {
      const prev = recordRef.current;
      const next = updater(prev);
      if (next === prev) {
        return;
      }
      const stamped: MindWorkspaceRecord = pushToCloud
        ? (() => {
            const now = new Date().toISOString();
            return {
              ...next,
              profile: {
                ...next.profile,
                updatedAt: now,
              },
              updatedAt: now,
            };
          })()
        : next;
      recordRef.current = stamped;
      saveLocalMindWorkspace(scopeRef.current, stamped);
      setRecord(stamped);
      if (pushToCloud) {
        dirtyRef.current = true;
        saveLocalMindSyncMeta(scopeRef.current, {
          pendingSync: true,
          lastSyncedHash: lastSyncedHashRef.current,
          lastSyncedAt: loadLocalMindSyncMeta(scopeRef.current).lastSyncedAt,
          quotaCooldownUntil:
            quotaBlockedUntilRef.current > Date.now() ? quotaBlockedUntilRef.current : null,
        });
        scheduleCloudPush(stamped);
      }
    },
    [scheduleCloudPush]
  );

  const ensureCustomDatasetFrom = useCallback(
    (prev: MindWorkspaceRecord, strategy: 'blank' | 'clone' = 'blank'): KnowledgeDataset => {
      if (prev.profile.mode === 'custom' && prev.customDataset) {
        return prev.customDataset;
      }
      if (strategy === 'clone' && sampleDataset) {
        return cloneDatasetForCustomization(sampleDataset);
      }
      return createEmptyMindDataset('custom-1.0');
    },
    [sampleDataset]
  );

  const updateProfile = useCallback(
    (patch: Partial<Pick<MindWorkspaceProfile, 'title' | 'subtitle'>>) => {
      commitRecord((prev) => ({
        ...prev,
        profile: {
          ...prev.profile,
          ...(patch.title !== undefined
            ? { title: patch.title.trim().slice(0, 120) || prev.profile.title }
            : {}),
          ...(patch.subtitle !== undefined
            ? { subtitle: patch.subtitle.trim().slice(0, 320) }
            : {}),
        },
      }));
    },
    [commitRecord]
  );

  const switchToSampleMode = useCallback(() => {
    commitRecord((prev) => {
      const sampleProfile = createDefaultMindProfile('sample', ownerName);
      return {
        ...prev,
        profile: sampleProfile,
        customDataset: null,
        recentExplorations: [],
      };
    });
  }, [commitRecord, ownerName]);

  const startBlankMind = useCallback(
    (title?: string) => {
      commitRecord((prev) => {
        const customProfile = createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: {
            ...customProfile,
            title: title?.trim().slice(0, 120) || customProfile.title,
          },
          customDataset: createEmptyMindDataset('custom-1.0'),
          hypothesisDecisions: {},
          recentExplorations: [],
        };
      });
    },
    [commitRecord, ownerName]
  );

  const cloneSampleToCustom = useCallback(() => {
    const applyClone = (sourceDataset: KnowledgeDataset) => {
      commitRecord((prev) => {
        const customProfile = createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: {
            ...customProfile,
            title:
              prev.profile.mode === 'custom'
                ? prev.profile.title
                : ownerName
                  ? `${ownerName.split(' ')[0]}'s Mind Architecture`
                  : 'My Mind Architecture (Custom)',
          },
          customDataset: cloneDatasetForCustomization(sourceDataset),
        };
      });
    };

    if (sampleDataset) {
      applyClone(sampleDataset);
      return;
    }

    setIsLoadingSample(true);
    setLoadError(null);
    void loadMindBundle(DEFAULT_MIND_DATASET_URL)
      .then((loaded) => {
        if (loaded) {
          setSampleDataset(loaded.raw);
          applyClone(loaded.raw);
        } else {
          setLoadError('Unable to load reference intellectual archive.');
        }
      })
      .catch((err) => {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to load reference intellectual archive.'
        );
      })
      .finally(() => {
        setIsLoadingSample(false);
      });
  }, [commitRecord, ownerName, sampleDataset]);

  const canSeedFromGoals = Boolean(
    appData &&
      (appData.lifeAreas.length > 0 || appData.goals.length > 0 || appData.projects.length > 0)
  );

  const seedFromInPursuitGoals = useCallback(() => {
    if (!appData) return;
    commitRecord((prev) => {
      const base = prev.profile.mode === 'custom' && prev.customDataset
        ? prev.customDataset
        : createEmptyMindDataset();
      const customProfile = prev.profile.mode === 'custom'
        ? prev.profile
        : createDefaultMindProfile('custom', ownerName);
      return {
        ...prev,
        profile: {
          ...customProfile,
          subtitle: 'Living personal architecture connected to your goals, projects, tasks and habits.',
        },
        customDataset: mergeExecutionSnapshotIntoDataset(base, appData),
      };
    });
  }, [appData, commitRecord, ownerName]);

  const upsertNode = useCallback(
    (input: UpsertMindNodeInput, ifSample: 'blank' | 'clone' = 'blank'): string => {
      let createdId = input.id ?? '';
      commitRecord((prev) => {
        const baseDataset = ensureCustomDatasetFrom(prev, ifSample);
        const result = upsertMindNode(baseDataset, input);
        createdId = result.nodeId;
        const customProfile =
          prev.profile.mode === 'custom'
            ? prev.profile
            : createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: customProfile,
          customDataset: result.dataset,
        };
      });
      return createdId;
    },
    [commitRecord, ensureCustomDatasetFrom, ownerName]
  );

  const removeNode = useCallback(
    (nodeId: string) => {
      commitRecord((prev) => {
        if (prev.profile.mode !== 'custom' || !prev.customDataset) return prev;
        if (!prev.customDataset.nodes.some((n) => n.id === nodeId)) return prev;
        return {
          ...prev,
          customDataset: deleteMindNode(prev.customDataset, nodeId),
          recentExplorations: prev.recentExplorations.filter((r) => r.nodeId !== nodeId),
        };
      });
    },
    [commitRecord]
  );

  const addEdge = useCallback(
    (input: AddMindEdgeInput, ifSample: 'blank' | 'clone' = 'blank') => {
      commitRecord((prev) => {
        const baseDataset = ensureCustomDatasetFrom(prev, ifSample);
        const customProfile =
          prev.profile.mode === 'custom'
            ? prev.profile
            : createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: customProfile,
          customDataset: addMindEdge(baseDataset, input),
        };
      });
    },
    [commitRecord, ensureCustomDatasetFrom, ownerName]
  );

  const removeEdge = useCallback(
    (edgeId: string) => {
      commitRecord((prev) => {
        if (prev.profile.mode !== 'custom' || !prev.customDataset) return prev;
        return {
          ...prev,
          customDataset: deleteMindEdge(prev.customDataset, edgeId),
        };
      });
    },
    [commitRecord]
  );

  const addSource = useCallback(
    (
      input: { title: string; sourceType: string; excerpt?: string; date?: string },
      ifSample: 'blank' | 'clone' = 'blank'
    ) => {
      commitRecord((prev) => {
        const baseDataset = ensureCustomDatasetFrom(prev, ifSample);
        const customProfile =
          prev.profile.mode === 'custom'
            ? prev.profile
            : createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: customProfile,
          customDataset: addMindSource(baseDataset, input),
        };
      });
    },
    [commitRecord, ensureCustomDatasetFrom, ownerName]
  );

  const importExtractedBatch = useCallback(
    (batch: ExtractedMindBatch, ifSample: 'blank' | 'clone' = 'blank') => {
      commitRecord((prev) => {
        const baseDataset = ensureCustomDatasetFrom(prev, ifSample);
        const customProfile =
          prev.profile.mode === 'custom'
            ? prev.profile
            : createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: customProfile,
          customDataset: mergeExtractedBatchIntoDataset(baseDataset, batch),
        };
      });
    },
    [commitRecord, ensureCustomDatasetFrom, ownerName]
  );

  const importJsonDataset = useCallback(
    (raw: unknown, title?: string): boolean => {
      const sanitized = sanitizeKnowledgeDataset(raw);
      if (!sanitized) return false;
      commitRecord((prev) => {
        const customProfile = createDefaultMindProfile('custom', ownerName);
        return {
          ...prev,
          profile: {
            ...customProfile,
            title: title?.trim().slice(0, 120) || customProfile.title,
          },
          customDataset: sanitized,
          recentExplorations: [],
        };
      });
      return true;
    },
    [commitRecord, ownerName]
  );

  const updateHypothesis = useCallback(
    (edgeId: string, decision: HypothesisDecision) => {
      commitRecord((prev) => ({
        ...prev,
        hypothesisDecisions: {
          ...prev.hypothesisDecisions,
          [edgeId]: decision,
        },
      }));
    },
    [commitRecord]
  );

  const resetHypotheses = useCallback(() => {
    commitRecord((prev) => ({
      ...prev,
      hypothesisDecisions: {},
    }));
  }, [commitRecord]);

  const captureSelfReport = useCallback((input: Parameters<typeof captureSelfReportRecord>[1]) => {
    commitRecord(prev => ({ ...prev, model: captureSelfReportRecord(prev.model, input) }));
  }, [commitRecord]);

  const supersedeModelClaim = useCallback((claimId: string, replacement: Parameters<typeof supersedeMindClaimRecord>[2], evidenceLink: Parameters<typeof supersedeMindClaimRecord>[3], eventId: string, note?: string) => {
    commitRecord(prev => ({ ...prev, model: supersedeMindClaimRecord(prev.model, claimId, replacement, evidenceLink, eventId, note) }));
  }, [commitRecord]);

  const addModelSource = useCallback((source: MindSourceRecord) => {
    commitRecord(prev => ({ ...prev, model: addModelSourceRecord(prev.model, source) }));
  }, [commitRecord]);

  const addModelObservation = useCallback((observation: MindObservation) => {
    commitRecord(prev => ({ ...prev, model: addModelObservationRecord(prev.model, observation) }));
  }, [commitRecord]);

  const createModelClaim = useCallback((input: Omit<MindClaim, 'status' | 'evidence' | 'createdAt' | 'updatedAt'>) => {
    commitRecord(prev => ({ ...prev, model: createModelClaimRecord(prev.model, input) }));
  }, [commitRecord]);

  const attachModelEvidence = useCallback((claimId: string, link: MindEvidenceLink) => {
    commitRecord(prev => ({ ...prev, model: attachModelEvidenceRecord(prev.model, claimId, link) }));
  }, [commitRecord]);

  const reviewModelClaim = useCallback((claimId: string, action: 'confirm' | 'challenge' | 'reject' | 'defer', eventId: string, note?: string) => {
    commitRecord(prev => ({ ...prev, model: reviewModelClaimRecord(prev.model, claimId, action, eventId, 'user', note) }));
  }, [commitRecord]);

  const addModelRelationship = useCallback((relationship: MindRelationship) => {
    commitRecord(prev => ({ ...prev, model: addModelRelationshipRecord(prev.model, relationship) }));
  }, [commitRecord]);

  const reviewModelRelationship = useCallback((relationshipId: string, decision: 'accept_link' | 'reject_link', eventId: string, note?: string) => {
    commitRecord(prev => ({ ...prev, model: reviewModelRelationshipRecord(prev.model, relationshipId, decision, eventId, note) }));
  }, [commitRecord]);

  const activeDataset = useMemo<KnowledgeDataset | null>(() => {
    const baseDataset =
      record.profile.mode === 'custom'
        ? (record.customDataset ?? createEmptyMindDataset('custom-1.0'))
        : sampleDataset;
    // Execution entities are always a live derived layer, in both sample and custom modes.
    // This makes newly created goals visible in the constellation without a manual sync action.
    return baseDataset && appData
      ? mergeExecutionSnapshotIntoDataset(baseDataset, appData)
      : baseDataset;
  }, [record.profile.mode, record.customDataset, sampleDataset, appData]);

  const bundle = useMemo(() => {
    if (!activeDataset) return null;
    const indexed = indexDataset(activeDataset);
    const layout = computeCelestialLayout(indexed);
    return { indexed, layout };
  }, [activeDataset]);

  const recordExploration = useCallback(
    (nodeId: string) => {
      const node = bundle?.indexed.nodeById.get(nodeId);
      if (!node) return;
      const now = new Date().toISOString();
      // Keep exploration history persisted locally so browsing nodes does not consume Firestore write quota
      commitRecord((prev) => {
        const entry: RecentExplorationEntry = {
          nodeId,
          title: node.title,
          ...(node.domains[0] ? { domain: node.domains[0] } : {}),
          visitedAt: now,
        };
        const filtered = prev.recentExplorations.filter((r) => r.nodeId !== nodeId);
        return {
          ...prev,
          recentExplorations: [entry, ...filtered].slice(0, MAX_RECENT_EXPLORATIONS),
        };
      }, false);
    },
    [bundle, commitRecord]
  );

  const value = useMemo<MindWorkspaceContextValue>(
    () => ({
      record,
      sampleDataset,
      activeDataset,
      indexed: bundle?.indexed ?? null,
      layout: bundle?.layout ?? null,
      loadError,
      isLoadingSample,
      syncState,
      syncNotice,
      executionData: appData,
      canSeedFromGoals,
      retryLoadSample: fetchSampleArchive,
      updateProfile,
      switchToSampleMode,
      startBlankMind,
      cloneSampleToCustom,
      seedFromInPursuitGoals,
      upsertNode,
      removeNode,
      addEdge,
      removeEdge,
      addSource,
      importExtractedBatch,
      importJsonDataset,
      updateHypothesis,
      resetHypotheses,
      captureSelfReport,
      supersedeModelClaim,
      addModelSource,
      addModelObservation,
      createModelClaim,
      attachModelEvidence,
      reviewModelClaim,
      addModelRelationship,
      reviewModelRelationship,
      recordExploration,
    }),
    [
      record,
      sampleDataset,
      activeDataset,
      bundle,
      loadError,
      isLoadingSample,
      syncState,
      syncNotice,
      appData,
      canSeedFromGoals,
      fetchSampleArchive,
      updateProfile,
      switchToSampleMode,
      startBlankMind,
      cloneSampleToCustom,
      seedFromInPursuitGoals,
      upsertNode,
      removeNode,
      addEdge,
      removeEdge,
      addSource,
      importExtractedBatch,
      importJsonDataset,
      updateHypothesis,
      resetHypotheses,
      captureSelfReport,
      supersedeModelClaim,
      addModelSource,
      addModelObservation,
      createModelClaim,
      attachModelEvidence,
      reviewModelClaim,
      addModelRelationship,
      reviewModelRelationship,
      recordExploration,
    ]
  );

  return (
    <MindWorkspaceContext.Provider value={value}>
      {children}
    </MindWorkspaceContext.Provider>
  );
}

export function useMindWorkspaceOptional(): MindWorkspaceContextValue | null {
  return useContext(MindWorkspaceContext);
}
