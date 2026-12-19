import Foundation

extension NativeUtilModule {
  enum Transfer {
    case upload(URL)
    case download(URL, String?)
    case multipart([String: String], URL?)

    var method: String {
      switch self {
      case .upload: return "PUT"
      case .download: return "GET"
      case .multipart: return "POST"
      }
    }
  }

  func startTransfer(_ transfer: Transfer, url: URL, headers: [String: String]) -> String {
    startJob("Transfer" + transfer.method) { jobId, finish in
      let (task, session) = try self.makeTransfer(jobId, transfer: transfer, url: url,
                                                  headers: headers, finish: finish)
      task.taskDescription = jobId
      task.resume()
      session.finishTasksAndInvalidate()
      return task.cancel
    }
  }

  private func makeTransfer(_ jobId: String, transfer: Transfer, url: URL,
                            headers: [String: String], finish: @escaping JobCompletion) throws -> (URLSessionTask, URLSession) {
    guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil else {
      throw URLError(.badURL)
    }
    var request = URLRequest(url: url)
    request.httpMethod = transfer.method
    request.allHTTPHeaderFields = headers

    let isUpload = transfer.method != "GET"
    let progress: (Int64, Int64) -> Void = { [weak self] transferred, total in
      self?.sendEvent(isUpload ? "onUploadProgress" : "onDownloadProgress", [
        "jobId": jobId, isUpload ? "bytesWritten" : "bytesRead": transferred, "totalBytes": total,
        "progress": total > 0 ? Double(transferred) / Double(total) : -1
      ])
    }

    switch transfer {
    case .upload(let file):
      guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      let source = file.resolvingSymlinksInPath()
      guard try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
        throw POSIXError(.EINVAL)
      }
      let delegate = FileUploadDelegate(progress: progress, finish: finish)
      let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
      return (session.uploadTask(with: request, fromFile: source), session)

    case .download(let file, let sha256Header):
      guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      let delegate = FileDownloadDelegate(destination: file, sha256Header: sha256Header,
                                          progress: progress, finish: finish)
      let configuration = URLSessionConfiguration.default
      configuration.urlCache = nil
      let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
      return (session.dataTask(with: request), session)

    case .multipart(let fields, let file):
      let body = try MultipartBody(fields: fields, file: file)
      request.setValue(body.contentType, forHTTPHeaderField: "Content-Type")
      request.setValue(String(body.length), forHTTPHeaderField: "Content-Length")
      let delegate = MultipartUploadDelegate(body: body, progress: progress, finish: finish)
      let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
      return (session.uploadTask(withStreamedRequest: request), session)
    }
  }
}
