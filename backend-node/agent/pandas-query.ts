// DataFrame.query() evaluates an expression written by the model. pandas
// resolves "@name" against the script's own variables and allows any method
// call, so an unchecked filter could read, write or run anything. Only what a
// filter needs is let through.
const ALLOWED_ATTRIBUTES = new Set([
  'str', 'dt', 'contains', 'startswith', 'endswith', 'match', 'fullmatch', 'lower', 'upper', 'strip', 'len', 'isin',
  'isna', 'isnull', 'notna', 'notnull', 'between', 'abs', 'round', 'fillna', 'mean', 'median', 'min', 'max', 'sum',
  'std', 'quantile', 'count', 'year', 'month', 'day', 'hour', 'minute', 'dayofweek', 'weekday', 'quarter', 'date',
  'duplicated', 'shift', 'diff', 'rank', 'eq', 'ne', 'lt', 'le', 'gt', 'ge'
]);

// Returns the reason to refuse, or null when the filter is fine.
export function pandasQueryProblem(query: string): string | null {
  // Quoted values and `column names` may contain anything.
  const code = query.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g, ' "" ');
  if (/['`]/.test(code) || code.replace(/""/g, '').includes('"')) return 'unbalanced quotes';
  if (code.includes('@')) return '"@" variables are not allowed, use column names only';
  if (code.includes('__')) return 'names containing "__" are not allowed outside quotes or backticks';
  for (const [, name] of code.matchAll(/\.\s*([^\W\d]\w*)/gu)) {
    if (!ALLOWED_ATTRIBUTES.has(name)) return `".${name}" is not allowed in a filter`;
  }
  return null;
}
