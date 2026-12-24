#!/usr/bin/env python3
"""Adds the "DEWorkbook" application target (com.oliverullman.deworkbook) to Overland.xcodeproj by
copying every project object that belongs to the Goals target (same shape: a WKWebView wrapper with
the same file list), with new ids and names, and writes its shared scheme. Idempotent.
Run from the repo root: python3 scripts/add_de_workbook_app.py
"""
import hashlib, re, sys

PBX = "Overland.xcodeproj/project.pbxproj"
SCHEMES = "Overland.xcodeproj/xcshareddata/xcschemes/"
text = open(PBX).read()
if "/* DEWorkbook */ = {" in text:
    print("DEWorkbook target already present"); sys.exit(0)

START = re.compile(r"^\t\t([0-9A-F]{24}) .*= \{")
ID = re.compile(r"\b[0-9A-F]{24}\b")

chunks, cur, cur_id = [], [], None  # (object id or None, text), in file order
for line in text.splitlines(True):
    m = START.match(line) if cur_id is None else None
    if m and line.endswith("};\n"):
        chunks.append((m.group(1), line))
    elif m:
        cur_id, cur = m.group(1), [line]
    elif cur_id:
        cur.append(line)
        if line == "\t\t};\n":
            chunks.append((cur_id, "".join(cur))); cur_id = None
    else:
        chunks.append((None, line))
assert cur_id is None and "".join(c for _, c in chunks) == text
objects = {i: o for i, o in chunks if i}

todo = [i for i, o in objects.items()
        if ("isa = PBXNativeTarget;" in o and "\t\t\tname = Goals;\n" in o)
        or ("isa = PBXGroup;" in o and re.search(r"\t\t\t(name|path) = GoalsApp;\n", o))]
assert len(todo) == 2, todo
target = next(i for i in todo if "PBXNativeTarget" in objects[i])
mine = set()
while todo:
    i = todo.pop()
    if i in mine or i not in objects: continue
    mine.add(i)
    todo += ID.findall(objects[i])
assert not any("isa = PBXProject;" in objects[i] for i in mine)

new_id = {i: hashlib.md5(("deworkbook:" + i).encode()).hexdigest()[:24].upper() for i in mine}
assert not any(n in text for n in new_id.values())

def rename(s):
    s = ID.sub(lambda m: new_id.get(m.group(0), m.group(0)), s)
    s = s.replace("com.oliverullman.goals", "com.oliverullman.deworkbook").replace("Goals AppStore", "DEWorkbook AdHoc")
    return s.replace("Goals", "DEWorkbook")

out = []
for i, o in chunks:
    if i in mine:
        out += [o, rename(o)]
    else:  # project targets, Products and main group lists: ours goes right after Goals'
        out.append(re.sub(r"^\t+([0-9A-F]{24}) /\* .*? \*/,\n",
                          lambda m: m.group(0) + (rename(m.group(0)) if m.group(1) in mine else ""), o, flags=re.M))
open(PBX, "w").write("".join(out))

scheme = open(SCHEMES + "Goals.xcscheme").read()
open(SCHEMES + "DEWorkbook.xcscheme", "w").write(rename(scheme))
print("Added DEWorkbook; blueprint id", new_id[target], "objects", len(mine))
