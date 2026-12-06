export type KnowledgeOption = { id: string; name: string };
export type SourceCatalog = { channels: KnowledgeOption[]; roles: KnowledgeOption[] };
export type SourceJobStatus = 'IDLE' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
export type SourceJob = { id: string; status: SourceJobStatus; processedCount?: number };
export type SourceView = {
  id: string;
  channelId: string;
  channelName: string | null;
  trustedRoleIds: string[];
  enabled: boolean;
  token: string;
  syncStatus: SourceJobStatus;
};
export type SourcesView = {
  sources: SourceView[];
  catalog: SourceCatalog | null;
  questions: { id: string; question: string; createdAt: string }[];
  nextCursor: string | null;
  latestAnalysis: SourceJob | null;
};
export type SourceCommand =
  | {
      action: 'configure';
      channelId: string;
      trustedRoleIds: string[];
      token: string | null;
      enabled: boolean;
    }
  | { action: 'sync'; sourceId: string }
  | { action: 'analyze' };
