'use client'

import { useRef, useState } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport } from 'ai'
import type { UIMessage } from 'ai'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUp, Check, Loader2, RotateCcw, Search, Sparkles, Square } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const EXAMPLE_PROMPTS = [
  'What are my five biggest savings opportunities?',
  'How much would we save moving hydraulic oil to ALS at every location?',
  'Which location has the most unrealized savings, and why?',
  'Compare ISO 46 AW hydraulic pricing across vendors in the Midwest.',
]

type ToolPart = {
  type: string
  state?: string
  input?: Record<string, unknown>
  output?: Record<string, unknown>
}

function messageText(message: UIMessage): string {
  return (message.parts ?? [])
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}

function toolParts(message: UIMessage): ToolPart[] {
  return (message.parts ?? []).filter((p) => p.type.startsWith('tool-')) as ToolPart[]
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

// Plain-language description of a lookup, so the user can see the scope the
// assistant used and correct it if it's wrong.
function describeTool(part: ToolPart): string {
  const name = part.type.slice('tool-'.length)
  const input = part.input ?? {}
  const output = part.output ?? {}
  const scope = [
    str(input.search) && `"${str(input.search)}"`,
    str(input.vendor) && `vendor ${str(input.vendor)}`,
    str(input.location) && `in ${str(input.location)}`,
  ]
    .filter(Boolean)
    .join(', ')
  const err = str(output.error)

  switch (name) {
    case 'portfolioOverview':
      return 'Reviewed portfolio totals'
    case 'findProducts': {
      const base = `Searched products ${scope || '(all)'}`
      if (err) return `${base}: ${err}`
      if (typeof output.matchedGroupsWithVolume === 'number')
        return `${base}: ${output.matchedGroupsWithVolume} with purchase volume`
      return base
    }
    case 'productDetail':
      return output.product ? `Opened ${String(output.product)}` : 'Opened product detail'
    case 'vendorSwitchScenario': {
      const base = `Modeled switch to ${str(input.vendor) ?? 'vendor'}${
        str(input.search) ? ` for "${str(input.search)}"` : ''
      }${str(input.location) ? ` in ${str(input.location)}` : ''}`
      return err ? `${base}: ${err}` : base
    }
    default:
      return 'Looked up data'
  }
}

function ToolSteps({ parts }: { parts: ToolPart[] }) {
  if (parts.length === 0) return null
  return (
    <ul className="flex flex-col gap-1" aria-label="Data the assistant looked up">
      {parts.map((p, i) => {
        const done = p.state === 'output-available' || p.state === 'output-error'
        return (
          <li key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground">
            {done ? (
              <Check className="mt-0.5 size-3 shrink-0" aria-hidden />
            ) : (
              <Loader2 className="mt-0.5 size-3 shrink-0 animate-spin" aria-hidden />
            )}
            <span>{describeTool(p)}</span>
          </li>
        )
      })}
    </ul>
  )
}

export function SavingsAssistant() {
  const [input, setInput] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)

  const scrollToEnd = () =>
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
    })

  const { messages, sendMessage, setMessages, status, error, stop } = useChat({
    transport: new DefaultChatTransport({ api: '/api/savings-assistant' }),
    onFinish: scrollToEnd,
  })

  const busy = status === 'submitted' || status === 'streaming'

  function submit(text: string) {
    const trimmed = text.trim()
    if (!trimmed || busy) return
    sendMessage({ text: trimmed })
    setInput('')
    scrollToEnd()
  }

  const hasConversation = messages.length > 0

  return (
    <Card className="flex flex-col overflow-hidden p-0">
      <div className="flex items-center gap-2.5 border-b border-border px-5 py-4">
        <span className="flex size-8 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground">Savings Assistant</h2>
          <p className="text-xs text-muted-foreground">
            Ask about savings, vendors, and volumes. Powered by Claude.
          </p>
        </div>
        {hasConversation && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              stop()
              setMessages([])
            }}
            className="text-muted-foreground"
          >
            <RotateCcw className="size-3.5" aria-hidden />
            New chat
          </Button>
        )}
      </div>

      {hasConversation && (
        <div
          ref={scrollRef}
          className="flex max-h-[32rem] flex-col gap-4 overflow-y-auto px-5 py-4"
          aria-live="polite"
        >
          {messages.map((m) => {
            const text = messageText(m)
            if (m.role === 'user') {
              return (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-lg rounded-br-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground">
                    {text}
                  </div>
                </div>
              )
            }
            const tools = toolParts(m)
            return (
              <div key={m.id} className="flex flex-col gap-2">
                <ToolSteps parts={tools} />
                {!text && tools.length === 0 && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    Thinking…
                  </div>
                )}
                {text && (
                  <div className="prose-assistant max-w-none text-sm leading-relaxed text-foreground">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
                  </div>
                )}
              </div>
            )
          })}
          {status === 'submitted' && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              Thinking…
            </div>
          )}
          {error && (
            <p className="text-sm text-destructive" role="alert">
              Something went wrong. Please try again.
            </p>
          )}
        </div>
      )}

      {!hasConversation && (
        <div className="flex flex-col gap-2 px-5 py-4">
          <p className="text-xs font-medium text-muted-foreground">Try asking</p>
          <div className="flex flex-col gap-2">
            {EXAMPLE_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => submit(p)}
                className="flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted"
              >
                <Search className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {p}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="border-t border-border p-3">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit(input)
          }}
          className="flex items-end gap-2"
        >
          <label htmlFor="savings-assistant-input" className="sr-only">
            Ask the Savings Assistant
          </label>
          <Textarea
            id="savings-assistant-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit(input)
              }
            }}
            placeholder="e.g. What would moving grease to Shell save in the Northeast?"
            rows={1}
            className="max-h-32 min-h-10 flex-1 resize-none"
          />
          {busy ? (
            <Button
              type="button"
              size="icon"
              variant="secondary"
              onClick={() => stop()}
              className="size-10 shrink-0"
              aria-label="Stop generating"
            >
              <Square className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={!input.trim()}
              className="size-10 shrink-0"
              aria-label="Send message"
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </form>
        <p className="mt-2 px-1 text-[11px] text-muted-foreground">
          Answers use your live pricing and volume data. Check the steps and the
          Assumptions line before acting.
        </p>
      </div>
    </Card>
  )
}
