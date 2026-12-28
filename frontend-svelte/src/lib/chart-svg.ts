// Client-side bar/line/pie chart rendering -- explicit request: charts must
// render inline in the message, the exact same way Mermaid diagrams already
// do (a fenced code block the model writes directly into its reply, parsed
// and drawn on the client, not a separate backend tool call producing a
// downloadable file). This is a straight port of the SVG-building logic
// backend-node/agent/tools.ts's create_chart tool uses (kept for cases that
// specifically need a standalone PNG file, e.g. to attach elsewhere) -- pure
// string-building with no Node dependency, so it runs unchanged in the
// browser. Keep the two in sync if the visual design changes.

export type ChartSeries = { name?: string; values: number[] };
export type ChartSpec = {
	type: 'bar' | 'line' | 'pie';
	title?: string;
	labels: string[];
	series: ChartSeries[];
};

const CHART_COLORS = ['#4C6EF5', '#F76707', '#37B24D', '#F03E3E', '#AE3EC9', '#1098AD', '#F59F00', '#495057'];
const CHART_FONT = 'Segoe UI, Arial, sans-serif';

function escapeXml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Rounds an axis ceiling up to a "nice" 1/2/5-times-a-power-of-ten value
// (e.g. 137 -> 200, 42 -> 50) so gridline labels read like a real chart
// would, not an arbitrary max-value fraction.
function niceMax(value: number): number {
	if (value <= 0) return 1;
	const exponent = Math.floor(Math.log10(value));
	const magnitude = Math.pow(10, exponent);
	const residual = value / magnitude;
	const niceResidual = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
	return niceResidual * magnitude;
}

function formatAxisNumber(value: number): string {
	return Number(value.toFixed(2)).toString();
}

function buildAxisChartSvg(kind: 'bar' | 'line', title: string, labels: string[], series: ChartSeries[]): string {
	const width = 900;
	const height = 550;
	const marginLeft = 70;
	const marginRight = 30;
	const marginTop = title ? 70 : 30;
	const legendNeeded = series.length > 1;
	const marginBottom = 60 + (legendNeeded ? 30 : 0);
	const plotWidth = width - marginLeft - marginRight;
	const plotHeight = height - marginTop - marginBottom;

	const maxValue = niceMax(Math.max(0, ...series.flatMap((s) => s.values)) || 1);
	const tickCount = 5;
	const n = labels.length;

	const parts: string[] = [];
	parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
	parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#fbfbfd"/>`);
	if (title) {
		parts.push(
			`<text x="${width / 2}" y="34" text-anchor="middle" font-family="${CHART_FONT}" font-size="23" font-weight="700" fill="#1a1a1a">${escapeXml(title)}</text>`
		);
	}

	for (let i = 0; i <= tickCount; i++) {
		const value = (maxValue / tickCount) * i;
		const y = marginTop + plotHeight - (value / maxValue) * plotHeight;
		parts.push(`<line x1="${marginLeft}" y1="${y}" x2="${marginLeft + plotWidth}" y2="${y}" stroke="#e9ecef" stroke-width="1" stroke-dasharray="3,3"/>`);
		parts.push(
			`<text x="${marginLeft - 10}" y="${y + 4}" text-anchor="end" font-family="${CHART_FONT}" font-size="12" fill="#495057">${formatAxisNumber(value)}</text>`
		);
	}
	parts.push(
		`<line x1="${marginLeft}" y1="${marginTop + plotHeight}" x2="${marginLeft + plotWidth}" y2="${marginTop + plotHeight}" stroke="#adb5bd" stroke-width="1.5"/>`
	);

	if (kind === 'bar') {
		const groupWidth = plotWidth / Math.max(n, 1);
		const barPadding = groupWidth * 0.15;
		const barsPerGroup = Math.max(series.length, 1);
		const barWidth = (groupWidth - barPadding * 2) / barsPerGroup;
		labels.forEach((label, i) => {
			const groupX = marginLeft + i * groupWidth;
			series.forEach((s, si) => {
				const value = s.values[i] ?? 0;
				const barHeight = (value / maxValue) * plotHeight;
				const x = groupX + barPadding + si * barWidth;
				const y = marginTop + plotHeight - barHeight;
				parts.push(
					`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(barWidth * 0.85).toFixed(1)}" height="${Math.max(barHeight, 0).toFixed(1)}" fill="${CHART_COLORS[si % CHART_COLORS.length]}" rx="6"/>`
				);
			});
			parts.push(
				`<text x="${(groupX + groupWidth / 2).toFixed(1)}" y="${marginTop + plotHeight + 20}" text-anchor="middle" font-family="${CHART_FONT}" font-size="12" fill="#495057">${escapeXml(label)}</text>`
			);
		});
	} else {
		const stepX = n > 1 ? plotWidth / (n - 1) : 0;
		series.forEach((s, si) => {
			const points = labels.map((_, i) => {
				const value = s.values[i] ?? 0;
				const x = marginLeft + (n > 1 ? i * stepX : plotWidth / 2);
				const y = marginTop + plotHeight - (value / maxValue) * plotHeight;
				return `${x.toFixed(1)},${y.toFixed(1)}`;
			});
			parts.push(
				`<polyline points="${points.join(' ')}" fill="none" stroke="${CHART_COLORS[si % CHART_COLORS.length]}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`
			);
			labels.forEach((_, i) => {
				const value = s.values[i] ?? 0;
				const x = marginLeft + (n > 1 ? i * stepX : plotWidth / 2);
				const y = marginTop + plotHeight - (value / maxValue) * plotHeight;
				parts.push(
					`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${CHART_COLORS[si % CHART_COLORS.length]}" stroke="#fbfbfd" stroke-width="2"/>`
				);
			});
		});
		labels.forEach((label, i) => {
			const x = marginLeft + (n > 1 ? i * stepX : plotWidth / 2);
			parts.push(
				`<text x="${x.toFixed(1)}" y="${marginTop + plotHeight + 20}" text-anchor="middle" font-family="${CHART_FONT}" font-size="12" fill="#495057">${escapeXml(label)}</text>`
			);
		});
	}

	if (legendNeeded) {
		const legendY = height - 24;
		let legendX = marginLeft;
		series.forEach((s, si) => {
			const label = s.name || `Série ${si + 1}`;
			parts.push(`<rect x="${legendX}" y="${legendY - 10}" width="12" height="12" fill="${CHART_COLORS[si % CHART_COLORS.length]}" rx="2"/>`);
			parts.push(`<text x="${legendX + 18}" y="${legendY}" font-family="${CHART_FONT}" font-size="12" fill="#495057">${escapeXml(label)}</text>`);
			legendX += 18 + label.length * 7 + 24;
		});
	}

	parts.push('</svg>');
	return parts.join('');
}

function buildPieSvg(title: string, labels: string[], values: number[]): string {
	const width = 900;
	const height = 550;
	const cx = 300;
	const cy = title ? height / 2 + 15 : height / 2;
	const radius = 190;
	const total = values.reduce((a, b) => a + b, 0) || 1;

	const parts: string[] = [];
	parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
	parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#fbfbfd"/>`);
	if (title) {
		parts.push(
			`<text x="${width / 2}" y="34" text-anchor="middle" font-family="${CHART_FONT}" font-size="23" font-weight="700" fill="#1a1a1a">${escapeXml(title)}</text>`
		);
	}

	let angle = -Math.PI / 2;
	labels.forEach((label, i) => {
		const value = values[i] ?? 0;
		const fraction = value / total;
		const nextAngle = angle + fraction * Math.PI * 2;
		const color = CHART_COLORS[i % CHART_COLORS.length];
		if (fraction >= 0.9999) {
			parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${color}"/>`);
		} else if (fraction > 0) {
			const x1 = cx + radius * Math.cos(angle);
			const y1 = cy + radius * Math.sin(angle);
			const x2 = cx + radius * Math.cos(nextAngle);
			const y2 = cy + radius * Math.sin(nextAngle);
			const largeArc = fraction > 0.5 ? 1 : 0;
			parts.push(
				`<path d="M${cx},${cy} L${x1.toFixed(2)},${y1.toFixed(2)} A${radius},${radius} 0 ${largeArc} 1 ${x2.toFixed(2)},${y2.toFixed(2)} Z" fill="${color}" stroke="#fbfbfd" stroke-width="2" stroke-linejoin="round"/>`
			);
		}
		angle = nextAngle;
	});

	const legendX = 620;
	let legendY = cy - (labels.length * 24) / 2;
	labels.forEach((label, i) => {
		const value = values[i] ?? 0;
		const pct = total > 0 ? Math.round((value / total) * 100) : 0;
		const color = CHART_COLORS[i % CHART_COLORS.length];
		parts.push(`<rect x="${legendX}" y="${legendY - 10}" width="14" height="14" fill="${color}" rx="2"/>`);
		parts.push(
			`<text x="${legendX + 20}" y="${legendY + 1}" font-family="${CHART_FONT}" font-size="13" fill="#212529">${escapeXml(label)} (${pct}%)</text>`
		);
		legendY += 26;
	});

	parts.push('</svg>');
	return parts.join('');
}

// Throws on a spec that doesn't have enough to draw anything -- the caller
// (Markdown.svelte) catches this the same way it already catches a Mermaid
// syntax error, showing one clean themed fallback note either way.
export function buildChartSvg(spec: ChartSpec): string {
	const type = spec.type === 'line' || spec.type === 'pie' ? spec.type : 'bar';
	const labels = Array.isArray(spec.labels) ? spec.labels.map((l) => String(l)) : [];
	const series = Array.isArray(spec.series) ? spec.series : [];
	if (labels.length === 0 || series.length === 0 || series.every((s) => !s.values?.length)) {
		throw new Error('empty chart spec');
	}
	const title = spec.title ?? '';
	return type === 'pie' ? buildPieSvg(title, labels, series[0].values ?? []) : buildAxisChartSvg(type, title, labels, series);
}
