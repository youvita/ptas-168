import { Worker, type Job } from 'bullmq'
import { InputFile, type Bot } from 'grammy'
import { z } from 'zod'
import { bullmqConnection } from '../config/redis.js'
import { logger } from '../config/logger.js'

// Keep in sync with apps/backend/src/lib/queue.ts.
export const TELEGRAM_SEND_QUEUE = 'telegram-send' as const

export const telegramSendPayloadSchema = z.object({
  chatId: z.string().min(1),
  // Message text, or the document's caption when `document` is set.
  text: z.string().min(1),
  // Optional file (e.g. the invoice PDF) — sent with sendDocument.
  document: z.object({
    filename: z.string().min(1),
    contentBase64: z.string().min(1),
  }).strict().optional(),
}).strict()

// Telegram's hard limit for document captions.
const CAPTION_MAX = 1024

export type TelegramSendPayload = z.infer<typeof telegramSendPayloadSchema>

/**
 * Build the BullMQ Worker that consumes `telegram-send` jobs and calls
 * the grammy bot's sendMessage (or sendDocument when a file is attached). When the bot is null (no TELEGRAM_BOT_TOKEN
 * configured), jobs complete with a logged no-op so the queue doesn't back
 * up in dev environments without a real bot.
 */
export function makeTelegramSendWorker(bot: Bot | null): Worker<TelegramSendPayload> {
  return new Worker<TelegramSendPayload>(
    TELEGRAM_SEND_QUEUE,
    async (job: Job<TelegramSendPayload>) => {
      const payload = telegramSendPayloadSchema.parse(job.data)
      if (!bot) {
        logger.warn({ chatId: payload.chatId, file: payload.document?.filename }, 'Bot unavailable — would have sent message')
        return { sent: false, reason: 'no-bot' }
      }
      if (payload.document) {
        const file = new InputFile(Buffer.from(payload.document.contentBase64, 'base64'), payload.document.filename)
        await bot.api.sendDocument(payload.chatId, file, { caption: payload.text.slice(0, CAPTION_MAX) })
        logger.info({ chatId: payload.chatId, file: payload.document.filename }, 'Telegram document sent')
        return { sent: true }
      }
      await bot.api.sendMessage(payload.chatId, payload.text)
      logger.info({ chatId: payload.chatId, len: payload.text.length }, 'Telegram message sent')
      return { sent: true }
    },
    { connection: bullmqConnection(), concurrency: 4 },
  )
}
