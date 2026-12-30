export function mockLocalStorageGetItem(
  implementation?: (key: string, original: (key: string) => string | null) => string | null,
): { calls: string[]; reset: () => void; restore: () => void } {
  const realStorage = window.localStorage
  const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage")
  const calls: string[] = []
  const proxy = new Proxy(realStorage, {
    get(target, prop, receiver) {
      if (prop === "getItem") {
        return (key: string) => {
          calls.push(key)
          if (implementation) {
            return implementation(key, (k) => target.getItem(k))
          }
          return target.getItem(key)
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: proxy,
  })
  return {
    calls,
    reset() {
      calls.length = 0
    },
    restore() {
      if (descriptor) {
        Object.defineProperty(window, "localStorage", descriptor)
      } else {
        Object.defineProperty(window, "localStorage", {
          configurable: true,
          value: realStorage,
        })
      }
    },
  }
}

export function mockLocalStorageSetItem(
  implementation: (key: string, value: string) => void,
): { restore: () => void } {
  const realStorage = window.localStorage
  const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage")
  const proxy = new Proxy(realStorage, {
    get(target, prop, receiver) {
      if (prop === "setItem") {
        return implementation
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: proxy,
  })
  return {
    restore() {
      if (descriptor) {
        Object.defineProperty(window, "localStorage", descriptor)
      } else {
        Object.defineProperty(window, "localStorage", {
          configurable: true,
          value: realStorage,
        })
      }
    },
  }
}
