import { useState, useEffect, useRef, useCallback } from 'react'

export interface StatusWatchOptions {
  /** SSE endpoint URL */
  endpoint?: string
  /** Max retry attempts before falling back to polling, default 3 */
  maxRetries?: number
  /** Polling interval in ms when in fallback mode, default 3000 */
  fallbackInterval?: number
}

/**
 * React hook that watches for git status changes via SSE.
 * Returns a version number that increments on each status-change event,
 * along with connection state and current mode.
 */
export function useStatusWatch(
  dir: string | null,
  options?: StatusWatchOptions
): { version: number; connected: boolean; mode: 'sse' | 'polling' } {
  const {
    endpoint = '/api/git/status-events',
    maxRetries = 3,
    fallbackInterval = 3000,
  } = options ?? {}

  const [version, setVersion] = useState(0)
  const [connected, setConnected] = useState(false)
  const [mode, setMode] = useState<'sse' | 'polling'>('sse')

  const retryCountRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const esRef = useRef<EventSource | null>(null)

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const clearPollingTimer = useCallback(() => {
    if (pollingTimerRef.current !== null) {
      clearInterval(pollingTimerRef.current)
      pollingTimerRef.current = null
    }
  }, [])

  const closeEventSource = useCallback(() => {
    if (esRef.current) {
      esRef.current.close()
      esRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!dir) {
      setConnected(false)
      return
    }

    let disposed = false

    const startPolling = () => {
      if (disposed) return
      setMode('polling')
      setConnected(false)
      clearPollingTimer()
      pollingTimerRef.current = setInterval(() => {
        if (!disposed) {
          setVersion(v => v + 1)
        }
      }, fallbackInterval)
    }

    const connect = () => {
      if (disposed) return

      closeEventSource()
      const url = `${endpoint}?dir=${encodeURIComponent(dir)}`
      const es = new EventSource(url)
      esRef.current = es

      es.onopen = () => {
        if (disposed) return
        retryCountRef.current = 0
        setConnected(true)
        setMode('sse')
      }

      es.onmessage = (event: MessageEvent) => {
        if (disposed) return
        try {
          const data = JSON.parse(event.data)
          if (data.type === 'status-change') {
            setVersion(v => v + 1)
          }
        } catch {
          // Ignore parse errors
          console.warn('useStatusWatch: failed to parse SSE event data')
        }
      }

      es.onerror = () => {
        if (disposed) return
        closeEventSource()
        setConnected(false)

        retryCountRef.current += 1
        if (retryCountRef.current <= maxRetries) {
          // Exponential backoff: 1s, 2s, 4s
          const delay = Math.pow(2, retryCountRef.current - 1) * 1000
          retryTimerRef.current = setTimeout(() => {
            if (!disposed) {
              connect()
            }
          }, delay)
        } else {
          // Exhausted retries, fall back to polling
          startPolling()
        }
      }
    }

    connect()

    return () => {
      disposed = true
      closeEventSource()
      clearRetryTimer()
      clearPollingTimer()
      setConnected(false)
    }
  }, [dir, endpoint, maxRetries, fallbackInterval, closeEventSource, clearRetryTimer, clearPollingTimer])

  return { version, connected, mode }
}
