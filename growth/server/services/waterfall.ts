// Waterfall enrichment: try providers in priority order for one target field, validate each candidate, stop at
// the first acceptable result. Every attempt is recorded (provider, status, value, validation, credits, latency).
// Data credits for candidates rejected by validation are refunded, so only the winning provider costs data credits.
import { getPath, renderTemplate, evaluate } from '../lib/formula.ts';
import { callOperation, getProvider, availability, listProviders } from '../providers/registry.ts';
import { ProviderUnavailable } from '../providers/types.ts';
import type { Provides } from '../providers/types.ts';
import { ledger } from '../lib/credits.ts';

export interface WaterfallStep {
  provider: string;
  operation: string;
  inputs: Record<string, string>; // templates over row columns
  output_path: string; // where the candidate value lives in the provider result
  credential_id?: string | null;
  enabled?: boolean;
  condition?: string | null; // formula; step runs only when true
}

export interface WaterfallConfig {
  target: Provides | string;
  steps: WaterfallStep[];
  validation?: { provider: string; operation: string; input_key: string; status_path?: string; strategy: 'conservative' | 'balanced' | 'aggressive' | 'custom'; accept?: string[] } | null;
  min_confidence?: number | null; // e.g. Hunter score threshold, read from confidence_path
  confidence_path?: string | null;
  max_attempts?: number | null;
  retry?: { attempts: number; delay_ms: number } | null; // per step, for transient errors
}

export interface Attempt {
  provider: string;
  operation: string;
  status: 'found' | 'not_found' | 'rejected' | 'error' | 'skipped' | 'unavailable';
  value?: any;
  validation?: string | null;
  reason?: string;
  data_credits: number;
  refunded?: number;
  latency_ms?: number;
  key_source?: string;
}

const ACCEPT: Record<string, string[]> = {
  conservative: ['valid'],
  balanced: ['valid', 'catch_all'],
  aggressive: ['valid', 'catch_all', 'unknown'],
};

export const TARGETS: { id: Provides; label: string; entity: 'people' | 'companies'; defaultValidation?: string }[] = [
  { id: 'work_email', label: 'Work email', entity: 'people', defaultValidation: 'email' },
  { id: 'personal_email', label: 'Personal email', entity: 'people', defaultValidation: 'email' },
  { id: 'phone', label: 'Phone number', entity: 'people' },
  { id: 'mobile_phone', label: 'Mobile phone', entity: 'people' },
  { id: 'linkedin_url', label: 'LinkedIn profile', entity: 'people' },
  { id: 'job_title', label: 'Job title', entity: 'people' },
  { id: 'company_email', label: 'Company email', entity: 'companies', defaultValidation: 'email' },
  { id: 'company_phone', label: 'Company phone', entity: 'companies' },
  { id: 'company_domain', label: 'Company domain', entity: 'companies' },
  { id: 'company_linkedin', label: 'Company LinkedIn', entity: 'companies' },
  { id: 'headcount', label: 'Employee count', entity: 'companies' },
  { id: 'industry', label: 'Industry', entity: 'companies' },
  { id: 'tech_stack', label: 'Technologies', entity: 'companies' },
  { id: 'address', label: 'Address', entity: 'companies' },
];

// Output key guesses per target used when building a preset from provider metadata.
const OUTPUT_HINTS: Record<string, string[]> = {
  work_email: ['email', 'work_email'],
  personal_email: ['personal_email', 'email'],
  company_email: ['company_email'],
  phone: ['phone', 'mobile_phone', 'phone_number'],
  mobile_phone: ['mobile_phone', 'phone'],
  company_phone: ['company_phone', 'phone'],
  linkedin_url: ['linkedin_url'],
  company_linkedin: ['linkedin_url', 'company_linkedin'],
  company_domain: ['domain', 'company_domain'],
  job_title: ['title', 'job_title'],
  headcount: ['employees', 'employee_count', 'headcount'],
  industry: ['industry'],
  tech_stack: ['technologies', 'tech_stack'],
  address: ['address', 'headquarters_address'],
};

const INPUT_GUESS: Record<string, string[]> = {
  first_name: ['First Name', 'first_name'],
  last_name: ['Last Name', 'last_name'],
  full_name: ['Full Name', 'Name'],
  name: ['Full Name', 'Name'],
  domain: ['Company Domain', 'Domain', 'Website'],
  company_domain: ['Company Domain', 'Domain'],
  email: ['Email', 'Work Email'],
  linkedin_url: ['LinkedIn URL', 'LinkedIn'],
  company_name: ['Company Name', 'Company'],
  url: ['Website', 'URL', 'Domain'],
  query: ['Company Name', 'Name'],
};

// Suggested waterfall for a target: every operation that declares it provides the target, connected providers first.
export function presetFor(workspaceId: string, target: string, columnNames: string[] = []) {
  const steps: (WaterfallStep & { provider_name: string; availability: string; credits: number })[] = [];
  for (const p of listProviders()) {
    for (const op of p.operations) {
      if (!(op.provides ?? []).includes(target as Provides) || op.kind === 'verify') continue;
      const outKey = (OUTPUT_HINTS[target] ?? [target]).find((k) => op.outputs.some((o) => o.key === k)) ?? op.outputs[0]?.key;
      const inputs: Record<string, string> = {};
      for (const i of op.inputs) {
        const guess = (INPUT_GUESS[i.key] ?? []).find((g) => columnNames.some((n) => n.toLowerCase() === g.toLowerCase()));
        if (guess) inputs[i.key] = `{{${columnNames.find((n) => n.toLowerCase() === guess.toLowerCase())}}}`;
      }
      steps.push({ provider: p.id, provider_name: p.name, operation: op.id, inputs, output_path: outKey, availability: availability(workspaceId, p), credits: op.credits, enabled: true });
    }
  }
  const rank = (a: string) => (a === 'connected' ? 0 : a === 'platform' ? 1 : a === 'keyless' ? 2 : 3);
  steps.sort((a, b) => rank(a.availability) - rank(b.availability) || a.credits - b.credits);
  const t = TARGETS.find((x) => x.id === target);
  let validation: WaterfallConfig['validation'] = null;
  if (t?.defaultValidation === 'email') {
    const verifier = ['zerobounce', 'neverbounce'].find((id) => {
      const p = getProvider(id);
      return p && ['connected', 'platform'].includes(availability(workspaceId, p));
    });
    validation = verifier
      ? { provider: verifier, operation: verifier === 'zerobounce' ? 'validate_email' : 'verify_email', input_key: 'email', status_path: 'email_status', strategy: 'balanced' }
      : { provider: 'dns', operation: 'email_check', input_key: 'email', status_path: 'email_status', strategy: 'aggressive' };
  }
  return { target, steps, validation };
}

function resolveInputs(inputs: Record<string, string>, resolve: (k: string) => any) {
  const out: Record<string, any> = {};
  for (const [k, t] of Object.entries(inputs ?? {})) {
    const exact = String(t).match(/^\{\{\s*([^}|]+?)\s*\}\}$/);
    out[k] = exact ? resolve(exact[1]) : renderTemplate(String(t), resolve);
  }
  return out;
}

function blank(v: any) {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
}

export async function runWaterfall(workspaceId: string, cfg: WaterfallConfig, resolve: (k: string) => any, refId: string) {
  const attempts: Attempt[] = [];
  let dataCredits = 0;
  const accept = cfg.validation ? (cfg.validation.strategy === 'custom' ? cfg.validation.accept ?? ['valid'] : ACCEPT[cfg.validation.strategy] ?? ACCEPT.balanced) : null;
  const steps = cfg.steps.filter((s) => s.enabled !== false).slice(0, cfg.max_attempts ?? 20);
  for (const step of steps) {
    const provider = getProvider(step.provider, workspaceId);
    if (!provider) {
      attempts.push({ provider: step.provider, operation: step.operation, status: 'unavailable', reason: 'Unknown provider', data_credits: 0 });
      continue;
    }
    if (step.condition) {
      let ok = false;
      try {
        ok = !!evaluate(step.condition, { ref: resolve });
      } catch (e: any) {
        attempts.push({ provider: step.provider, operation: step.operation, status: 'skipped', reason: `Condition error: ${e.message}`, data_credits: 0 });
        continue;
      }
      if (!ok) {
        attempts.push({ provider: step.provider, operation: step.operation, status: 'skipped', reason: 'Condition not met', data_credits: 0 });
        continue;
      }
    }
    const input = resolveInputs(step.inputs, resolve);
    const op = provider.operations.find((o) => o.id === step.operation);
    const missing = op?.inputs.filter((i) => i.required && blank(input[i.key])).map((i) => i.label) ?? [];
    if (missing.length) {
      attempts.push({ provider: step.provider, operation: step.operation, status: 'skipped', reason: `Missing input: ${missing.join(', ')}`, data_credits: 0 });
      continue;
    }
    let outcome;
    const tries = Math.max(1, (cfg.retry?.attempts ?? 0) + 1);
    let lastErr: any = null;
    for (let t = 0; t < tries; t++) {
      try {
        outcome = await callOperation(workspaceId, step.provider, step.operation, input, { credentialId: step.credential_id, refType: 'cell_run', refId, chargeActions: false });
        lastErr = null;
        break;
      } catch (e: any) {
        lastErr = e;
        if (e instanceof ProviderUnavailable || !e?.retryable || t === tries - 1) break;
        await new Promise((r) => setTimeout(r, cfg.retry?.delay_ms ?? 1000));
      }
    }
    if (lastErr) {
      attempts.push({ provider: step.provider, operation: step.operation, status: lastErr instanceof ProviderUnavailable ? 'unavailable' : 'error', reason: String(lastErr.message ?? lastErr), data_credits: 0 });
      continue;
    }
    const value = outcome!.result.status === 'found' ? getPath(outcome!.result.data, step.output_path) : null;
    const attempt: Attempt = { provider: step.provider, operation: step.operation, status: blank(value) ? 'not_found' : 'found', value: blank(value) ? undefined : value, data_credits: outcome!.dataCredits, latency_ms: outcome!.latencyMs, key_source: outcome!.keySource };
    dataCredits += outcome!.dataCredits;
    if (blank(value)) {
      attempts.push(attempt);
      continue;
    }
    if (cfg.min_confidence && cfg.confidence_path) {
      const conf = Number(getPath(outcome!.result.data, cfg.confidence_path));
      if (Number.isFinite(conf) && conf < cfg.min_confidence) {
        refund(workspaceId, attempt, refId, `confidence ${conf} below ${cfg.min_confidence}`);
        dataCredits -= attempt.refunded ?? 0;
        attempts.push({ ...attempt, status: 'rejected', reason: `Confidence ${conf} < ${cfg.min_confidence}` });
        continue;
      }
    }
    if (cfg.validation && accept) {
      try {
        const v = await callOperation(workspaceId, cfg.validation.provider, cfg.validation.operation, { [cfg.validation.input_key]: value }, { refType: 'cell_run', refId, chargeActions: false });
        dataCredits += v.dataCredits;
        const status = String(getPath(v.result.data, cfg.validation.status_path ?? 'email_status') ?? 'unknown');
        attempt.validation = status;
        attempt.data_credits += v.dataCredits;
        if (!accept.includes(status)) {
          refund(workspaceId, attempt, refId, `validation ${status}`, outcome!.dataCredits);
          dataCredits -= attempt.refunded ?? 0;
          attempts.push({ ...attempt, status: 'rejected', reason: `Validation returned ${status} (accepting ${accept.join(', ')})` });
          continue;
        }
      } catch (e: any) {
        attempt.validation = 'error';
        attempts.push({ ...attempt, status: 'rejected', reason: `Validation failed: ${e.message}` });
        continue;
      }
    }
    attempts.push(attempt);
    return { status: 'success' as const, value, provider: step.provider, attempts, dataCredits, validation: attempt.validation ?? null, raw: outcome!.result.data };
  }
  const allUnavailable = attempts.length > 0 && attempts.every((a) => a.status === 'unavailable' || a.status === 'skipped');
  return { status: 'no_result' as const, value: null, provider: null, attempts, dataCredits, validation: null, raw: null, allUnavailable };
}

function refund(workspaceId: string, attempt: Attempt, refId: string, why: string, amount = attempt.data_credits) {
  if (amount > 0) {
    ledger(workspaceId, 'data', amount, 'refund', { provider: attempt.provider, refType: 'cell_run', refId, description: `Waterfall refund: ${attempt.provider} result rejected (${why})` });
    attempt.refunded = amount;
  }
}

export function estimateWaterfall(workspaceId: string, cfg: WaterfallConfig) {
  let min = Infinity;
  let max = 0;
  const steps = cfg.steps.filter((s) => s.enabled !== false);
  for (const s of steps) {
    const p = getProvider(s.provider, workspaceId);
    const op = p?.operations.find((o) => o.id === s.operation);
    if (!p || !op) continue;
    const cost = availability(workspaceId, p) === 'platform' ? op.credits : 0;
    min = Math.min(min, cost);
    max += cost;
  }
  return { data_min: Number.isFinite(min) ? min : 0, data_max: max, actions: 1 };
}
