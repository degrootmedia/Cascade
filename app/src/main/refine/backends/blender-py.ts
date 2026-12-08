/**
 * The Python the Blender backend of a refinement loop runs through Blender MCP's `execute_blender_code` (blender.ts).
 * The app writes every line of it; the reviser never sees it. Each script starts with a marker line,
 * `# cascade: <op> <json>`, and prints one line `CASCADE_JSON:{...}` with its answer, which the backend reads.
 *
 * Blender MCP's add-on runs each script in a fresh namespace inside a timer and survives a file load (its handlers and
 * timers are persistent). What must outlive a load (which load the loop asked for, and how it ended) is kept in a
 * module of its own in `sys.modules`: `bpy.app.driver_namespace` is emptied when a file loads.
 *
 * Paths and names go in as JSON string literals, which Python reads as the same strings.
 */

export const JSON_MARK = "CASCADE_JSON:";
export const STATE_MODULE = "cascade_refine_state";

const lit = (v: unknown): string => JSON.stringify(v);
const head = (op: string, args: Record<string, unknown> = {}): string => `# cascade: ${op} ${JSON.stringify(args)}`;

/** The open file, whether it has unsaved changes, the scene, and how the loop's last load went. */
export function infoScript(): string {
  return `${head("info")}
import bpy, json, sys
state = sys.modules.get(${lit(STATE_MODULE)})
scene = bpy.context.scene
print(${lit(JSON_MARK)} + json.dumps({
    "filepath": bpy.data.filepath,
    "dirty": bool(bpy.data.is_dirty),
    "scene": scene.name if scene else "",
    "loaded": getattr(state, "loaded", None),
    "error": getattr(state, "error", None),
}))
`;
}

/** Save the scene as it is in memory to `file`, as a copy: the open file stays the one it was. */
export function saveCopyScript(file: string): string {
  return `${head("save-copy", { path: file })}
import bpy, json
PATH = ${lit(file)}
bpy.ops.wm.save_as_mainfile(filepath=PATH, copy=True, check_existing=False)
print(${lit(JSON_MARK)} + json.dumps({"saved": PATH}))
`;
}

/** Save the scene to `file` and keep working in it (Accept: the user's own file, or a new one beside it). */
export function saveAsScript(file: string): string {
  return `${head("save-as", { path: file })}
import bpy, json
PATH = ${lit(file)}
bpy.ops.wm.save_as_mainfile(filepath=PATH, copy=False, check_existing=False)
print(${lit(JSON_MARK)} + json.dumps({"saved": bpy.data.filepath}))
`;
}

/**
 * Load `file` (the loop's working copy). The load is scheduled by a timer so this script's answer returns first (a file
 * cannot be loaded from inside the script that asks for it); `token` marks this load, and the info script tells when
 * it is done (`loaded`) or why it failed (`error`).
 */
export function loadScript(file: string, token: string): string {
  return `${head("load", { path: file, token })}
import bpy, json, sys, types
PATH = ${lit(file)}
TOKEN = ${lit(token)}
state = sys.modules.get(${lit(STATE_MODULE)})
if state is None:
    state = types.ModuleType(${lit(STATE_MODULE)})
    sys.modules[${lit(STATE_MODULE)}] = state
state.loaded = None
state.error = None
def _cascade_load():
    st = sys.modules[${lit(STATE_MODULE)}]
    try:
        wm = bpy.context.window_manager
        win = wm.windows[0] if wm and len(wm.windows) else None
        if win is not None:
            with bpy.context.temp_override(window=win):
                bpy.ops.wm.open_mainfile(filepath=PATH, load_ui=False)
        else:
            bpy.ops.wm.open_mainfile(filepath=PATH, load_ui=False)
        st.loaded = TOKEN
    except Exception as e:
        st.error = TOKEN + ": " + str(e)
    return None
bpy.app.timers.register(_cascade_load, first_interval=0.2)
print(${lit(JSON_MARK)} + json.dumps({"scheduled": TOKEN}))
`;
}

/** The objects a saved .blend holds, read without loading anything from it. */
export function reopenScript(file: string): string {
  return `${head("reopen", { path: file })}
import bpy, json
PATH = ${lit(file)}
with bpy.data.libraries.load(PATH, link=False) as (src, dst):
    names = list(src.objects)
print(${lit(JSON_MARK)} + json.dumps({"objects": sorted(names)}))
`;
}

/** One unit of the check script's answer: a top-level object with its children. */
export interface BlenderUnitReport {
  id: string;
  type: string;
  objects: number;
  triangles: number;
  /** Edges shared by more than two faces. */
  nonManifold: number;
  /** Edges of one face only (an open surface: normal for a plane). */
  boundary: number;
  looseVerts: number;
  looseEdges: number;
  degenerate: number;
  scaleApplied: boolean;
  rotationApplied: boolean;
  negativeScale: boolean;
  /** How far the origin is from the geometry, as a share of the geometry's size (0: inside its box). */
  originOff: number;
  /** World box, scene units: [[x, y, z], [x, y, z]], or null without geometry. */
  bounds: [number[], number[]] | null;
  modifiers: string[];
  invalidModifiers: string[];
  invalidConstraints: string[];
  emptySlots: number;
  materials: string[];
  /** Other units this one reads, with why ("modifier", "constraint"). */
  dependsOn: Record<string, string>;
  fingerprint: string;
}

export interface BlenderCheckReport {
  filepath: string;
  scene: string;
  units: BlenderUnitReport[];
  /** Every object of the scene, by name (the checkpoint must reopen with them). */
  objects: string[];
  missingImages: string[];
  missingLibraries: string[];
  unitSystem: string;
  scaleLength: number;
  lengthUnit: string;
  fingerprint: string;
}

/**
 * The check: one entry per top-level object of the scene (its children, modifiers and constraints go with it), with
 * its evaluated geometry measured and fingerprinted (shape, transform, modifiers, constraints, materials), the
 * dependencies its modifiers and constraints make on other units, and the scene's units, missing images and libraries.
 */
export function checkScript(): string {
  return `${head("check")}
import bpy, bmesh, json, hashlib, os, array
from mathutils import Vector

GEOM = {"MESH", "CURVE", "SURFACE", "META", "FONT"}
dg = bpy.context.evaluated_depsgraph_get()
scene = bpy.context.scene
names = {o.name for o in scene.objects}

def top_of(o):
    while o.parent is not None and o.parent.name in names:
        o = o.parent
    return o

def num(v, n=5):
    return round(float(v), n)

def flat(v):
    try:
        return "(" + ",".join(str(num(x, 4)) for x in v) + ")"
    except TypeError:
        return str(num(v, 4)) if isinstance(v, (int, float)) else str(v)

def material_print(m):
    parts = [m.name, flat(m.diffuse_color), flat(m.metallic), flat(m.roughness)]
    if m.use_nodes and m.node_tree:
        for n in sorted(m.node_tree.nodes, key=lambda n: n.name):
            parts.append(n.bl_idname + ":" + n.name)
            for i in n.inputs:
                if not i.is_linked and hasattr(i, "default_value"):
                    parts.append(i.identifier + "=" + flat(i.default_value))
            img = getattr(n, "image", None)
            if img is not None:
                parts.append("img=" + img.name + ":" + img.filepath)
        for l in m.node_tree.links:
            parts.append(l.from_node.name + "." + l.from_socket.identifier + ">" + l.to_node.name + "." + l.to_socket.identifier)
    return "|".join(parts)

def objects_named(owner):
    out = []
    for p in owner.bl_rna.properties:
        if p.type == "POINTER" and getattr(p.fixed_type, "identifier", "") == "Object":
            v = getattr(owner, p.identifier, None)
            if v is not None:
                out.append(v.name)
    return out

members = {}
for o in scene.objects:
    members.setdefault(top_of(o).name, []).append(o)

units = []
for name in sorted(members):
    top = scene.objects[name]
    h = hashlib.sha256()
    u = {"id": name, "type": top.type, "objects": len(members[name]), "triangles": 0, "nonManifold": 0, "boundary": 0,
         "looseVerts": 0, "looseEdges": 0, "degenerate": 0, "scaleApplied": True, "rotationApplied": True,
         "negativeScale": False, "originOff": 0.0, "bounds": None, "modifiers": [], "invalidModifiers": [],
         "invalidConstraints": [], "emptySlots": 0, "materials": [], "dependsOn": {}}
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    mats = set()
    for o in sorted(members[name], key=lambda o: o.name):
        ev = o.evaluated_get(dg)
        mw = ev.matrix_world
        h.update(("obj|%s|%s|%s|%d|%d|" % (o.name, o.type, o.parent.name if o.parent else "", o.hide_viewport, o.hide_render)).encode())
        h.update(array.array("f", [v for row in mw for v in row]).tobytes())
        if o.type in GEOM:
            loc, rot, sca = o.matrix_basis.decompose()
            if any(abs(c - 1.0) > 1e-4 for c in o.scale):
                u["scaleApplied"] = False
            if o.scale[0] * o.scale[1] * o.scale[2] < 0:
                u["negativeScale"] = True
            if abs(rot.angle) > 1e-4:
                u["rotationApplied"] = False
        for m in o.modifiers:
            u["modifiers"].append(o.name + ": " + m.type)
            h.update(("mod|%s|%s|%d|" % (m.name, m.type, m.show_viewport)).encode())
            for t in objects_named(m):
                h.update(("ref|" + t).encode())
                if t in names and top_of(scene.objects[t]).name != name:
                    u["dependsOn"][top_of(scene.objects[t]).name] = "modifier"
            if m.type == "BOOLEAN" and getattr(m, "operand_type", "OBJECT") == "OBJECT" and m.object is None:
                u["invalidModifiers"].append(o.name + ": " + m.name)
        for c in o.constraints:
            h.update(("con|%s|%s|%d|" % (c.name, c.type, c.mute)).encode())
            if not c.is_valid:
                u["invalidConstraints"].append(o.name + ": " + c.name)
            for t in objects_named(c):
                h.update(("ref|" + t).encode())
                if t in names and top_of(scene.objects[t]).name != name:
                    u["dependsOn"][top_of(scene.objects[t]).name] = "constraint"
        for slot in o.material_slots:
            if slot.material is None:
                if o.type in GEOM:
                    u["emptySlots"] += 1
                h.update(b"mat|none")
            else:
                mats.add(slot.material.name)
                h.update(("mat|" + material_print(slot.material)).encode())
        if o.type not in GEOM:
            continue
        try:
            me = ev.to_mesh()
        except RuntimeError:
            me = None
        if me is None:
            continue
        n = len(me.vertices)
        co = array.array("f", [0.0]) * (n * 3)
        me.vertices.foreach_get("co", co)
        h.update(co.tobytes())
        li = array.array("i", [0]) * len(me.loops)
        me.loops.foreach_get("vertex_index", li)
        h.update(li.tobytes())
        pt = array.array("i", [0]) * len(me.polygons)
        me.polygons.foreach_get("loop_total", pt)
        h.update(pt.tobytes())
        pm = array.array("i", [0]) * len(me.polygons)
        me.polygons.foreach_get("material_index", pm)
        h.update(pm.tobytes())
        bm = bmesh.new()
        bm.from_mesh(me)
        u["triangles"] += sum(len(f.verts) - 2 for f in bm.faces)
        for e in bm.edges:
            k = len(e.link_faces)
            if k == 0:
                u["looseEdges"] += 1
            elif k == 1:
                u["boundary"] += 1
            elif k > 2:
                u["nonManifold"] += 1
        u["looseVerts"] += sum(1 for v in bm.verts if not v.link_edges)
        u["degenerate"] += sum(1 for f in bm.faces if f.calc_area() < 1e-12)
        bm.free()
        ev.to_mesh_clear()
        if n:
            for corner in ev.bound_box:
                w = mw @ Vector(corner)
                for k in range(3):
                    lo[k] = min(lo[k], w[k])
                    hi[k] = max(hi[k], w[k])
    u["materials"] = sorted(mats)
    if lo[0] <= hi[0]:
        u["bounds"] = [[num(v) for v in lo], [num(v) for v in hi]]
        size = max(max(hi[k] - lo[k] for k in range(3)), 1e-6)
        p = top.matrix_world.translation
        out = Vector([max(0.0, lo[k] - p[k], p[k] - hi[k]) for k in range(3)]).length
        u["originOff"] = num(out / size, 3)
    u["fingerprint"] = h.hexdigest()[:32]
    units.append(u)

missing_images = []
for img in bpy.data.images:
    if img.source in {"FILE", "MOVIE"} and img.packed_file is None and img.filepath:
        if not os.path.exists(bpy.path.abspath(img.filepath, library=img.library)):
            missing_images.append(img.name)
missing_libraries = [lib.filepath for lib in bpy.data.libraries if not os.path.exists(bpy.path.abspath(lib.filepath))]
us = scene.unit_settings
whole = hashlib.sha256()
for u in units:
    whole.update((u["id"] + "=" + u["fingerprint"] + "\\n").encode())
whole.update(("units|%s|%s|%s" % (us.system, num(us.scale_length, 6), us.length_unit)).encode())
print(${lit(JSON_MARK)} + json.dumps({
    "filepath": bpy.data.filepath,
    "scene": scene.name,
    "units": units,
    "objects": sorted(names),
    "missingImages": sorted(missing_images),
    "missingLibraries": sorted(missing_libraries),
    "unitSystem": us.system,
    "scaleLength": num(us.scale_length, 6),
    "lengthUnit": us.length_unit,
    "fingerprint": whole.hexdigest()[:32],
}))
`;
}

/** The answer line of one of these scripts, parsed; null when the script did not print one. */
export function readAnswer<T>(text: string): T | null {
  const i = text.lastIndexOf(JSON_MARK);
  if (i < 0) return null;
  const line = text.slice(i + JSON_MARK.length).split(/\r?\n/)[0];
  try {
    return JSON.parse(line) as T;
  } catch {
    return null;
  }
}
