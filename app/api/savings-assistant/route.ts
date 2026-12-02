import { streamText, convertToModelMessages, stepCountIs } from 'ai'
import type { UIMessage } from 'ai'
import { requireUser } from '@/lib/roles'
import {
  createSavingsTools,
  SAVINGS_ASSISTANT_MODEL,
  SAVINGS_ASSISTANT_SYSTEM,
} from '@/lib/savings-assistant-tools'

export const maxDuration = 300

export async function POST(req: Request) {
  await requireUser()

  const { messages }: { messages: UIMessage[] } = await req.json()

  const result = streamText({
    model: SAVINGS_ASSISTANT_MODEL,
    system: SAVINGS_ASSISTANT_SYSTEM,
    messages: await convertToModelMessages(messages),
    stopWhen: stepCountIs(8),
    tools: createSavingsTools(),
  })

  return result.toUIMessageStreamResponse()
}
