import ExpoModulesCore
import NativeUtil
import SignalRClient

public final class SignalRClientModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SignalRClientModule")

    Class("Connection", ClipboardHubConnection.self) {
      Constructor { (url: String, username: String, password: String) in
        do {
          return try ClipboardHubConnection(url: url, username: username, password: password)
        } catch {
          NativeLogger.log(.error, tag: "SignalR", message: "Invalid endpoint")
          throw error
        }
      }
      Function("connect") { (connection: ClipboardHubConnection) in connection.connect() }
      Function("getState") { (connection: ClipboardHubConnection) in connection.state }
    }
  }
}

/// 每个 SharedObject 独占协商、Hub 和重试任务。所有状态转换在实例自己的队列上执行。
private final class ClipboardHubConnection: SharedObject {
  private let connectionId = UUID().uuidString
  private let endpoint: HubEndpoint
  private let queue = DispatchQueue(label: "SyncClipboard.SignalR")
  private var status = "DISCONNECTED"
  private var released = false
  private var startup: Task<Void, Never>?
  private var deadline: DispatchWorkItem?
  private var retry: DispatchWorkItem?
  private var retryDelay = 2
  private var hub: HubConnection?
  private var generation = 0

  init(url: String, username: String, password: String) throws {
    endpoint = try HubEndpoint(url: url, username: username, password: password)
    super.init()
  }

  var state: String { queue.sync { status } }

  func connect() {
    queue.sync {
      guard !released, startup == nil, retry == nil, hub == nil else { return }
      start()
    }
  }

  private func start() {
    generation += 1
    let attempt = generation
    status = "CONNECTING"
    log(.debug, "Connecting attempt=\(attempt)")
    let timeout = DispatchWorkItem { [weak self] in self?.retryConnection(attempt, reason: "timeout") }
    deadline = timeout
    queue.asyncAfter(deadline: .now() + 30, execute: timeout)
    let hub = endpoint.makeHub()
    self.hub = hub
    startup = Task { [weak self] in
      do {
        await hub.on("RemoteProfileChanged") { [weak self] (event: ClipboardHubEvent) in
          self?.publish("onProfileChanged", event.profile, attempt)
        }
        await hub.on("RemoteHistoryChanged") { [weak self] (event: ClipboardHubEvent) in
          self?.publish("onHistoryChanged", event.history, attempt)
        }
        await hub.onClosed { [weak self] _ in self?.failed(attempt, reason: "closed") }
        try Task.checkCancellation()
        try await hub.start()
        guard self?.connected(attempt) == true else {
          await hub.stop()
          return
        }
      } catch {
        self?.failed(attempt, reason: "start failed")
      }
    }
  }

  private func connected(_ attempt: Int) -> Bool {
    queue.sync {
      guard generation == attempt else { return false }
      deadline?.cancel()
      deadline = nil
      startup = nil
      retryDelay = 2
      log(.info, "Connected attempt=\(attempt)")
      changeState("CONNECTED")
      return true
    }
  }

  private func publish(_ event: String, _ payload: [String: Any], _ attempt: Int) {
    queue.sync {
      guard generation == attempt else { return }
      emit(event: event, arguments: payload)
    }
  }

  private func failed(_ attempt: Int, reason: String) {
    queue.async { [weak self] in self?.retryConnection(attempt, reason: reason) }
  }

  private func retryConnection(_ attempt: Int, reason: String) {
    guard generation == attempt else { return }
    log(.warning, "Disconnected attempt=\(attempt) reason=\(reason) retryInSeconds=\(retryDelay)")
    stopAttempt()
    changeState("DISCONNECTED")
    let retry = DispatchWorkItem { [weak self] in
      guard let self, !self.released else { return }
      self.retry = nil
      self.start()
    }
    self.retry = retry
    queue.asyncAfter(deadline: .now() + .seconds(retryDelay), execute: retry)
    retryDelay = min(retryDelay * 2, 10)
  }

  private func log(_ level: NativeLogLevel, _ message: String) {
    NativeLogger.log(level, tag: "SignalR", message: "connection=\(connectionId) \(message)")
  }

  private func changeState(_ value: String) {
    status = value
    emit(event: "onStateChanged", arguments: ["state": value])
  }

  private func stopAttempt() {
    generation += 1
    deadline?.cancel()
    deadline = nil
    startup?.cancel()
    startup = nil
    if let hub {
      self.hub = nil
      Task { await hub.stop() }
    }
  }

  override func sharedObjectDidRelease() { queue.sync { close() } }
  deinit { close() }

  private func close() {
    guard !released else { return }
    log(.debug, "Released state=\(status)")
    released = true
    retry?.cancel()
    retry = nil
    stopAttempt()
    status = "DISCONNECTED"
  }
}
