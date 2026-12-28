// Thin fetch wrapper. In dev, Vite proxies /api and /ws to the Node backend
// (see vite.config.ts) so this can always use relative paths -- same-origin,
// no CORS, no base-URL config to keep in sync between envs.
export class ApiError extends Error {
	status: number;
	body: unknown;

	constructor(status: number, body: unknown) {
		super(typeof body === 'object' && body && 'error' in body ? String((body as any).error) : `Request failed (${status})`);
		this.status = status;
		this.body = body;
	}
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(path, {
		method,
		headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
		body: body !== undefined ? JSON.stringify(body) : undefined
	});

	const contentType = res.headers.get('content-type') ?? '';
	const data = contentType.includes('application/json') ? await res.json() : await res.text();

	if (!res.ok) throw new ApiError(res.status, data);
	return data as T;
}

export const api = {
	get: <T>(path: string) => request<T>('GET', path),
	post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
	put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
	patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
	delete: <T>(path: string) => request<T>('DELETE', path)
};
