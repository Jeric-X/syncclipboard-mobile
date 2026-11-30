import Foundation

final class FileUploadDelegate: FileTransferDelegate, URLSessionDataDelegate, @unchecked Sendable {
  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                  totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    progress(totalBytesSent, totalBytesExpectedToSend)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if let response = dataTask.response as? HTTPURLResponse, !(200..<300).contains(response.statusCode) {
      errorBody.append(data.prefix(16 * 1024 - errorBody.count))
    }
  }
}
