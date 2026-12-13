import ExpoModulesCore
import Foundation

public final class NativeTimerModule: Module {
  private let lock = NSLock()
  private var nextId = 0
  private var timers: [Int: DispatchSourceTimer] = [:]

  public func definition() -> ModuleDefinition {
    Name("NativeTimerModule")
    Events("onTick")

    Function("scheduleOnce", scheduleOnce)
    Function("cancel") { (id: Int) in
      self.takeTimer(id)?.cancel()
    }

    OnDestroy {
      self.lock.withLock {
        for timer in self.timers.values {
          timer.cancel()
        }
        self.timers.removeAll()
      }
    }
  }

  private func scheduleOnce(_ delayMs: Int) -> Int {
    lock.withLock {
      nextId += 1
      let id = nextId
      let timer = DispatchSource.makeTimerSource(queue: .main)
      timer.setEventHandler { [weak self] in
        guard let self, let timer = self.takeTimer(id) else { return }
        timer.cancel()
        self.sendEvent("onTick", ["id": id])
      }
      timers[id] = timer
      timer.schedule(deadline: .now() + .milliseconds(max(0, delayMs)))
      timer.activate()
      return id
    }
  }

  // 到期和取消只允许一方取走计时器。已发往 JS 的事件由共享层按 ID 再次核对。
  private func takeTimer(_ id: Int) -> DispatchSourceTimer? {
    lock.withLock { timers.removeValue(forKey: id) }
  }
}
