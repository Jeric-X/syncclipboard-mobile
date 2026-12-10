require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'ExpoSignalRClient'
  s.version = package['version']
  s.summary = 'Native SignalR connections for SyncClipboard'
  s.homepage = 'https://github.com/Jeric-X/syncclipboard-mobile'
  s.author = 'Jeric-X'
  s.license = { :type => 'MIT', :file => '../../../LICENSE' }
  s.source = { :git => 'https://github.com/Jeric-X/syncclipboard-mobile.git' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'NativeUtil'
  spm_dependency(s, url: 'https://github.com/dotnet/signalr-client-swift.git',
                 requirement: { kind: 'exactVersion', version: '1.0.0' },
                 products: ['SignalRClient'])
  s.source_files = '*.swift'
end
