import { runRuleBased } from '../ui/task2/assistant';
import { buildBrief } from '../agents/brief';
import { investigateNow } from '../agents/investigate/run';
import { baselineData } from '../data';
import { toView } from '../ui/task1/investigate';
import { SAMPLE_FEEDBACK } from '../mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../mock/stats';
import { uid, useProject } from './project';

/** Shortcut for evaluators: load sample evidence and complete Task 1 instantly. */
export function loadDemoTask1(): void {
  const st = useProject.getState();
  const now = new Date().toISOString();
  const sources = [
    { id: uid(), name: 'unit_stats_18.5.csv', kind: 'sample' as const, type: 'stats' as const, size: UNIT_STATS_CSV.length, addedAt: now, text: UNIT_STATS_CSV, note: 'Real public snapshot (metabot.gg, patch 18.5)' },
    { id: uid(), name: 'comp_by_rank_18.5.csv', kind: 'sample' as const, type: 'stats' as const, size: COMP_BY_RANK_CSV.length, addedAt: now, text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
    { id: uid(), name: 'sample-feedback.json', kind: 'sample' as const, type: 'feedback' as const, size: 0, addedAt: now, posts: SAMPLE_FEEDBACK, note: 'Written for the prototype — not real quotes' },
  ];
  // the rule-based Task 1 agents (instant); the analysis step can run the live ones again
  const run = investigateNow({ tables: sources.filter((x) => x.text).map((x) => ({ name: x.name, text: x.text!, note: x.note })), posts: SAMPLE_FEEDBACK }, baselineData());
  const analysisRun = st.analysisRun + 1;
  const investigation = toView(run, { run: analysisRun, origin: 'rule-based', agents: 'Rule-based Task 1 agents', file: null, why: 'Demo shortcut: rule-based agents (run the live ones from the analysis step).' });
  const issues = run.synth.issues;
  const issue = issues[0];
  // the demo's communities come from the rule-based Persona Creator; Task 2 can ask the live one again
  st.set({
    sources, collection: null, collectRemoved: [], issues, investigation, analysisRun, reportVersion: 1, notes: [], dismissed: [], t1Stage: 'review', selectedIssueId: issue.id,
    communities: [], setupRun: null, brief: null, briefApproved: false, t2Stage: 'perspectives',
  });
  runRuleBased('Demo shortcut: rule-based suggestions (ask the live assistant from Task 2).');
  st.remember('T1', `Demo: issue selected — ${issue.title}`, 'Loaded the sample statistics and the sample feedback');
}

/** Shortcut: also approve a default brief (Task 2). */
export function loadDemoTask2(): void {
  if (!useProject.getState().selectedIssueId) loadDemoTask1();
  const st = useProject.getState();
  const issue = st.issues.find((i) => i.id === st.selectedIssueId)!;
  const brief = buildBrief({ issue, communities: st.communities, priorities: st.priorities, limits: st.limits, format: st.format, data: st.working });
  st.set({ brief, briefApproved: true, t2Stage: 'brief' });
  st.remember('T2', 'Demo: default negotiation brief approved', `${brief.agents.length} perspective agents`);
}
