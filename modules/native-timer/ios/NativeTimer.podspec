require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'NativeTimer'
  s.version = package['version']
  s.summary = 'One-shot timers for SyncClipboard'
  s.homepage = 'https://github.com/Jeric-X/syncclipboard-mobile'
  s.author = 'Jeric-X'
  s.license = { :type => 'MIT', :file => '../../../LICENSE' }
  s.source = { :git => 'https://github.com/Jeric-X/syncclipboard-mobile.git' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
