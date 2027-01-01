import { randomUUID } from 'crypto';
import type { EmittedEvent } from './turn-types';

// The events the interface draws: an action card, its result, a reply, and
// the state of the turn.

// Full event for an action stopped before it ran. The real one, with its
// approval details, is built in tool-executor.ts.
export function actionEvent(
  id: string,
  roleLabel: string | undefined,
  toolName: string,
  action: Record<string, unknown>,
  summary = toolName
): EmittedEvent {
  return {
    id,
    timestamp: new Date().toISOString(),
    kind: 'ActionEvent',
    source: 'agent',
    agent_role: roleLabel,
    tool_name: toolName,
    thought: [],
    summary,
    action
  };
}

export function observationEvent(
  actionId: string,
  roleLabel: string | undefined,
  text: string,
  kind = 'FileEditorObservation'
): EmittedEvent {
  return {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    kind: 'ObservationEvent',
    source: 'environment',
    agent_role: roleLabel,
    action_id: actionId,
    observation: { kind, content: [{ type: 'text', text }] }
  };
}

// What the reviewer decided about an action, kept in the conversation.
export function reviewEvent(actionId: string, roleLabel: string | undefined, details: Record<string, unknown>): EmittedEvent {
  return {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    kind: 'ActionReviewEvent',
    source: 'environment',
    agent_role: roleLabel,
    action_id: actionId,
    ...details
  };
}

export function messageEvent(text: string, roleLabel?: string): EmittedEvent {
  return {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    kind: 'MessageEvent',
    source: 'agent',
    agent_role: roleLabel,
    llm_message: { role: 'assistant', content: [{ type: 'text', text }] }
  };
}

export function statusEvent(value: string): EmittedEvent {
  return { kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value };
}
