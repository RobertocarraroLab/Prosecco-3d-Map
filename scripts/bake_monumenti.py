"""
Cottura delle luci (render to texture) dei monumenti 3D con Blender/Cycles.
Luce del sole a 45° di altezza, da sud-ovest (45° di lato), radente sulle facciate viste dalla camera a sud.
Ogni monumento riceve una texture con colore, luce, ombre proprie e luce diffusa del cielo già incorporate.
Uso: python3 bake_monumenti.py <ingresso.glb> <uscita.glb> [campioni] [solo_nome]
"""
import bpy, bmesh, sys, math
from mathutils import Vector

src, dst = sys.argv[1], sys.argv[2]
SAMPLES = int(sys.argv[3]) if len(sys.argv) > 3 else 96
ONLY = sys.argv[4] if len(sys.argv) > 4 else None
WALL = (0xb0, 0x89, 0x5c); ROOF = (0xb3, 0x36, 0x2b)
def lin(c):  # sRGB 0-255 -> lineare
    return tuple(((v / 255) / 12.92 if v / 255 <= 0.04045 else ((v / 255 + 0.055) / 1.055) ** 2.4) for v in c) + (1,)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = SAMPLES
sc.render.bake.margin = 6
sc.render.bake.use_pass_direct = True
sc.render.bake.use_pass_indirect = True
sc.render.bake.use_pass_color = True

# cielo: luce diffusa tenue, per ombre non nere
world = bpy.data.worlds.new('Cielo'); sc.world = world; world.use_nodes = True
bg = world.node_tree.nodes['Background']; bg.inputs[0].default_value = (0.62, 0.68, 0.80, 1); bg.inputs[1].default_value = 0.26

# sole: 45° di altezza, da sud-ovest (in Blender il nord del glTF è +Y, l'ovest -X)
sun_data = bpy.data.lights.new('Sole', 'SUN'); sun_data.energy = 5.2; sun_data.angle = math.radians(1.2)
sun = bpy.data.objects.new('Sole', sun_data); sc.collection.objects.link(sun)
d = Vector((1, 1, -math.sqrt(2))).normalized()          # direzione della luce: verso nord-est e in basso (45°)
sun.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()

def make_mat(name, color, img):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; p = nt.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = color; p.inputs['Roughness'].default_value = 0.92
    n = nt.nodes.new('ShaderNodeTexImage'); n.image = img; nt.nodes.active = n
    return m

roots = [o for o in bpy.data.objects if o.type == 'EMPTY' and o.name.lower().startswith('monu')]
for root in roots:
    if ONLY and ONLY not in root.name: continue
    parts = [c for c in root.children if c.type == 'MESH']
    if not parts: continue
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts: p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1: bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = root.name + '__baked'
    # superficie → risoluzione della texture
    area = sum(f.area for f in ob.data.polygons)
    size = 2048 if area > 2.5e6 else 1024
    img = bpy.data.images.new(root.name + '_bake', size, size, alpha=False)
    mats = {}
    for i, slot in enumerate(ob.material_slots):
        roof = 'Tetto' in (slot.material.name if slot.material else '')
        slot.material = make_mat(f'{root.name}_{"tetto" if roof else "muro"}', lin(ROOF if roof else WALL), img)
    # UV automatiche
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    # i triangoli arrivano separati: si saldano i vertici coincidenti, così le UV formano isole intere
    bpy.ops.mesh.remove_doubles(threshold=0.02)
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.004, area_weight=0.0)
    bpy.ops.object.mode_set(mode='OBJECT')
    # piano d'appoggio: riceve la luce e la rimanda dal basso come un terreno (non viene cotto)
    bb = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
    zmin = min(v.z for v in bb); R = max((max(v.x for v in bb) - min(v.x for v in bb)), (max(v.y for v in bb) - min(v.y for v in bb))) * 3
    bpy.ops.mesh.primitive_plane_add(size=R, location=(ob.location.x, ob.location.y, zmin - 0.5))
    ground = bpy.context.active_object; gm = bpy.data.materials.new('Terra'); gm.use_nodes = True
    gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.25, 0.27, 0.2, 1); ground.data.materials.append(gm)
    # gli altri monumenti non devono fare ombra
    for o in bpy.data.objects:
        if o.type == 'MESH' and o not in (ob, ground): o.hide_render = True
    ob.hide_render = False
    bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True); bpy.context.view_layer.objects.active = ob
    bpy.ops.object.bake(type='DIFFUSE')
    img.filepath_raw = f'/tmp/bake/out/{root.name}.png'; img.file_format = 'PNG'; img.save()
    # materiale finale: solo la texture cotta
    fm = bpy.data.materials.new(root.name + '_baked'); fm.use_nodes = True
    nt = fm.node_tree; p = nt.nodes['Principled BSDF']; tn = nt.nodes.new('ShaderNodeTexImage'); tn.image = img
    nt.links.new(tn.outputs['Color'], p.inputs['Base Color'])
    ob.data.materials.clear(); ob.data.materials.append(fm)
    bpy.data.objects.remove(ground, do_unlink=True)
    for o in bpy.data.objects: o.hide_render = False
    print('COTTO', root.name, size, round(area))

# esporta solo i monumenti cotti
bpy.ops.object.select_all(action='DESELECT')
for o in bpy.data.objects:
    if o.name.endswith('__baked'): o.select_set(True); o.parent.select_set(True)
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', use_selection=True, export_image_format='JPEG',
                          export_jpeg_quality=88, export_texcoords=True, export_normals=True, export_lights=False)
print('FATTO', dst)
