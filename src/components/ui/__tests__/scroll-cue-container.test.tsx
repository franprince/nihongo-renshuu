import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { ScrollCueContainer } from "../scroll-cue-container"

interface MockResizeObserverInstance {
  callback: ResizeObserverCallback
  observed: Element[]
  disconnectCalls: number
}

function installObserverAndRafMocks() {
  const originalResizeObserver = globalThis.ResizeObserver
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancelRaf = globalThis.cancelAnimationFrame

  const observerInstances: MockResizeObserverInstance[] = []
  let observeCalls = 0
  let disconnectCalls = 0

  class MockResizeObserver implements ResizeObserver {
    private readonly record: MockResizeObserverInstance

    constructor(callback: ResizeObserverCallback) {
      this.record = {
        callback,
        observed: [],
        disconnectCalls: 0,
      }
      observerInstances.push(this.record)
    }

    observe(target: Element) {
      observeCalls += 1
      this.record.observed.push(target)
    }

    unobserve(target: Element) {
      this.record.observed = this.record.observed.filter((el) => el !== target)
    }

    disconnect() {
      disconnectCalls += 1
      this.record.disconnectCalls += 1
      this.record.observed = []
    }
  }

  let nextFrameId = 1
  const pendingFrames = new Map<number, FrameRequestCallback>()
  const scheduledFrameIds: number[] = []
  const canceledFrameIds: number[] = []

  const mockRaf = (cb: FrameRequestCallback) => {
    const id = nextFrameId++
    pendingFrames.set(id, cb)
    scheduledFrameIds.push(id)
    return id
  }

  const mockCancelRaf = (id: number) => {
    canceledFrameIds.push(id)
    pendingFrames.delete(id)
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
  globalThis.requestAnimationFrame = mockRaf
  globalThis.cancelAnimationFrame = mockCancelRaf

  const addEventSpy = spyOn(window, "addEventListener")
  const removeEventSpy = spyOn(window, "removeEventListener")

  return {
    observerInstances,
    getObserveCalls: () => observeCalls,
    getDisconnectCalls: () => disconnectCalls,
    pendingFrames,
    scheduledFrameIds,
    canceledFrameIds,
    addEventSpy,
    removeEventSpy,
    flushFrames: () => {
      const callbacks = Array.from(pendingFrames.values())
      pendingFrames.clear()
      for (const cb of callbacks) {
        cb(0)
      }
    },
    restore: () => {
      addEventSpy.mockRestore()
      removeEventSpy.mockRestore()
      globalThis.ResizeObserver = originalResizeObserver
      globalThis.requestAnimationFrame = originalRaf
      globalThis.cancelAnimationFrame = originalCancelRaf
    },
  }
}

function setScrollMetrics(
  scrollEl: HTMLDivElement,
  { scrollHeight, clientHeight, scrollTop = 0 }: { scrollHeight: number; clientHeight: number; scrollTop?: number },
) {
  Object.defineProperty(scrollEl, "scrollHeight", { value: scrollHeight, configurable: true })
  Object.defineProperty(scrollEl, "clientHeight", { value: clientHeight, configurable: true })
  Object.defineProperty(scrollEl, "scrollTop", { value: scrollTop, writable: true, configurable: true })
}

afterEach(() => {
  cleanup()
})

describe("ScrollCueContainer", () => {
  it("keeps a single ResizeObserver and resize listener across repeated parent re-renders", () => {
    const env = installObserverAndRafMocks()
    try {
      const { rerender, unmount } = render(
        <ScrollCueContainer resetKey="日" data-testid="scroll-cue">
          <div>Render 0</div>
        </ScrollCueContainer>,
      )

      const resizeAddsOnMount = env.addEventSpy.mock.calls.filter(([type]) => type === "resize")
      const resizeRemovesOnMount = env.removeEventSpy.mock.calls.filter(([type]) => type === "resize")

      expect(env.observerInstances).toHaveLength(1)
      expect(env.getObserveCalls()).toBe(2)
      expect(env.getDisconnectCalls()).toBe(0)
      expect(resizeAddsOnMount).toHaveLength(1)
      expect(resizeRemovesOnMount).toHaveLength(0)

      const rafCallsAfterMount = env.scheduledFrameIds.length
      expect(rafCallsAfterMount).toBe(2)

      for (let i = 1; i <= 25; i += 1) {
        rerender(
          <ScrollCueContainer resetKey="日" data-testid="scroll-cue">
            <div>Render {i}</div>
          </ScrollCueContainer>,
        )
      }

      const resizeAddsAfterRerenders = env.addEventSpy.mock.calls.filter(([type]) => type === "resize")
      const resizeRemovesAfterRerenders = env.removeEventSpy.mock.calls.filter(([type]) => type === "resize")

      expect(env.observerInstances).toHaveLength(1)
      expect(env.getObserveCalls()).toBe(2)
      expect(env.getDisconnectCalls()).toBe(0)
      expect(resizeAddsAfterRerenders).toHaveLength(1)
      expect(resizeRemovesAfterRerenders).toHaveLength(0)
      expect(env.scheduledFrameIds).toHaveLength(rafCallsAfterMount)

      unmount()

      const resizeRemovesAfterUnmount = env.removeEventSpy.mock.calls.filter(([type]) => type === "resize")
      expect(env.getDisconnectCalls()).toBe(1)
      expect(resizeRemovesAfterUnmount).toHaveLength(1)
      expect(resizeRemovesAfterUnmount[0]?.[1]).toBe(resizeAddsOnMount[0]?.[1])
    } finally {
      cleanup()
      env.restore()
    }
  })

  it("cancels pending animation frames on unmount", () => {
    const env = installObserverAndRafMocks()
    try {
      const { unmount } = render(
        <ScrollCueContainer resetKey="本" data-testid="scroll-cue">
          <div>Content</div>
        </ScrollCueContainer>,
      )

      expect(env.scheduledFrameIds).toHaveLength(2)
      expect(env.pendingFrames.size).toBe(2)

      unmount()

      expect(env.pendingFrames.size).toBe(0)
      expect(env.canceledFrameIds).toEqual(env.scheduledFrameIds)
    } finally {
      cleanup()
      env.restore()
    }
  })

  it("updates the scroll cue when ResizeObserver fires on content size changes", () => {
    const env = installObserverAndRafMocks()
    try {
      const { container } = render(
        <ScrollCueContainer data-testid="scroll-cue">
          <div>Dynamic content</div>
        </ScrollCueContainer>,
      )

      const scrollEl = container.querySelector(".overflow-y-auto") as HTMLDivElement | null
      expect(scrollEl).not.toBeNull()
      if (!scrollEl) return

      setScrollMetrics(scrollEl, { scrollHeight: 300, clientHeight: 300 })
      act(() => {
        env.flushFrames()
      })
      expect(screen.queryByTestId("scroll-cue")).toBeNull()

      const observer = env.observerInstances[0]
      expect(observer).toBeDefined()
      if (!observer) return

      setScrollMetrics(scrollEl, { scrollHeight: 800, clientHeight: 300 })
      act(() => {
        observer.callback([], observer as unknown as ResizeObserver)
      })
      expect(screen.getByTestId("scroll-cue")).toBeTruthy()

      setScrollMetrics(scrollEl, { scrollHeight: 280, clientHeight: 300 })
      act(() => {
        observer.callback([], observer as unknown as ResizeObserver)
      })
      expect(screen.queryByTestId("scroll-cue")).toBeNull()
    } finally {
      cleanup()
      env.restore()
    }
  })

  it("resets scrollTop and refreshes the cue when resetKey changes", () => {
    const env = installObserverAndRafMocks()
    try {
      const { container, rerender } = render(
        <ScrollCueContainer resetKey="私" data-testid="scroll-cue">
          <div>First item</div>
        </ScrollCueContainer>,
      )

      const scrollEl = container.querySelector(".overflow-y-auto") as HTMLDivElement | null
      expect(scrollEl).not.toBeNull()
      if (!scrollEl) return

      setScrollMetrics(scrollEl, { scrollHeight: 900, clientHeight: 300, scrollTop: 0 })
      act(() => {
        env.flushFrames()
      })
      expect(screen.getByTestId("scroll-cue")).toBeTruthy()

      scrollEl.scrollTop = 600
      act(() => {
        fireEvent.scroll(scrollEl)
      })
      expect(screen.queryByTestId("scroll-cue")).toBeNull()

      rerender(
        <ScrollCueContainer resetKey="日" data-testid="scroll-cue">
          <div>Second item</div>
        </ScrollCueContainer>,
      )

      expect(scrollEl.scrollTop).toBe(0)
      expect(env.observerInstances).toHaveLength(1)

      act(() => {
        env.flushFrames()
      })
      expect(screen.getByTestId("scroll-cue")).toBeTruthy()
    } finally {
      cleanup()
      env.restore()
    }
  })

  it("falls back safely when ResizeObserver is unavailable", () => {
    const originalResizeObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver

    try {
      const { container } = render(
        <ScrollCueContainer data-testid="scroll-cue">
          <div>Fallback content</div>
        </ScrollCueContainer>,
      )

      const scrollEl = container.querySelector(".overflow-y-auto") as HTMLDivElement | null
      expect(scrollEl).not.toBeNull()
      if (!scrollEl) return

      setScrollMetrics(scrollEl, { scrollHeight: 700, clientHeight: 300, scrollTop: 0 })
      act(() => {
        fireEvent(window, new Event("resize"))
      })
      expect(screen.getByTestId("scroll-cue")).toBeTruthy()

      scrollEl.scrollTop = 400
      act(() => {
        fireEvent.scroll(scrollEl)
      })
      expect(screen.queryByTestId("scroll-cue")).toBeNull()
    } finally {
      cleanup()
      globalThis.ResizeObserver = originalResizeObserver
    }
  })
})
