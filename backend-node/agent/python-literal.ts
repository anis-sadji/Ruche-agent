// Single, shared way to put a value coming from the model, a file or a web
// page inside a generated Python script.
//
// Hand-written quoting (r'${value}', '${value}', r'''${value}''') breaks on
// an apostrophe and, worse, lets a crafted value close the string and run its
// own code. Everything here returns a complete Python expression, quotes
// included, made only of printable ASCII: no value can end the literal early.

// JSON's escapes (\" \\ \n \t \uXXXX) mean the same thing in a normal Python
// string. The one difference is characters above U+FFFF, which Python needs
// as \UXXXXXXXX instead of two \uXXXX halves.
export function pyStr(value: string): string {
  let out = '"';
  for (const char of String(value)) {
    const code = char.codePointAt(0)!;
    if (char === '"' || char === '\\') out += `\\${char}`;
    else if (code >= 0x20 && code < 0x7f) out += char;
    else if (code > 0xffff) out += `\\U${code.toString(16).padStart(8, '0')}`;
    // A lone surrogate cannot be written to a UTF-8 file by Python.
    else if (code >= 0xd800 && code <= 0xdfff) out += '\\ufffd';
    else out += `\\u${code.toString(16).padStart(4, '0')}`;
  }
  return `${out}"`;
}

export function pyOptStr(value: string | undefined | null): string {
  return value === undefined || value === null ? 'None' : pyStr(value);
}

// Any JSON-like value as a Python literal. JSON.stringify() alone is not
// enough: true/false/null are not Python names.
export function pyValue(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'string') return pyStr(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'None';
  if (Array.isArray(value)) return `[${value.map(pyValue).join(', ')}]`;
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${pyStr(k)}: ${pyValue(v)}`)
      .join(', ')}}`;
  }
  return pyStr(String(value));
}
