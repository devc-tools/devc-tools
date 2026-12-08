// A JSON Schema validator for the keywords `devc-sbx/schema/policy.schema.json` uses, so the
// CLI checks the policy it writes against the very file the proxy's loader follows, with no
// dependency. A keyword it does not know is an error rather than ignored: a schema change that
// needs a new keyword must come with code here.

type Schema = Record<string, unknown>;

const ANNOTATIONS = new Set([
  '$schema',
  '$id',
  'title',
  'description',
  'default',
  '$defs',
]);
const KNOWN = new Set([
  ...ANNOTATIONS,
  'type',
  'const',
  'enum',
  'pattern',
  'minLength',
  'required',
  'properties',
  'additionalProperties',
  'propertyNames',
  'items',
  '$ref',
  'if',
  'then',
  'else',
  'not',
  'minItems',
  'uniqueItems',
  'oneOf',
  'dependentRequired',
]);

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeMatches(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  return actual === t || (t === 'number' && actual === 'integer');
}

/** Validates `value` against `root`; returns the problems found, empty when valid. */
export function validateSchema(root: Schema, value: unknown): string[] {
  const errors: string[] = [];

  const resolveRef = (ref: string): Schema => {
    if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`);
    let node: unknown = root;
    for (const part of ref.slice(2).split('/')) {
      node = (node as Schema)[part];
      if (node === undefined) throw new Error(`unresolved $ref ${ref}`);
    }
    return node as Schema;
  };

  const check = (schema: Schema, v: unknown, at: string, out: string[]) => {
    for (const k of Object.keys(schema)) {
      if (!KNOWN.has(k)) throw new Error(`schema keyword "${k}" not supported`);
    }
    if (schema.$ref !== undefined) {
      check(resolveRef(schema.$ref as string), v, at, out);
    }
    if (schema.type !== undefined) {
      const types = Array.isArray(schema.type) ? schema.type : [schema.type];
      if (!types.some((t) => typeMatches(v, t as string))) {
        out.push(`${at}: must be ${types.join(' or ')}`);
        return;
      }
    }
    if (
      'const' in schema && JSON.stringify(v) !== JSON.stringify(schema.const)
    ) {
      out.push(`${at}: must be ${JSON.stringify(schema.const)}`);
    }
    if (
      Array.isArray(schema.enum) &&
      !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))
    ) {
      out.push(`${at}: must be one of ${JSON.stringify(schema.enum)}`);
    }
    if (typeof v === 'string') {
      if (
        typeof schema.pattern === 'string' &&
        !new RegExp(schema.pattern, 'u').test(v)
      ) {
        out.push(
          `${at}: ${JSON.stringify(v)} does not match ${schema.pattern}`,
        );
      }
      if (
        typeof schema.minLength === 'number' &&
        [...v].length < schema.minLength
      ) {
        out.push(`${at}: shorter than ${schema.minLength}`);
      }
    }
    if (typeOf(v) === 'object') {
      const o = v as Record<string, unknown>;
      for (const r of (schema.required as string[] | undefined) ?? []) {
        if (!(r in o)) out.push(`${at}: missing "${r}"`);
      }
      const props = (schema.properties as Record<string, Schema>) ?? {};
      for (const [k, sub] of Object.entries(o)) {
        if (schema.propertyNames !== undefined) {
          check(schema.propertyNames as Schema, k, `${at} key "${k}"`, out);
        }
        if (k in props) {
          check(props[k], sub, `${at}.${k}`, out);
        } else if (schema.additionalProperties === false) {
          out.push(`${at}: unknown key "${k}"`);
        } else if (
          typeof schema.additionalProperties === 'object' &&
          schema.additionalProperties !== null
        ) {
          check(schema.additionalProperties as Schema, sub, `${at}.${k}`, out);
        }
      }
    }
    if (Array.isArray(v) && schema.items !== undefined) {
      v.forEach((item, i) =>
        check(schema.items as Schema, item, `${at}[${i}]`, out)
      );
    }
    if (Array.isArray(v)) {
      if (typeof schema.minItems === 'number' && v.length < schema.minItems) {
        out.push(`${at}: fewer than ${schema.minItems} items`);
      }
      if (
        schema.uniqueItems === true &&
        new Set(v.map((x) => JSON.stringify(x))).size !== v.length
      ) {
        out.push(`${at}: lists an item twice`);
      }
    }
    if (typeOf(v) === 'object' && schema.dependentRequired !== undefined) {
      const o = v as Record<string, unknown>;
      for (
        const [k, needs] of Object.entries(
          schema.dependentRequired as Record<string, string[]>,
        )
      ) {
        if (!(k in o)) continue;
        for (const n of needs) {
          if (!(n in o)) out.push(`${at}: "${k}" needs "${n}"`);
        }
      }
    }
    if (Array.isArray(schema.oneOf)) {
      const matching = (schema.oneOf as Schema[]).filter((sub) => {
        const errs: string[] = [];
        check(sub, v, at, errs);
        return errs.length === 0;
      }).length;
      if (matching !== 1) {
        out.push(
          `${at}: must match exactly one of ${schema.oneOf.length} forms (matches ${matching})`,
        );
      }
    }
    if (schema.not !== undefined) {
      const sub: string[] = [];
      check(schema.not as Schema, v, at, sub);
      if (sub.length === 0) {
        out.push(`${at}: must not match ${JSON.stringify(schema.not)}`);
      }
    }
    if (schema.if !== undefined) {
      const sub: string[] = [];
      check(schema.if as Schema, v, at, sub);
      if (sub.length === 0 && schema.then !== undefined) {
        check(schema.then as Schema, v, at, out);
      } else if (sub.length > 0 && schema.else !== undefined) {
        check(schema.else as Schema, v, at, out);
      }
    }
  };

  check(root, value, '$', errors);
  return errors;
}
