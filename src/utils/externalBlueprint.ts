import { ExtractionSchema } from './planImportSchema';
import type { Extraction } from '../types';

export const BLUEPRINT_TEMPLATES = [
  { id: 'full-system', label: 'Build a complete system', focus: 'Create a coherent but lean system of goals, projects, habits and next actions.' },
  { id: 'habits', label: 'Design better habits', focus: 'Focus on a small set of repeatable behaviors, their cues, weekly cadence, minimum versions and recovery plans. Only add a goal when it genuinely helps connect the habits.' },
  { id: 'goal', label: 'Break down a goal', focus: 'Turn one meaningful outcome into measurable success criteria, a few project phases, supporting habits and immediate next actions.' },
  { id: 'project', label: 'Plan a project', focus: 'Create a finite project with phases, deliverables, tasks, realistic dates and only the supporting habits that are genuinely recurring.' },
  { id: 'routine', label: 'Build a weekly routine', focus: 'Design a realistic weekly rhythm from the user’s time constraints and priorities. Prefer weekly_count or specific_days habits over excessive daily commitments.' },
] as const;

export type ExternalBlueprintTemplate = typeof BLUEPRINT_TEMPLATES[number]['id'];

export function buildExternalBlueprintPrompt(brief: string, template: ExternalBlueprintTemplate = 'full-system'): string {
  const selectedTemplate = BLUEPRINT_TEMPLATES.find(item => item.id === template) ?? BLUEPRINT_TEMPLATES[0];
  const cleanBrief = brief.trim();
  const schemaExample = {
    goals: [{ title: 'Reach the desired outcome', life_area: 'Health', description: 'Measurable outcome', source_quote: 'Exact phrase from my brief, or AI suggestion: ...' }],
    phases: [{ title: 'Project or phase name', start: '', end: '', theme: 'Focus', exit_condition: 'What completion means', source_quote: 'Exact phrase from my brief, or AI suggestion: ...' }],
    habits: [{ title: 'Concrete action with a measurable finish line', goal_ref: 'Reach the desired outcome', cadence: 'weekly_count', target_count: 3, days: [], minimum_version: 'Smaller fallback action for difficult days', source_quote: 'Exact phrase from my brief, or AI suggestion: ...' }],
    tasks: [{ title: 'One-time action', goal_ref: 'Reach the desired outcome', phase_ref: 'Project or phase name', due: '', priority: 'medium', source_quote: 'Exact phrase from my brief, or AI suggestion: ...' }],
    success_criteria: [{ goal_ref: 'Reach the desired outcome', text: 'Observable proof of success', source_quote: 'Exact phrase from my brief, or AI suggestion: ...' }],
    principles: [{ text: 'A useful operating principle', source_quote: 'Exact phrase from my brief, or AI suggestion: ...' }],
    clarifications: [{ question: 'A remaining decision for me', related_quote: 'Relevant phrase from my brief' }],
  };

  return [
    'You are an expert personal planning architect helping me create an actionable plan for InPursuit.',
    'Turn my intentions into a realistic system, not the maximum possible number of habits or tasks.',
    'TEMPLATE FOCUS: ' + selectedTemplate.focus,
    '',
    'FIRST: understand my context. Ask up to 5 concise, high-value clarification questions if important details are missing (time horizon, available time, constraints, current level, schedule, or what success means). Do not ask questions already answered in my brief. Wait for my answers before generating final JSON.',
    '',
    'WHEN READY: generate one valid JSON object matching the exact InPursuit import structure below. Return JSON only, with no Markdown fences, comments, explanation, or extra keys.',
    '',
    'STRUCTURE:',
    JSON.stringify(schemaExample, null, 2),
    '',
    'RULES:',
    '- Use only these top-level keys: goals, phases, habits, tasks, success_criteria, principles, clarifications. Every key must exist and contain an array, even if empty.',
    '- A goal is an outcome; a phase is a finite project or stage; a habit is a repeated behavior; a task is a one-time action; success criteria define evidence of completion; principles are operating rules.',
    '- CRITICAL: every habit title must describe the exact behavior to perform and how much/how many, with a visible finish line. Write it as an action, starting with a verb. Bad: "Career development", "Work on business", "Study GLOCAL", "Exercise". Good: "Review 3 suitable vacancies and submit 1 tailored application", "Add 2 artisan suppliers with product, MOQ and contact details to the supplier tracker", "Revise one motivation-letter paragraph", "Complete the planned push/pull/legs session and log the reps".',
    '- A habit must be checkable without guessing: after doing it, the user should know whether it is done. Put the normal action in title; put a smaller fallback action in minimum_version. Do not use minimum_version as a vague description.',
    '- Do not label a one-time deliverable as a habit. Put one-off setup work in tasks. Use habits only for genuinely repeatable behaviors.',
    '- Avoid umbrella habits that bundle unrelated actions. Split only when the behaviors have different cadences or independent completion signals; otherwise keep one clear action.',
    '- Do not turn every task into a habit. Do not create habits for one-off actions.',
    '- Keep the plan lean. Prefer a few high-leverage habits. Avoid more than 5 daily habits unless I explicitly request them.',
    '- Use cadence daily, weekly_count, or specific_days. weekly_count requires a positive integer target_count. specific_days requires days using mon, tue, wed, thu, fri, sat, sun.',
    '- Use ISO dates YYYY-MM-DD only when a date is explicit or agreed. Otherwise use empty strings for phase start/end and omit task due dates.',
    '- Use empty strings for unknown phase start/end. Use high, medium, or low for task priority.',
    '- Do not invent time blocks, deadlines, capacity, equipment, or personal facts.',
    '- Make recommendations when useful, but mark source_quote as "AI suggestion: ..." so I can distinguish recommendations from things I explicitly said.',
    '- Keep source_quote concise. Quote my wording accurately when possible. Clearly label recommendations as AI suggestions.',
    '- Connect habits, tasks, phases and success criteria to goals using exact goal_ref / phase_ref titles.',
    '- If information remains uncertain, put the question in clarifications instead of guessing.',
    '- Make the plan realistic for my stated capacity and constraints. Include a minimum viable version and recovery-friendly design for habits where useful. If capacity is unknown, ask first instead of inventing daily workload.',
    '',
    'MY BRIEF:',
    cleanBrief || '[I will describe my intention in the next message.]',
    '',
    'Ask clarifying questions first when needed. Only produce final JSON after I answer or confirm you have enough information.',
  ].join('\n');
}

export type ExternalBlueprintParseResult =
  | { success: true; data: Extraction }
  | { success: false; error: string };

export function parseExternalBlueprintJson(raw: string): ExternalBlueprintParseResult {
  const trimmed = raw.trim();
  if (!trimmed) return { success: false, error: 'Paste the JSON returned by your external AI.' };

  const withoutFence = trimmed
    .replace(/^\uFEFF/, '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutFence);
  } catch {
    return { success: false, error: 'This is not valid JSON. Ask your AI to return JSON only, without commentary.' };
  }

  const result = ExtractionSchema.safeParse(parsed);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const location = firstIssue?.path.length ? firstIssue.path.join('.') : 'root';
    return {
      success: false,
      error: "The JSON does not match InPursuit's import format (" + location + ': ' + (firstIssue?.message ?? 'invalid value') + '). Copy the prompt again and ask your AI to follow its exact structure.',
    };
  }

  return { success: true, data: result.data };
}
