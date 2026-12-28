import { api } from './client';

export type LLMProvider = { name: string; verified: boolean };
export type LLMModel = {
	provider: string | null;
	name: string;
	verified: boolean;
	hidden?: boolean;
	canonical?: string;
};

export async function searchProviders(): Promise<LLMProvider[]> {
	const page = await api.get<{ items: LLMProvider[]; next_page_id: string | null }>(
		'/api/v1/config/providers/search?limit=100'
	);
	return page.items;
}

export async function searchModels(provider: string): Promise<LLMModel[]> {
	const models: LLMModel[] = [];
	let pageId: string | undefined;
	// The catalog can exceed one page (100) for large providers -- follow
	// next_page_id rather than silently truncating the dropdown.
	for (let i = 0; i < 10; i += 1) {
		const params = new URLSearchParams({ provider__eq: provider, limit: '100' });
		if (pageId) params.set('page_id', pageId);
		const page = await api.get<{ items: LLMModel[]; next_page_id: string | null }>(
			`/api/v1/config/models/search?${params.toString()}`
		);
		models.push(...page.items);
		if (!page.next_page_id) break;
		pageId = page.next_page_id;
	}
	return models;
}
