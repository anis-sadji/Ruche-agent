export type DiffLine = { type: 'same' | 'add' | 'del'; text: string };

// Small hand-rolled line-level LCS diff -- avoids pulling in a diff library
// dependency for what's otherwise a ~30-line algorithm. O(n*m); fine for the
// file sizes a settings/review screen actually needs, not meant for huge
// generated files.
export function diffLines(original: string, modified: string): DiffLine[] {
	const a = original.split('\n');
	const b = modified.split('\n');
	const n = a.length;
	const m = b.length;

	const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
	for (let i = n - 1; i >= 0; i -= 1) {
		for (let j = m - 1; j >= 0; j -= 1) {
			lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
		}
	}

	const result: DiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			result.push({ type: 'same', text: a[i] });
			i += 1;
			j += 1;
		} else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
			result.push({ type: 'del', text: a[i] });
			i += 1;
		} else {
			result.push({ type: 'add', text: b[j] });
			j += 1;
		}
	}
	while (i < n) {
		result.push({ type: 'del', text: a[i] });
		i += 1;
	}
	while (j < m) {
		result.push({ type: 'add', text: b[j] });
		j += 1;
	}
	return result;
}
