import { describe, expect, it } from 'vitest';
import { BLUEPRINT_TEMPLATES, buildExternalBlueprintPrompt, parseExternalBlueprintJson } from '../utils/externalBlueprint';

describe('external AI blueprint import', () => {
  it('builds a portable prompt containing the user brief and the InPursuit contract', () => {
    const prompt = buildExternalBlueprintPrompt('I want to learn Spanish three times a week.');
    expect(prompt).toContain('I want to learn Spanish three times a week.');
    expect(prompt).toContain('"weekly_count"');
    expect(prompt).toContain('clarifications');
    expect(prompt).toContain('Return JSON only');
  });

  it('offers focused reusable prompt templates', () => {
    expect(BLUEPRINT_TEMPLATES.map(template => template.id)).toEqual(['full-system', 'habits', 'goal', 'project', 'routine']);
    expect(buildExternalBlueprintPrompt('I want consistency.', 'habits')).toContain('Focus on a small set of repeatable behaviors');
  });

  it('parses valid extraction JSON, including a JSON code fence', () => {
    const payload = {
      goals: [{ title: 'Learn Spanish', source_quote: 'I want to learn Spanish.' }],
      phases: [],
      habits: [{ title: 'Study Spanish', cadence: 'weekly_count', target_count: 3, source_quote: 'three times a week' }],
      tasks: [],
      success_criteria: [],
      principles: [],
      clarifications: [],
    };
    const result = parseExternalBlueprintJson('```json\n' + JSON.stringify(payload) + '\n```');
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.goals[0].title).toBe('Learn Spanish');
      expect(result.data.habits[0].target_count).toBe(3);
    }
  });

  it('returns a useful error for invalid JSON', () => {
    expect(parseExternalBlueprintJson('{bad json')).toMatchObject({
      success: false,
      error: expect.stringContaining('valid JSON'),
    });
  });

  it('rejects structurally invalid plans instead of importing partial records', () => {
    const result = parseExternalBlueprintJson(JSON.stringify({ goals: [{ title: 'Missing source quote' }] }));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('import format');
  });

  it('accepts an empty plan with all required collections', () => {
    const result = parseExternalBlueprintJson(JSON.stringify({
      goals: [], phases: [], habits: [], tasks: [], success_criteria: [], principles: [], clarifications: [],
    }));
    expect(result.success).toBe(true);
  });
});
