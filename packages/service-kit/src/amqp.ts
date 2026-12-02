import amqp from 'amqplib';
import type { Channel, ChannelModel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import type { FastifyBaseLogger } from 'fastify';

export const EVENTS_EXCHANGE = 'cineseat.events';
const RETRY_DELAY_MS = 1000;

export type MessageHandler = (message: ConsumeMessage, channel: Channel) => Promise<void>;
export type QueueSetup = (channel: Channel) => Promise<string>;

/**
 * A RabbitMQ connection that reconnects on its own. Publishing waits for the
 * broker's confirmation; consumers are re-created after every reconnection.
 */
export class AmqpClient {
  private model?: ChannelModel;
  private connecting?: Promise<ChannelModel>;
  private confirmChannel?: Promise<ConfirmChannel>;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly log: FastifyBaseLogger,
  ) {}

  get connected(): boolean {
    return this.model !== undefined;
  }

  async publish(routingKey: string, payload: unknown, options: { messageId: string; headers?: Record<string, unknown> }): Promise<void> {
    const channel = await this.getConfirmChannel();
    channel.publish(EVENTS_EXCHANGE, routingKey, Buffer.from(JSON.stringify(payload)), {
      persistent: true,
      contentType: 'application/json',
      messageId: options.messageId,
      headers: options.headers,
    });
    await channel.waitForConfirms();
  }

  /** Starts a consumer that survives broker restarts. The handler must ack or nack. */
  consume(setup: QueueSetup, handler: MessageHandler, prefetch = 10): void {
    const run = async () => {
      while (!this.closed) {
        try {
          const connection = await this.connect();
          const channel = await connection.createChannel();
          const channelClosed = new Promise((resolve) => channel.once('close', resolve));
          channel.on('error', (error) => this.log.warn({ err: error }, 'amqp consumer channel error'));
          await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
          await channel.prefetch(prefetch);
          const queue = await setup(channel);
          await channel.consume(queue, (message) => {
            if (!message) return;
            handler(message, channel).catch((error: unknown) => {
              this.log.error({ err: error, queue }, 'message handler failed, requeueing');
              try {
                channel.nack(message, false, true);
              } catch {
                // The channel closed meanwhile; the broker redelivers the message.
              }
            });
          });
          this.log.info({ queue }, 'amqp consumer started');
          await channelClosed;
        } catch (error) {
          this.log.warn({ err: error }, 'amqp consumer unavailable, retrying');
        }
        if (!this.closed) await sleep(RETRY_DELAY_MS);
      }
    };
    void run();
  }

  /** Runs fn on a short-lived channel, for administrative work such as inspecting queues. */
  async withChannel<T>(fn: (channel: Channel) => Promise<T>): Promise<T> {
    const connection = await this.connect();
    const channel = await connection.createChannel();
    channel.on('error', (error) => this.log.warn({ err: error }, 'amqp admin channel error'));
    try {
      return await fn(channel);
    } finally {
      await channel.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.model?.close().catch(() => undefined);
  }

  private connect(): Promise<ChannelModel> {
    if (this.model) return Promise.resolve(this.model);
    this.connecting ??= amqp
      .connect(this.url)
      .then((model) => {
        model.on('error', (error) => this.log.warn({ err: error }, 'amqp connection error'));
        model.on('close', () => {
          this.model = undefined;
          this.confirmChannel = undefined;
        });
        this.model = model;
        return model;
      })
      .finally(() => {
        this.connecting = undefined;
      });
    return this.connecting;
  }

  private getConfirmChannel(): Promise<ConfirmChannel> {
    this.confirmChannel ??= (async () => {
      const connection = await this.connect();
      const channel = await connection.createConfirmChannel();
      channel.on('error', (error) => this.log.warn({ err: error }, 'amqp publish channel error'));
      channel.on('close', () => {
        this.confirmChannel = undefined;
      });
      await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
      return channel;
    })().catch((error: unknown) => {
      this.confirmChannel = undefined;
      throw error;
    });
    return this.confirmChannel;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
