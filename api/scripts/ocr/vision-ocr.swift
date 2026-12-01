// Local only: prints the text macOS Vision reads in each image file given, one file after another.
//   swiftc -O vision-ocr.swift -o vision-ocr && ./vision-ocr page1.png page2.png
import Foundation
import Vision

for path in CommandLine.arguments.dropFirst() {
  let url = URL(fileURLWithPath: path)
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  do {
    try VNImageRequestHandler(url: url, options: [:]).perform([request])
  } catch {
    FileHandle.standardError.write("\(path): \(error)\n".data(using: .utf8)!)
    exit(1)
  }
  // Observations come roughly in reading order (top to bottom); keep one line per observation.
  for obs in request.results ?? [] {
    if let top = obs.topCandidates(1).first { print(top.string) }
  }
}
