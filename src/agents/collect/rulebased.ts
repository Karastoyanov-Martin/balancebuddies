/*
 * Core Task 1 · collecting evidence: rule-based test collectors (no model, free). The dev server uses them with
 * BB_TEST_AGENTS=1, and the tests use them, so the whole pipeline — searches, code's checks, the cross-check and the
 * page — can be tried without a key. They search nothing (their plan is returned, no web search runs) and copy items
 * out of the crawler's Reddit items by simple rules; collector B reads by slightly different rules than A, so the
 * cross-check has something to sort out. Their answers are plainly rule-based and are labelled so on the page.
 */
import type { LlmResponse } from '../../negotiation/llm';
import { mentionsIn } from '../investigate/pools';
import type { CollectClient, CollectContext, CollectRequest } from './agents';
import { placement } from './agents';
import { sameSubject } from './crosscheck';
import type { Metric, SourceItem, Tone } from './types';

const NONE = { input: 0, output: 0, cost: 0 };
const respond = (x: unknown): LlmResponse => ({ text: JSON.stringify(x), usage: NONE });

const sentences = (t: string) => t.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length >= 25 && s.length <= 300);

const NEG = /(too strong|overpowered|\bop\b|broken|busted|nerf|frustrat|annoying|unfun|oppressive|can'?t beat|only comp|forced|bad|weak|useless|trash|hate)/i;
const POS = /(fun|love|enjoy|great|healthy|balanced|good|fine|cool)/i;
const toneOf = (s: string): Tone => (NEG.test(s) && POS.test(s) ? 'mixed' : NEG.test(s) ? 'complaint' : POS.test(s) ? 'praise' : 'neutral');

const METRIC_RULES: { re: RegExp; metric: Metric; label: string }[] = [
  { re: /(\d\.\d{1,2})\s*(?:avg|average)(?:\s*(?:place|placement))?|(?:avg|average)(?:\s*(?:place|placement))?\s*(?:of|is|:|at)?\s*(\d\.\d{1,2})/i, metric: 'avg_place', label: 'average placement' },
  { re: /(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:top ?4|top-4|top four)|(?:top ?4|top-4)(?:\s*rate)?\s*(?:of|is|:|at)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%/i, metric: 'top4_rate', label: 'top-4 rate' },
  { re: /(\d{1,2}(?:\.\d{1,2})?)\s*%\s*win(?:\s*rate)?|win ?rate\s*(?:of|is|:|at)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%/i, metric: 'win_rate', label: 'win rate' },
  { re: /(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:pick|play)(?:\s*rate)?|(?:pick|play) ?rate\s*(?:of|is|:|at)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%/i, metric: 'pick_rate', label: 'pick rate' },
];

export class RuleBasedCollectClient implements CollectClient {
  readonly name = 'rule-based';
  readonly model: string;
  /** 'B' reads by slightly different rules */
  private readonly variant: 'A' | 'B';

  constructor(variant: 'A' | 'B' = 'A') {
    this.variant = variant;
    this.model = `rule-based collector ${variant}`;
  }

  async complete(req: CollectRequest): Promise<LlmResponse> {
    return this.answer(req);
  }

  async search() {
    return { hits: [], text: '', usage: NONE };
  }

  answer(req: CollectRequest): LlmResponse {
    const c = req.context;
    if (c.step === 'plan') return respond({ queries: this.plan(c) });
    if (c.step === 'referee') return respond(this.referee(c));
    if (c.collector === 'qualA' || c.collector === 'qualB') return respond(this.qual(c));
    return respond(this.quant(c));
  }

  private plan(c: CollectContext) {
    const kws = c.settings.keywords.length ? c.settings.keywords : ['meta'];
    const qual = String(c.collector).startsWith('qual');
    return kws.slice(0, c.searches).map((k) => ({ query: this.variant === 'A' ? `${k} patch ${c.settings.patch}${qual ? ' reddit' : ' stats'}` : `TFT ${c.settings.patch} ${k}${qual ? ' opinions' : ' average placement'}`, reddit: qual }));
  }

  /** the rule-based Referee: the same item and value, and names that share a unit or trait */
  private referee(c: CollectContext) {
    const pairs = (c.candidates ?? []).map((x) => {
      const same = x.a.source.key === x.b.source.key && x.a.value === x.b.value && sameSubject(x.a.subject.split(/\s+/)[0], x.b.subject, c.catalog ?? []);
      return { id: x.id, same, name: same ? [x.a.subject, x.b.subject].sort((p, q) => q.length - p.length)[0] : '', why: same ? 'Same item, same value, names share a unit or trait.' : 'Different names or items.' };
    });
    return { pairs, note: 'Rule-based Referee: same item, same value and a shared name.' };
  }

  private usable(c: CollectContext) {
    return c.items.filter((i) => placement(i, c.settings.patch) === 'in');
  }

  private qual(c: CollectContext) {
    const out: { source: string; quote: string; tone: Tone; why: string }[] = [];
    const skip = this.variant === 'A' ? 5 : 4;
    this.usable(c).forEach((i, k) => {
      if (out.length >= 25 || k % skip === skip - 1) return;
      if (!i.keywords.length && !i.threadKeywords?.length) return;
      const ss = sentences(i.text);
      const withKw = ss.filter((s) => i.keywords.some((kw) => s.toLowerCase().includes(kw.toLowerCase())));
      const pick = (this.variant === 'A' ? withKw[0] : withKw[withKw.length - 1]) ?? ss[0];
      if (!pick) return;
      out.push({ source: i.id, quote: pick, tone: toneOf(pick), why: `Talks about ${(i.keywords[0] ?? i.threadKeywords?.[0] ?? 'the patch').toLowerCase()}.` });
    });
    return { items: out, note: `Rule-based collector ${this.variant}: the first keyword sentence of each Reddit item in the window (no model read them).` };
  }

  private quant(c: CollectContext) {
    const out: { source: string; subject: string; metric: Metric; metricLabel: string; value: number; rank: string; patch: string; quote: string }[] = [];
    const catalog = c.catalog ?? [];
    for (const i of this.usable(c) as SourceItem[]) {
      for (const s of sentences(i.text)) {
        const names = catalog.length ? mentionsIn(s, catalog).map((id) => catalog.find((e) => e.id === id)!.name) : [];
        if (!names.length) continue;
        for (const r of METRIC_RULES) {
          const all = [...s.matchAll(new RegExp(r.re.source, 'gi'))];
          if (!all.length) continue;
          const m = this.variant === 'A' ? all[0] : all[all.length - 1];
          const v = Number(m[1] ?? m[2]);
          if (!Number.isFinite(v)) continue;
          out.push({ source: i.id, subject: names[0], metric: r.metric, metricLabel: r.label, value: v, rank: 'unknown', patch: '', quote: s });
          if (out.length >= 30) return { stats: out, note: 'Rule-based collector: numbers next to stats words.' };
        }
      }
    }
    return { stats: out, note: `Rule-based collector ${this.variant}: numbers next to stats words in Reddit items (no model read them).` };
  }
}
