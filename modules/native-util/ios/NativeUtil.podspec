require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'NativeUtil'
  s.version = package['version']
  s.summary = 'Native file operations for SyncClipboard'
  s.homepage = 'https://github.com/Jeric-X/syncclipboard-mobile'
  s.author = 'Jeric-X'
  s.license = { :type => 'MIT', :file => '../../../LICENSE' }
  s.source = { :git => 'https://github.com/Jeric-X/syncclipboard-mobile.git' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'ZIPFoundation', '~> 0.9.20'
  install_modules_dependencies(s)
  s.source_files = '*.{swift,mm}'
end
