'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

const MIN_WIDTH = 72
const MAX_WIDTH = 900
const KEY_STEP = 16

function clamp(width: number) {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)))
}

/**
 * Column widths for a table-fixed table. Widths are a per-browser display
 * preference, so they are kept in localStorage rather than the database.
 */
export function useColumnWidths<K extends string>(
  storageKey: string,
  defaults: Record<K, number>,
) {
  const [widths, setWidths] = useState<Record<K, number>>(defaults)

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey)
      if (!raw) return
      const saved = JSON.parse(raw) as Partial<Record<K, number>>
      setWidths((prev) => {
        const next = { ...prev }
        for (const key of Object.keys(prev) as K[]) {
          const v = saved[key]
          if (typeof v === 'number' && Number.isFinite(v)) next[key] = clamp(v)
        }
        return next
      })
    } catch {
      // Unreadable saved widths fall back to the defaults.
    }
  }, [storageKey])

  const persist = useCallback(
    (next: Record<K, number>) => {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next))
      } catch {
        // Storage can be unavailable (private mode); widths still apply this session.
      }
    },
    [storageKey],
  )

  const setWidth = useCallback(
    (key: K, width: number, save = true) => {
      setWidths((prev) => {
        const next = { ...prev, [key]: clamp(width) }
        if (save) persist(next)
        return next
      })
    },
    [persist],
  )

  const resetWidth = useCallback(
    (key: K) => setWidth(key, defaults[key]),
    [defaults, setWidth],
  )

  const resetAll = useCallback(() => {
    setWidths(defaults)
    try {
      window.localStorage.removeItem(storageKey)
    } catch {}
  }, [defaults, storageKey])

  const totalWidth = (Object.values(widths) as number[]).reduce(
    (sum, w) => sum + w,
    0,
  )

  const isCustomized = (Object.keys(defaults) as K[]).some(
    (k) => widths[k] !== defaults[k],
  )

  return { widths, setWidth, resetWidth, resetAll, totalWidth, isCustomized }
}

/** Drag handle on the right edge of a header cell. The <th> must be `relative`. */
export function ColumnResizeHandle({
  label,
  width,
  onResize,
  onReset,
}: {
  label: string
  width: number
  onResize: (width: number, save: boolean) => void
  onReset: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ x: number; width: number } | null>(null)
  const latest = useRef(width)
  latest.current = width

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, width }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        if (!start.current) return
        onResize(start.current.width + e.clientX - start.current.x, false)
      }}
      onPointerUp={(e) => {
        if (!start.current) return
        e.currentTarget.releasePointerCapture(e.pointerId)
        onResize(start.current.width + e.clientX - start.current.x, true)
        start.current = null
        setDragging(false)
      }}
      onPointerCancel={() => {
        start.current = null
        setDragging(false)
        onResize(latest.current, true)
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          onResize(width + KEY_STEP, true)
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          onResize(width - KEY_STEP, true)
        } else if (e.key === 'Enter' || e.key === 'Home') {
          e.preventDefault()
          onReset()
        }
      }}
      className={cn(
        'group absolute inset-y-0 -right-1.5 z-20 flex w-3 cursor-col-resize touch-none select-none justify-center outline-none',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'my-1.5 w-0.5 rounded-full bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary',
          dragging && 'bg-primary',
        )}
      />
    </div>
  )
}
