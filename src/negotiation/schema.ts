/*
 * A small JSON-Schema subset, used twice: sent to the model as a structured-output schema
 * (OpenAI "strict" compatible: every object closed and fully required, optional values as
 * `null`), and used locally to validate whatever comes back — whichever provider or mock
 * produced it.
 */

export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: (string | number | boolean | null)[];
  anyOf?: JsonSchema[];
  description?: string;
}

/**
 * Enums of IDs (concerns, evidence, parameters). They are sent to the model like any enum, so
 * strict structured output cannot produce an unknown ID; but when validating locally with
 * `relaxIds`, an unknown ID is left for the orchestrator to drop and flag, instead of throwing
 * away a whole answer over one citation.
 */
const ID_ENUMS = new WeakSet<JsonSchema>();
export const ids = (values: string[], description?: string): JsonSchema => {
  const s = str(description, values);
  ID_ENUMS.add(s);
  return s;
};

export const str = (description?: string, values?: string[]): JsonSchema =>
  values && values.length ? { type: 'string', enum: values, ...(description ? { description } : {}) } : { type: 'string', ...(description ? { description } : {}) };
export const num = (description?: string): JsonSchema => ({ type: 'number', ...(description ? { description } : {}) });
export const arr = (items: JsonSchema, description?: string): JsonSchema => ({ type: 'array', items, ...(description ? { description } : {}) });
export const nullable = (s: JsonSchema): JsonSchema => ({ anyOf: [s, { type: 'null' }] });
/** A closed object whose every property is required (what strict structured outputs expect). */
export const obj = (properties: Record<string, JsonSchema>, description?: string): JsonSchema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
  ...(description ? { description } : {}),
});

const preview = (vals: unknown[]) => (vals.length > 8 ? [...vals.slice(0, 8).map((v) => JSON.stringify(v)), `… ${vals.length - 8} more`] : vals.map((v) => JSON.stringify(v))).join(', ');

export interface ValidateOptions {
  /** accept any string where the schema lists allowed IDs (see `ids`) */
  relaxIds?: boolean;
}

/** Returns a list of problems; empty means valid. */
export function validateJson(value: unknown, schema: JsonSchema, path = '$', opts: ValidateOptions = {}): string[] {
  if (schema.anyOf) {
    const branches = schema.anyOf.map((s) => validateJson(value, s, path, opts));
    return branches.some((b) => b.length === 0) ? [] : [`${path}: matches no allowed shape (${branches.map((b) => b[0]).join(' | ')})`];
  }
  const errs: string[] = [];
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`${path}: expected an object`];
      const o = value as Record<string, unknown>;
      for (const k of schema.required ?? []) if (!(k in o)) errs.push(`${path}.${k}: missing`);
      for (const [k, v] of Object.entries(o)) {
        const sub = schema.properties?.[k];
        if (sub) errs.push(...validateJson(v, sub, `${path}.${k}`, opts));
        else if (schema.additionalProperties === false) errs.push(`${path}.${k}: unexpected field`);
      }
      return errs;
    }
    case 'array':
      if (!Array.isArray(value)) return [`${path}: expected an array`];
      if (schema.items) value.forEach((v, i) => errs.push(...validateJson(v, schema.items!, `${path}[${i}]`, opts)));
      return errs;
    case 'string':
      if (typeof value !== 'string') return [`${path}: expected a string`];
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return [`${path}: expected a number`];
      break;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return [`${path}: expected an integer`];
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return [`${path}: expected true or false`];
      break;
    case 'null':
      if (value !== null) return [`${path}: expected null`];
      break;
  }
  if (schema.enum && !(opts.relaxIds && ID_ENUMS.has(schema)) && !schema.enum.includes(value as string)) errs.push(`${path}: ${JSON.stringify(value)} is not one of ${preview(schema.enum)}`);
  return errs;
}

/** Parse model text as JSON, tolerating ```json fences and text around one object. */
export function parseJsonLoose(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) return JSON.parse(fenced[1]);
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error('response is not JSON');
  }
}
