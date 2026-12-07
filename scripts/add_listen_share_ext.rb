#!/usr/bin/env ruby
# Adds the "ListenShare" share extension ("Listen" in the share sheet: imports a shared link) and embeds it in the
# standalone Listen app. ListenShareCore.m is plain Foundation and is also compiled into SharedTests (see
# add_shared_tests_target.rb). The extension imports ListenApp/ListenBakedConfig.h (the host / guest cookie CI bakes)
# through a header search path rather than a copy. Run via the gen-project workflow and commit the regenerated
# project.pbxproj.
#
# Idempotent: the target is created once; settings and file membership are re-applied on every run. The bundle id
# below is the personal app's; the Listen fastlane lanes override it per target for the guest copy.
require "xcodeproj"

TEAM = "J66WVM2DTX"
EXT_NAME = "ListenShare"
EXT_ID = "com.oliverullman.listen.share"
EXT_PROFILE = "Listen Share AdHoc"

proj = Xcodeproj::Project.open("Overland.xcodeproj")
app = proj.targets.find { |t| t.name == "Listen" } or abort "no Listen target"

def find_or_add_file_ref(proj, group, path)
  proj.files.find { |f| f.path == path } || group.new_file(path)
end

group = proj.main_group.find_subpath(EXT_NAME, true)
group.set_source_tree("SOURCE_ROOT")

ext = proj.targets.find { |t| t.name == EXT_NAME }
if ext
  puts "#{EXT_NAME} target already present; re-applying settings"
else
  ext = proj.new_target(:app_extension, EXT_NAME, :ios, "18.0")
  # The gem's default Foundation reference is pinned to one SDK; drop it.
  ext.frameworks_build_phase.files.to_a.each(&:remove_from_project)
  %w[Info.plist ListenShare.entitlements ListenShareCore.h ListenShareViewController.h].each do |f|
    find_or_add_file_ref(proj, group, "#{EXT_NAME}/#{f}")
  end
end

%w[ListenShareCore.m ListenShareViewController.m].each do |f|
  ref = find_or_add_file_ref(proj, group, "#{EXT_NAME}/#{f}")
  ext.add_file_references([ref]) unless ext.source_build_phase.files_references.include?(ref)
end

ext.build_configurations.each do |c|
  c.build_settings.merge!(
    "PRODUCT_NAME" => "$(TARGET_NAME)",
    "PRODUCT_BUNDLE_IDENTIFIER" => EXT_ID,
    "INFOPLIST_FILE" => "#{EXT_NAME}/Info.plist",
    "GENERATE_INFOPLIST_FILE" => "NO",
    "CODE_SIGN_ENTITLEMENTS" => "#{EXT_NAME}/#{EXT_NAME}.entitlements",
    "IPHONEOS_DEPLOYMENT_TARGET" => "18.0",
    "TARGETED_DEVICE_FAMILY" => "1",
    "SKIP_INSTALL" => "YES",
    "ENABLE_BITCODE" => "NO",
    "CODE_SIGN_STYLE" => "Manual",
    "DEVELOPMENT_TEAM" => TEAM,
    "PROVISIONING_PROFILE_SPECIFIER" => EXT_PROFILE,
    "CODE_SIGN_IDENTITY" => "Apple Distribution",
    "HEADER_SEARCH_PATHS" => ["$(inherited)", "$(SRCROOT)/ListenApp"],
    "LD_RUNPATH_SEARCH_PATHS" => ["$(inherited)", "@executable_path/Frameworks", "@executable_path/../../Frameworks"],
  )
end

app.add_dependency(ext) unless app.dependencies.any? { |d| d.target == ext }
embed = app.copy_files_build_phases.find { |p| p.symbol_dst_subfolder_spec == :plug_ins }
embed ||= app.new_copy_files_build_phase("Embed App Extensions")
embed.symbol_dst_subfolder_spec = :plug_ins
embed.dst_path = ""
unless embed.files_references.include?(ext.product_reference)
  embed.add_file_reference(ext.product_reference).settings = { "ATTRIBUTES" => ["RemoveHeadersOnCopy"] }
end

proj.save
puts "Added/updated #{EXT_NAME} (#{EXT_ID}), embedded in Listen"
