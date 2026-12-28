import { api } from './client';

export type GitChangeStatus = 'A' | 'D' | 'M' | 'R' | 'U';
export type GitChange = { path: string; status: GitChangeStatus };
export type GitDiff = { original: string; modified: string };

// No repository-attachment UI in this app (see project-svelte-rewrite memory)
// so the workspace is always the plain default path -- matches
// getGitPath(conversationId, undefined, false) in the old app when no
// repository/sandbox-grouping is set (the default sandbox_grouping_strategy
// is NO_GROUPING).
export const DEFAULT_WORKSPACE_PATH = '/workspace/project';

export function getGitChanges(conversationId: string) {
	return api.get<GitChange[]>(
		`/api/v1/app-conversations/${conversationId}/git/changes?path=${encodeURIComponent(DEFAULT_WORKSPACE_PATH)}`
	);
}

export function getGitDiff(conversationId: string, relativeFilePath: string) {
	const absolutePath = `${DEFAULT_WORKSPACE_PATH}/${relativeFilePath}`;
	return api.get<GitDiff>(
		`/api/v1/app-conversations/${conversationId}/git/diff?path=${encodeURIComponent(absolutePath)}`
	);
}

export function readConversationFile(conversationId: string, filePath: string) {
	return api.get<string>(
		`/api/v1/app-conversations/${conversationId}/file?file_path=${encodeURIComponent(filePath)}`
	);
}
