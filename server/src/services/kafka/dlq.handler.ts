import { EachMessagePayload, KafkaMessage } from 'kafkajs';
import { kafkaClient } from './kafka.client';
import { dlqService } from './dlq.service';
import { logger } from '../logger.service';

/**
 * Routes poison-pill messages to their domain DLQ topic AND persists
 * metadata to the kafka_dlq database table for admin visibility and replay.
 */
export class DLQHandler {
  static async send(
    dlqTopic: string,
    original: KafkaMessage,
    reason: string,
    detail: string,
    msgCtx?: Pick<EachMessagePayload, 'partition'>,
  ): Promise<void> {
    // 1. Forward the raw message to the DLQ Kafka topic
    try {
      const producer = kafkaClient.getProducer();
      await producer.send({
        topic: dlqTopic,
        messages: [
          {
            key: original.key,
            value: original.value,
            headers: {
              ...original.headers,
              'dlq.reason': reason,
              'dlq.detail': detail.slice(0, 512),
              'dlq.timestamp': new Date().toISOString(),
              'dlq.originalTopic': dlqTopic.replace('.dlq', ''),
            },
          },
        ],
      });
      logger.warn('Message forwarded to DLQ topic', { dlqTopic, reason });
    } catch (err) {
      logger.error('Failed to write to DLQ topic', {
        dlqTopic,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    // 2. Persist metadata to the database — failure here must not crash the consumer
    try {
      await dlqService.persist({
        topic: dlqTopic.replace('.dlq', ''),
        partition: msgCtx?.partition ?? 0,
        offset: original.offset,
        key: original.key?.toString() ?? null,
        payload: original.value?.toString() ?? '',
        errorReason: reason,
        errorDetail: detail.slice(0, 2000),
      });
      logger.info('DLQ entry persisted to DB', { topic: dlqTopic, reason });
    } catch (err) {
      logger.error('Failed to persist DLQ entry to DB', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
