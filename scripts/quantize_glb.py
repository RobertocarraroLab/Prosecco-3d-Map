"""Compatta il GLB dei monumenti cotti: niente normali (il materiale è senza luci),
posizioni e UV a 16 bit normalizzati (KHR_mesh_quantization), immagini invariate."""
import json, struct, sys
import numpy as np
src, dst = sys.argv[1], sys.argv[2]
b = open(src, 'rb').read()
jl = struct.unpack('<I', b[12:16])[0]; J = json.loads(b[20:20 + jl])
bin0 = b[20 + jl + 8:]
CT = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
def read(ai):
    a = J['accessors'][ai]; bv = J['bufferViews'][a['bufferView']]
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0); n = NC[a['type']]
    return np.frombuffer(bin0, CT[a['componentType']], a['count'] * n, off).reshape(a['count'], n) if n > 1 else np.frombuffer(bin0, CT[a['componentType']], a['count'], off)
out = bytearray(); views = []; accs = []
def add(data, target=None):
    while len(out) % 4: out.append(0)
    v = {'buffer': 0, 'byteOffset': len(out), 'byteLength': len(data)}
    if target: v['target'] = target
    out.extend(data); views.append(v); return len(views) - 1
# immagini: copiate così come sono
for img in J.get('images', []):
    bv = J['bufferViews'][img['bufferView']]; o = bv.get('byteOffset', 0)
    img['bufferView'] = add(bin0[o:o + bv['byteLength']])
node_of_mesh = {n['mesh']: n for n in J['nodes'] if 'mesh' in n}
for mi, mesh in enumerate(J['meshes']):
    lo = None; hi = None
    for p in mesh['primitives']:
        P = read(p['attributes']['POSITION']); lo = P.min(0) if lo is None else np.minimum(lo, P.min(0)); hi = P.max(0) if hi is None else np.maximum(hi, P.max(0))
    c = (lo + hi) / 2; h = np.maximum((hi - lo) / 2, 1e-6)
    node = node_of_mesh[mi]
    assert 'matrix' not in node and not node.get('rotation') and not node.get('scale') and not node.get('translation'), node
    node['translation'] = [float(x) for x in c]; node['scale'] = [float(x) for x in h]
    for p in mesh['primitives']:
        A = p['attributes']
        P = read(A['POSITION']); q = np.round((P - c) / h * 32767).clip(-32767, 32767).astype(np.int16)
        q4 = np.zeros((len(q), 4), np.int16); q4[:, :3] = q          # allineamento a 4 byte
        pv = add(q4.tobytes(), 34962); views[pv]['byteStride'] = 8
        accs.append({'bufferView': pv, 'componentType': 5122, 'normalized': True, 'count': len(q), 'type': 'VEC3',
                     'min': [-32767] * 3, 'max': [32767] * 3})
        newA = {'POSITION': len(accs) - 1}
        if 'TEXCOORD_0' in A:
            T = read(A['TEXCOORD_0']); t = np.round(np.clip(T, 0, 1) * 65535).astype(np.uint16)
            tv = add(t.tobytes(), 34962)
            accs.append({'bufferView': tv, 'componentType': 5123, 'normalized': True, 'count': len(t), 'type': 'VEC2'}); newA['TEXCOORD_0'] = len(accs) - 1
        I = read(p['indices']); I = I.astype(np.uint16) if I.max() < 65535 else I.astype(np.uint32)
        iv = add(I.tobytes(), 34963)
        accs.append({'bufferView': iv, 'componentType': 5123 if I.dtype == np.uint16 else 5125, 'count': len(I), 'type': 'SCALAR'})
        p['attributes'] = newA; p['indices'] = len(accs) - 1
J['accessors'] = accs; J['bufferViews'] = views; J['buffers'] = [{'byteLength': len(out)}]
for k in ('extensionsUsed', 'extensionsRequired'):
    J[k] = sorted(set(J.get(k, []) + ['KHR_mesh_quantization']))
js = json.dumps(J, separators=(',', ':')).encode()
while len(js) % 4: js += b' '
while len(out) % 4: out.append(0)
total = 12 + 8 + len(js) + 8 + len(out)
with open(dst, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, total)); f.write(struct.pack('<II', len(js), 0x4E4F534A)); f.write(js)
    f.write(struct.pack('<II', len(out), 0x004E4942)); f.write(out)
print('ok', round(total / 1e6, 2), 'MB')
