import { prisma } from './prisma';
import { getKnowledgeAccessGuildId } from './knowledge-access-contract';
import { createKnowledgeAccessService } from './knowledge-access-service';

export function getKnowledgeAccessService() {
  return createKnowledgeAccessService(prisma, getKnowledgeAccessGuildId(process.env));
}
