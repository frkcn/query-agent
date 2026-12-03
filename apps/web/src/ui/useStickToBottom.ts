import { useCallback, useEffect, useRef, useState } from 'react'

/** How close to the bottom still counts as "following" the stream. */
const SLACK_PX = 80

/**
 * Keeps a scroller pinned to the bottom while its content grows (streaming text, new steps),
 * as long as the user is at the bottom. Scrolling up to read releases it; scrolling back down
 * re-pins. `repin()` jumps to the bottom and pins again (e.g. after sending a message).
 * Attach `scrollRef` and `contentRef` as callback refs; it starts once both have mounted.
 */
export function useStickToBottom() {
  const [el, scrollRef] = useState<HTMLElement | null>(null)
  const [content, contentRef] = useState<HTMLElement | null>(null)
  const pinned = useRef(true)

  useEffect(() => {
    if (!el || !content) return
    // Any upward scroll by the reader releases at once: waiting for SLACK_PX would let the
    // next streamed delta pull a slow trackpad scroll back down. Only our own writes and
    // the browser clamping when content shrinks land exactly at the bottom, so those stay pinned.
    let lastTop = el.scrollTop
    const onScroll = () => {
      const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      if (el.scrollTop < lastTop && fromBottom > 1) pinned.current = false
      else if (fromBottom <= SLACK_PX) pinned.current = true
      lastTop = el.scrollTop
    }
    // Neither content growth nor a smaller scroller fires `scroll`; follow both while pinned.
    const ro = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    el.addEventListener('scroll', onScroll, { passive: true })
    ro.observe(el)
    ro.observe(content)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [el, content])

  const repin = useCallback(() => {
    pinned.current = true
    if (el) el.scrollTop = el.scrollHeight
  }, [el])

  return { scrollRef, contentRef, repin }
}
