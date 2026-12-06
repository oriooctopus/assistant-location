#!/usr/bin/env python3
"""Adds the "TasksClone" application target (com.oliverullman.tasksclone) and its embedded
"TasksCloneWidget" extension (com.oliverullman.tasksclone.widget) to Overland.xcodeproj.

Same result as scripts/add_lists_app.rb would give for these names, but as plain text edits so it runs
where Ruby/xcodeproj is not installed. Idempotent: does nothing when the TasksClone target exists.
Ids are derived from names (md5), so re-running on a clean checkout gives the same project.
Run from the repo root: python3 scripts/add_tasks_clone_app.py
"""
import hashlib, os, re, sys

PBX = "Overland.xcodeproj/project.pbxproj"
TEAM = "J66WVM2DTX"
text = open(PBX).read()
if "/* TasksClone */ = {" in text:
    print("TasksClone target already present"); sys.exit(0)

def uid(name):
    i = hashlib.md5(("tasksclone:" + name).encode()).hexdigest()[:24].upper()
    assert i not in text, "id collision for " + name
    return i

app_dir = sorted(os.listdir("TasksCloneApp"))
widget_dir = sorted(os.listdir("TasksCloneWidget"))
app_m = [f for f in app_dir if f.endswith(".m")]
app_swift = [f for f in app_dir if f.endswith(".swift")]
app_h = [f for f in app_dir if f.endswith(".h")]
widget_swift = [f for f in widget_dir if f.endswith(".swift")]
assert app_m and app_swift and widget_swift
for f in ("Info.plist", "TasksClone.entitlements", "tasks-shell.js", "Assets.xcassets", "web"):
    assert os.path.exists("TasksCloneApp/" + f), f
assert os.path.exists("TasksCloneApp/web/index.html")

def ftype(f):
    return {".m": "sourcecode.c.objc", ".h": "sourcecode.c.h", ".swift": "sourcecode.swift",
            ".plist": "text.plist.xml", ".entitlements": "text.plist.entitlements"}[os.path.splitext(f)[1]]

def q(s):  # quote a pbx string only when it needs it
    return '"%s"' % s if re.search(r"[^A-Za-z0-9_./]", s) else s

build_files, file_refs, groups = [], [], []
def file_ref(key, path, lastKnown=None, name=None):
    i = uid("ref:" + key)
    kind = ("lastKnownFileType = %s; " % lastKnown) if lastKnown else ""
    file_refs.append("\t\t%s /* %s */ = {isa = PBXFileReference; includeInIndex = 1; %sname = %s; path = %s; sourceTree = \"<group>\"; };"
                     % (i, name or os.path.basename(path), kind, q(name or os.path.basename(path)), q(path)))
    return i
def build_file(key, ref, label, phase, extra=""):
    i = uid("bf:" + key)
    build_files.append("\t\t%s /* %s in %s */ = {isa = PBXBuildFile; fileRef = %s /* %s */; %s};" % (i, label, phase, ref, label, extra))
    return i

# ---- app files
app_children, app_sources, app_resources = [], [], []
for f in app_m + app_swift:
    r = file_ref("app/" + f, "TasksCloneApp/" + f, ftype(f)); app_children.append((r, f))
    app_sources.append((build_file("app/" + f, r, f, "Sources"), f))
for f in app_h + ["Info.plist", "TasksClone.entitlements"]:
    r = file_ref("app/" + f, "TasksCloneApp/" + f, ftype(f)); app_children.append((r, f))
assets = file_ref("app/Assets.xcassets", "TasksCloneApp/Assets.xcassets", "folder.assetcatalog"); app_children.append((assets, "Assets.xcassets"))
app_resources.append((build_file("app/Assets.xcassets", assets, "Assets.xcassets", "Resources"), "Assets.xcassets"))
shell = file_ref("app/tasks-shell.js", "TasksCloneApp/tasks-shell.js"); app_children.append((shell, "tasks-shell.js"))
app_resources.append((build_file("app/tasks-shell.js", shell, "tasks-shell.js", "Resources"), "tasks-shell.js"))
# web/ is a folder reference: the whole directory is copied into the bundle as "web/", so files the web
# side adds later ship without a project edit (the shell loads web/index.html).
web = file_ref("app/web", "TasksCloneApp/web", "folder"); app_children.append((web, "web"))
app_resources.append((build_file("app/web", web, "web", "Resources"), "web"))
# GLDurableOutbox lives in the Modules/ synchronized group (main app target only), so this target
# compiles it through its own explicit reference.
outbox = file_ref("modules/GLDurableOutbox.m", "Modules/GLDurableOutbox.m", "sourcecode.c.objc")
app_sources.append((build_file("modules/GLDurableOutbox.m", outbox, "GLDurableOutbox.m", "Sources"), "GLDurableOutbox.m"))

# ---- widget files
w_children, w_sources = [], []
for f in widget_swift:
    r = file_ref("w/" + f, "TasksCloneWidget/" + f, "sourcecode.swift"); w_children.append((r, f))
    w_sources.append((build_file("w/" + f, r, f, "Sources"), f))
for f in ("Info.plist", "TasksCloneWidget.entitlements"):
    r = file_ref("w/" + f, "TasksCloneWidget/" + f, ftype(f)); w_children.append((r, f))

# ---- products, targets
app_prod, ext_prod = uid("prod:app"), uid("prod:ext")
file_refs.append('\t\t%s /* TasksClone.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = TasksClone.app; sourceTree = BUILT_PRODUCTS_DIR; };' % app_prod)
file_refs.append('\t\t%s /* TasksCloneWidget.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = TasksCloneWidget.appex; sourceTree = BUILT_PRODUCTS_DIR; };' % ext_prod)
embed_bf = uid("bf:embed")
build_files.append('\t\t%s /* TasksCloneWidget.appex in Embed App Extensions */ = {isa = PBXBuildFile; fileRef = %s /* TasksCloneWidget.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };' % (embed_bf, ext_prod))

app_t, ext_t = uid("target:app"), uid("target:ext")
app_src_ph, app_fw_ph, app_res_ph, embed_ph = uid("ph:app:src"), uid("ph:app:fw"), uid("ph:app:res"), uid("ph:embed")
ext_src_ph, ext_fw_ph, ext_res_ph = uid("ph:ext:src"), uid("ph:ext:fw"), uid("ph:ext:res")
proxy, dep = uid("proxy"), uid("dep")
grp_app, grp_ext = uid("grp:app"), uid("grp:ext")
cl_app, cl_ext = uid("cl:app"), uid("cl:ext")
cfg = {k: uid("cfg:" + k) for k in ("app:Debug", "app:Release", "ext:Debug", "ext:Release")}

def lines(items, indent=4):
    return "".join("%s%s /* %s */,\n" % ("\t" * indent, i, n) for i, n in items)
def phase_lines(items, phase):
    return "".join("\t\t\t\t%s /* %s in %s */,\n" % (i, n, phase) for i, n in items)

def settings(d):
    out = ""
    for k in sorted(d):
        v = d[k]
        if isinstance(v, list):
            out += "\t\t\t\t%s = (\n%s\t\t\t\t);\n" % (k, "".join('\t\t\t\t\t"%s",\n' % x for x in v))
        else:
            out += "\t\t\t\t%s = %s;\n" % (k, q(v) if (re.search(r"[^A-Za-z0-9_./]", v) or v == "") else v)
    return out

app_settings = {
    "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon", "CLANG_ENABLE_MODULES": "YES", "CLANG_ENABLE_OBJC_WEAK": "NO",
    "CODE_SIGN_ENTITLEMENTS": "TasksCloneApp/TasksClone.entitlements", "CODE_SIGN_IDENTITY": "Apple Distribution",
    "CODE_SIGN_STYLE": "Manual", "DEVELOPMENT_TEAM": TEAM, "ENABLE_BITCODE": "NO", "GENERATE_INFOPLIST_FILE": "NO",
    # App/ has BakedConfig.h (CI overwrites it), Shared/ has GLLog.h, Modules/ has GLDurableOutbox.h.
    "HEADER_SEARCH_PATHS": ["$(inherited)", "$(SRCROOT)/App", "$(SRCROOT)/Shared", "$(SRCROOT)/Modules", "$(SRCROOT)/TasksCloneApp"],
    "INFOPLIST_FILE": "TasksCloneApp/Info.plist", "IPHONEOS_DEPLOYMENT_TARGET": "15.0",
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/Frameworks"],
    "PRODUCT_BUNDLE_IDENTIFIER": "com.oliverullman.tasksclone", "PRODUCT_NAME": "$(TARGET_NAME)",
    "PROVISIONING_PROFILE_SPECIFIER": "TasksClone AdHoc", "SDKROOT": "iphoneos",
    "SWIFT_OBJC_INTERFACE_HEADER_NAME": "TasksClone-Swift.h", "SWIFT_VERSION": "5.0", "TARGETED_DEVICE_FAMILY": "1",
}
ext_settings = {
    "CLANG_ENABLE_MODULES": "YES", "CLANG_ENABLE_OBJC_WEAK": "NO",
    "CODE_SIGN_ENTITLEMENTS": "TasksCloneWidget/TasksCloneWidget.entitlements", "CODE_SIGN_IDENTITY": "Apple Distribution",
    "CODE_SIGN_STYLE": "Manual", "DEVELOPMENT_TEAM": TEAM, "ENABLE_BITCODE": "NO", "GENERATE_INFOPLIST_FILE": "NO",
    "INFOPLIST_FILE": "TasksCloneWidget/Info.plist", "IPHONEOS_DEPLOYMENT_TARGET": "17.0",
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/Frameworks", "@executable_path/../../Frameworks"],
    "PRODUCT_BUNDLE_IDENTIFIER": "com.oliverullman.tasksclone.widget", "PRODUCT_NAME": "$(TARGET_NAME)",
    "PROVISIONING_PROFILE_SPECIFIER": "TasksClone Widget AdHoc", "SDKROOT": "iphoneos", "SKIP_INSTALL": "YES",
    "SWIFT_VERSION": "5.0", "TARGETED_DEVICE_FAMILY": "1",
}

def cfg_block(key, s, name):
    s = dict(s)
    if name == "Release": s["VALIDATE_PRODUCT"] = "YES"
    return "\t\t%s /* %s */ = {\n\t\t\tisa = XCBuildConfiguration;\n\t\t\tbuildSettings = {\n%s\t\t\t};\n\t\t\tname = %s;\n\t\t};\n" % (cfg[key + ":" + name], name, settings(s), name)

def group_block(gid, name, children):
    return "\t\t%s /* %s */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n%s\t\t\t);\n\t\t\tname = %s;\n\t\t\tsourceTree = SOURCE_ROOT;\n\t\t};\n" % (gid, name, lines(children, 4), name)

def phase(pid, isa, label, files_txt, extra=""):
    return "\t\t%s /* %s */ = {\n\t\t\tisa = %s;\n\t\t\tbuildActionMask = 2147483647;\n%s\t\t\tfiles = (\n%s\t\t\t);\n%s\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t};\n" % (pid, label, isa, extra, files_txt, "")

def insert_before(marker, block):
    global text
    assert marker in text, marker
    text = text.replace(marker, block + marker, 1)

def add_to_list_after(anchor_line_regex, new_line):
    """Appends `new_line` as the last child of the list that contains the (unique) anchor line."""
    global text
    m = re.search(anchor_line_regex, text)
    assert m, anchor_line_regex
    end = text.index("\t\t\t);", m.end())
    text = text[:end] + new_line + text[end:]

insert_before("/* End PBXBuildFile section */", "\n".join(build_files) + "\n")
insert_before("/* End PBXFileReference section */", "\n".join(file_refs) + "\n")
insert_before("/* End PBXContainerItemProxy section */",
    "\t\t%s /* PBXContainerItemProxy */ = {\n\t\t\tisa = PBXContainerItemProxy;\n\t\t\tcontainerPortal = 0FFD314A1BAB7A34009B3A03 /* Project object */;\n\t\t\tproxyType = 1;\n\t\t\tremoteGlobalIDString = %s;\n\t\t\tremoteInfo = TasksCloneWidget;\n\t\t};\n" % (proxy, ext_t))
insert_before("/* End PBXTargetDependency section */",
    "\t\t%s /* PBXTargetDependency */ = {\n\t\t\tisa = PBXTargetDependency;\n\t\t\tname = TasksCloneWidget;\n\t\t\ttarget = %s /* TasksCloneWidget */;\n\t\t\ttargetProxy = %s /* PBXContainerItemProxy */;\n\t\t};\n" % (dep, ext_t, proxy))
insert_before("/* End PBXCopyFilesBuildPhase section */",
    "\t\t%s /* Embed App Extensions */ = {\n\t\t\tisa = PBXCopyFilesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tdstPath = \"\";\n\t\t\tdstSubfolderSpec = 13;\n\t\t\tfiles = (\n\t\t\t\t%s /* TasksCloneWidget.appex in Embed App Extensions */,\n\t\t\t);\n\t\t\tname = \"Embed App Extensions\";\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t};\n" % (embed_ph, embed_bf))
insert_before("/* End PBXFrameworksBuildPhase section */",
    phase(app_fw_ph, "PBXFrameworksBuildPhase", "Frameworks", "") + phase(ext_fw_ph, "PBXFrameworksBuildPhase", "Frameworks", ""))
insert_before("/* End PBXResourcesBuildPhase section */",
    phase(app_res_ph, "PBXResourcesBuildPhase", "Resources", phase_lines(app_resources, "Resources")) + phase(ext_res_ph, "PBXResourcesBuildPhase", "Resources", ""))
insert_before("/* End PBXSourcesBuildPhase section */",
    phase(app_src_ph, "PBXSourcesBuildPhase", "Sources", phase_lines(app_sources, "Sources")) + phase(ext_src_ph, "PBXSourcesBuildPhase", "Sources", phase_lines(w_sources, "Sources")))
insert_before("/* End PBXGroup section */",
    group_block(grp_app, "TasksCloneApp", app_children) + group_block(grp_ext, "TasksCloneWidget", w_children))
add_to_list_after(r"\t\t\t\t88AF7FEEA173F6E43305AFF2 /\* ListsWidget \*/,\n", "\t\t\t\t%s /* TasksCloneApp */,\n\t\t\t\t%s /* TasksCloneWidget */,\n" % (grp_app, grp_ext))
add_to_list_after(r"\t\t\t\tB18EC0121D14F8731D0FD40B /\* ListsWidget.appex \*/,\n", "\t\t\t\t%s /* TasksClone.app */,\n\t\t\t\t%s /* TasksCloneWidget.appex */,\n" % (app_prod, ext_prod))
text = text.replace("\t\t\t\t8FF768A12F8B5F252861B6D2 /* ListsWidget */,\n\t\t\t);\n\t\t};\n/* End PBXProject section */",
    "\t\t\t\t8FF768A12F8B5F252861B6D2 /* ListsWidget */,\n\t\t\t\t%s /* TasksClone */,\n\t\t\t\t%s /* TasksCloneWidget */,\n\t\t\t);\n\t\t};\n/* End PBXProject section */" % (app_t, ext_t), 1)
assert "%s /* TasksClone */," % app_t in text, "project targets list not updated"
insert_before("/* End PBXNativeTarget section */",
    "\t\t%s /* TasksClone */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = %s /* Build configuration list for PBXNativeTarget \"TasksClone\" */;\n\t\t\tbuildPhases = (\n\t\t\t\t%s /* Sources */,\n\t\t\t\t%s /* Frameworks */,\n\t\t\t\t%s /* Resources */,\n\t\t\t\t%s /* Embed App Extensions */,\n\t\t\t);\n\t\t\tbuildRules = (\n\t\t\t);\n\t\t\tdependencies = (\n\t\t\t\t%s /* PBXTargetDependency */,\n\t\t\t);\n\t\t\tname = TasksClone;\n\t\t\tproductName = TasksClone;\n\t\t\tproductReference = %s /* TasksClone.app */;\n\t\t\tproductType = \"com.apple.product-type.application\";\n\t\t};\n" % (app_t, cl_app, app_src_ph, app_fw_ph, app_res_ph, embed_ph, dep, app_prod)
    + "\t\t%s /* TasksCloneWidget */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = %s /* Build configuration list for PBXNativeTarget \"TasksCloneWidget\" */;\n\t\t\tbuildPhases = (\n\t\t\t\t%s /* Sources */,\n\t\t\t\t%s /* Frameworks */,\n\t\t\t\t%s /* Resources */,\n\t\t\t);\n\t\t\tbuildRules = (\n\t\t\t);\n\t\t\tdependencies = (\n\t\t\t);\n\t\t\tname = TasksCloneWidget;\n\t\t\tproductName = TasksCloneWidget;\n\t\t\tproductReference = %s /* TasksCloneWidget.appex */;\n\t\t\tproductType = \"com.apple.product-type.app-extension\";\n\t\t};\n" % (ext_t, cl_ext, ext_src_ph, ext_fw_ph, ext_res_ph, ext_prod))
insert_before("/* End XCBuildConfiguration section */",
    cfg_block("app", app_settings, "Debug") + cfg_block("app", app_settings, "Release") + cfg_block("ext", ext_settings, "Debug") + cfg_block("ext", ext_settings, "Release"))
def cl(cid, tname, key):
    return "\t\t%s /* Build configuration list for PBXNativeTarget \"%s\" */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n\t\t\t\t%s /* Release */,\n\t\t\t\t%s /* Debug */,\n\t\t\t);\n\t\t\tdefaultConfigurationIsVisible = 0;\n\t\t\tdefaultConfigurationName = Release;\n\t\t};\n" % (cid, tname, cfg[key + ":Release"], cfg[key + ":Debug"])
insert_before("/* End XCConfigurationList section */", cl(cl_app, "TasksClone", "app") + cl(cl_ext, "TasksCloneWidget", "ext"))

open(PBX, "w").write(text)
print("Added TasksClone + TasksCloneWidget; app blueprint id", app_t)
