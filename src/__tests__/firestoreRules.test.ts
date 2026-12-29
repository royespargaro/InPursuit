import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const rulesText = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

describe('firestore.rules static security invariant verification (no emulator execution)', () => {
  it('enforces a global default deny rule', () => {
    expect(rulesText).toMatch(/match \/\{document=\*\*\}[\s\S]*?allow read, write: if false;/);
  });

  it('prevents self-assigned admin privileges and list enumeration on /admins', () => {
    expect(rulesText).toMatch(/match \/admins\/\{userId\}[\s\S]*?allow get: if isOwner\(userId\) && isValidId\(userId\);[\s\S]*?allow list, write: if false;/);
  });

  it('restricts all /entitlements mutations strictly to verified admins and enforces plan/lifetime invariants', () => {
    const entBlock = rulesText.match(/match \/entitlements\/\{userId\}[\s\S]*?allow delete: if [^;]+;/)?.[0] ?? '';
    expect(entBlock).toContain('allow get: if (isOwner(userId) || isAdmin())');
    expect(entBlock).toContain('allow list: if isAdmin();');
    expect(entBlock).toContain('allow create: if isAdmin()');
    expect(entBlock).toContain('allow update: if isAdmin()');
    expect(entBlock).toContain('allow delete: if isAdmin()');
    expect(entBlock).toContain("'planId'");
    expect(entBlock).toContain("'billingType'");
    expect(entBlock).toContain("'source'");
    expect(entBlock).toContain("'startedAt'");
    expect(entBlock).toContain("'isLifetime'");
    expect(rulesText).toContain("data.planId in ['free', 'pro_monthly', 'pro_annual', 'founder_lifetime']");
    expect(rulesText).toContain("data.billingType in ['none', 'recurring', 'one_time']");
    expect(rulesText).toContain("data.planId == 'founder_lifetime'");
    expect(rulesText).toContain("data.planId == 'free'");
    expect(rulesText).toContain("!('billingType' in data)");
    expect(rulesText).toContain("data.billingType == 'none'");
    expect(rulesText).toContain("data.billingType == 'recurring'");
    expect(rulesText).toContain("data.billingType == 'one_time'");
    expect(rulesText).toMatch(/data\.planId == 'free'[\s\S]*?!\('expiresAt' in data\) \|\| data\.expiresAt == null/);
    expect(rulesText).toMatch(/data\.billingType == 'one_time'[\s\S]*?'planId' in data && data\.planId == 'founder_lifetime'/);
  });

  it('fails closed on client-created paymentRequests and guards admin approval invariants', () => {
    const payBlock = rulesText.match(/match \/paymentRequests\/\{requestId\}[\s\S]*?allow delete: if [^;]+;/)?.[0] ?? '';
    expect(payBlock).toContain('allow create: if false;');
    expect(payBlock).toContain("existing().status == 'pending'");
    expect(payBlock).toContain("incoming().diff(existing()).affectedKeys().hasOnly(['status', 'reviewedAt', 'reviewedBy', 'adminNote'])");
    expect(rulesText).toContain("plan == 'monthly' && amountIdr == 29000");
    expect(rulesText).toContain("plan == 'annual' && amountIdr == 249000");
  });

  it('validates all 3 DailyPlan priorityTaskIds indices and guards v4 workspaces from v3 downgrades', () => {
    expect(rulesText).toContain('(data.priorityTaskIds.size() < 1 || isValidId(data.priorityTaskIds[0]))');
    expect(rulesText).toContain('(data.priorityTaskIds.size() < 2 || isValidId(data.priorityTaskIds[1]))');
    expect(rulesText).toContain('(data.priorityTaskIds.size() < 3 || isValidId(data.priorityTaskIds[2]))');
    expect(rulesText).toContain('resource.data.schemaVersion in [2, 3]');
    expect(rulesText).toContain('request.resource.data.schemaVersion == 3');
    expect(rulesText).toContain('request.resource.data.schemaVersion == 4');
    // Both V3 and V4 validators strictly forbid unknown keys via hasOnly(...) on incoming data
    expect(rulesText).toMatch(/function isValidV3Workspace\(data\)[\s\S]*?let k = data\.keys\(\);[\s\S]*?k\.hasAll\(\['schemaVersion', 'lifeAreas', 'goals', 'projects', 'tasks', 'habits', 'habitLogs', 'dailyPlans', 'dailyReviews'\]\)[\s\S]*?k\.hasOnly\(/);
    expect(rulesText).toMatch(/function isValidV4Meta\(data\)[\s\S]*?let k = data\.keys\(\);[\s\S]*?k\.hasAll\(\['schemaVersion', 'migrationStatus', 'updatedAt'\]\)[\s\S]*?k\.hasOnly\(/);
    // Preserve deleteField() semantics and V3->V4 cleanup on root /users/{userId}
    const usersRootUpdate = (rulesText.match(/match \/users\/\{userId\}[\s\S]*?allow delete:/s)?.[0] ?? '').replace(/\/\/.*$/gm, '');
    expect(usersRootUpdate).not.toContain('affectedKeys().hasOnly(');
    expect(rulesText).toContain("'syncVersion'");
    expect(rulesText).toContain("'personalOS'");
    expect(rulesText).toContain("'tombstones'");
    expect(rulesText).toContain("'lastModifiedByDevice'");
    expect(rulesText).toContain('isValidPersonalOS');
    expect(rulesText).toContain('isValidTombstones');
    expect(rulesText).toContain('Firestore Rules CEL cannot loop over arbitrary-length lists');
  });

  it('isolates /users/{userId}/mindArchitecture/{docId} strictly to verified owners and enforces bounded v1/v2 schema', () => {
    const mindBlock = rulesText.match(/match \/mindArchitecture\/\{docId\}[\s\S]*?allow delete: if [^;]+;/)?.[0] ?? '';
    expect(mindBlock).toContain("allow get: if isOwner(userId) && isValidId(userId) && docId == 'default'");
    expect(mindBlock).toContain('allow create: if isOwner(userId) && isVerified()');
    expect(mindBlock).toContain('isValidMindArchitectureDoc(incoming(), docId)');
    expect(mindBlock).toContain('incoming().schemaVersion >= existing().schemaVersion');
    expect(rulesText).toContain('data.schemaVersion in [1, 2]');
    expect(rulesText).toContain('isValidMindModel(data.model)');
    expect(rulesText).toContain('isBoundedMapList(data.customDataset.nodes, 600)');
    expect(rulesText).toContain('isBoundedMapList(data.customDataset.edges, 1200)');
  });

  it('bounds tombstone buckets and permits optional v3 fields in v4 subcollection entity validators', () => {
    expect(rulesText).toContain('function isOptionalTombstoneBucket(ts, key)');
    expect(rulesText).toContain("isOptionalTombstoneBucket(ts, 'tasks')");
    expect(rulesText).toContain("'pillarWeightPct'");
    expect(rulesText).toContain("'successCriteria'");
    expect(rulesText).toContain("'startDate'");
    expect(rulesText).toContain("'exitCondition'");
    expect(rulesText).toContain("'targetQuantity'");
    expect(rulesText).toContain("'estimatedMinutes'");
    expect(rulesText).toContain("'cadence'");
    expect(rulesText).toContain("'minimumVersion'");
    expect(rulesText).toContain("'recoveryPlan'");
  });

  it('requires ownership and email verification on /users/{userId} and all v4 subcollection writes, blocking v4-to-v3 downgrades', () => {
    const usersSection = rulesText.slice(rulesText.indexOf('match /users/{userId}'));
    expect(usersSection).toContain('allow get: if isOwner(userId) && isValidId(userId);');
    expect(usersSection).toContain('allow list: if false;');
    const writeStatements = usersSection.match(/allow\s+(create|update|delete):\s*if\s+[^;]+;/g) ?? [];
    expect(writeStatements.length).toBeGreaterThanOrEqual(27);
    for (const stmt of writeStatements) {
      expect(stmt).toContain('isOwner(userId)');
      expect(stmt).toContain('isVerified()');
    }
    // v3 workspace update branch explicitly refuses existing v4 documents
    expect(rulesText).toMatch(/request\.resource\.data\.schemaVersion == 3\s*&& resource\.data\.schemaVersion in \[2, 3\]\s*&& isValidV3Workspace\(request\.resource\.data\)/);
  });

  it('secures /users/{userId}/onboarding/{docId} strictly to verified owners and allows optional Goal priority', () => {
    expect(rulesText).toContain("&& (!('priority' in data) || data.priority in ['high', 'medium', 'low'])");
    const obBlock = rulesText.match(/match \/onboarding\/\{docId\}[\s\S]*?allow delete: if [^;]+;/)?.[0] ?? '';
    expect(obBlock).toContain("allow get: if isOwner(userId) && isValidId(userId) && docId == 'default'");
    expect(obBlock).toContain('allow create: if isOwner(userId) && isVerified() && isValidId(userId) && isValidOnboardingDoc(incoming(), docId)');
    expect(obBlock).toContain("incoming().diff(existing()).affectedKeys().hasOnly(['identity', 'reviewSchedule', 'onboarding', 'updatedAt'])");
    expect(obBlock).toContain("allow delete: if isOwner(userId) && isVerified() && isValidId(userId) && docId == 'default'");
  });

  it('denies all client SDK access to server-only Google Calendar collections', () => {
    expect(rulesText).toMatch(/match \/calendarConnections\/\{userId\}\s*\{\s*allow read, write: if false;\s*\}/);
    expect(rulesText).toMatch(/match \/calendarOAuthStates\/\{stateId\}\s*\{\s*allow read, write: if false;\s*\}/);
    expect(rulesText).toMatch(/match \/calendarSyncState\/\{userId\}\/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
    expect(rulesText).toMatch(/match \/calendarEvents\/\{userId\}\/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  });
});
