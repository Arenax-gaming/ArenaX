import { getDatabaseClient } from '../database.service';
import { kafkaClient } from './kafka.client';
import { logger } from '../logger.service';

export interface DlqEntryInput {
  topic: string;
  partition: number;
  offset: string;
  key?: string | null;
  payload: string;
  errorReason: string;
  errorDetail: string;
}

export class DlqService {
  private get db() {
    return getDatabaseClient();
  }

  /** Persist a DLQ entry to the kafka_dlq table. */
  async persist(input: DlqEntryInput) {
    return (this.db as any).kafkaDlq.create({ data: input });
  }

  /** List unresolved DLQ entries with pagination. */
  async listUnresolved(page: number, limit: number) {
    const skip = (page - 1) * limit;
    const where = { resolvedAt: null, archivedAt: null };
    const [total, entries] = await Promise.all([
      (this.db as any).kafkaDlq.count({ where }),
      (this.db as any).kafkaDlq.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          topic: true,
          partition: true,
          offset: true,
          errorReason: true,
          errorDetail: true,
          createdAt: true,
        },
      }),
    ]);
    return { total, page, limit, entries };
  }

  /** Find one DLQ entry by id (throws if not found). */
  async findById(id: string) {
    const entry = await (this.db as any).kafkaDlq.findUnique({ where: { id } });
    if (!entry) throw Object.assign(new Error('DLQ entry not found'), { statusCode: 404 });
    return entry;
  }

  /** Resubmit a DLQ entry's payload to the original topic. */
  async replay(id: string, adminId: string) {
    const entry = await this.findById(id);
    if (entry.resolvedAt) {
      throw Object.assign(new Error('DLQ entry already resolved'), { statusCode: 409 });
    }

    const producer = kafkaClient.getProducer();
    await producer.send({
      topic: entry.topic,
      messages: [
        {
          key: entry.key ?? undefined,
          value: entry.payload,
          headers: { 'dlq.replay': 'true', 'dlq.replayedBy': adminId },
        },
      ],
    });

    logger.info('DLQ entry replayed', { id, topic: entry.topic, adminId });

    return (this.db as any).kafkaDlq.update({
      where: { id },
      data: { resolvedAt: new Date(), resolvedBy: adminId },
    });
  }

  /** Archive entries older than 30 days (run as a scheduled job). */
  async archiveOld() {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const result = await (this.db as any).kafkaDlq.updateMany({
      where: { createdAt: { lt: cutoff }, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    logger.info('DLQ entries archived', { count: result.count });
    return result;
  }
}

export const dlqService = new DlqService();
