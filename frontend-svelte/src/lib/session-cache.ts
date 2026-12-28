import type { Conversation } from './api/conversation';
import type { ProjetYEvent } from './conversation-events';

// Session-scoped, RAM-only caches -- deliberately NOT persisted anywhere
// (no localStorage/disk: the user explicitly refused storing data locally).
// The first visit to a screen pays the fetch once; every revisit within the
// same app session paints instantly from RAM while a background refresh
// reconciles with the backend. Closing the app empties everything.
export const listCache: { conversations: Conversation[] | null } = { conversations: null };
export const infoCache = new Map<string, Conversation>();
export const eventsCache = new Map<string, ProjetYEvent[]>();
