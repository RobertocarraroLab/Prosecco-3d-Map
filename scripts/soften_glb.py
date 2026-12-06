"""Ammorbidisce le texture cotte del GLB (riduce il rumore della cottura che sfarfalla) e lascia il resto invariato."""
import json, struct, sys, io
from PIL import Image, ImageFilter
src, dst, radius = sys.argv[1], sys.argv[2], float(sys.argv[3]) if len(sys.argv) > 3 else 1.2
b = open(src, 'rb').read()
jl = struct.unpack('<I', b[12:16])[0]; J = json.loads(b[20:20 + jl]); bin0 = bytearray(b[20 + jl + 8:])
out = bytearray(); views = []
def add(data):
    while len(out) % 4: out.append(0)
    views.append({'buffer': 0, 'byteOffset': len(out), 'byteLength': len(data)}); out.extend(data); return len(views) - 1
remap = {}
imgviews = {img['bufferView'] for img in J['images']}
for i, bv in enumerate(J['bufferViews']):
    o = bv.get('byteOffset', 0); data = bytes(bin0[o:o + bv['byteLength']])
    if i in imgviews:
        im = Image.open(io.BytesIO(data)).convert('RGB')
        im = im.filter(ImageFilter.MedianFilter(3)).filter(ImageFilter.GaussianBlur(radius))
        buf = io.BytesIO(); im.save(buf, 'JPEG', quality=86, optimize=True); data = buf.getvalue()
    n = add(data); views[n].update({k: v for k, v in bv.items() if k in ('byteStride', 'target')}); remap[i] = n
J['bufferViews'] = views; J['buffers'] = [{'byteLength': len(out)}]
for img in J['images']: img['bufferView'] = remap[img['bufferView']]; img['mimeType'] = 'image/jpeg'
js = json.dumps(J, separators=(',', ':')).encode()
while len(js) % 4: js += b' '
while len(out) % 4: out.append(0)
total = 28 + len(js) + len(out)
with open(dst, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, total)); f.write(struct.pack('<II', len(js), 0x4E4F534A)); f.write(js)
    f.write(struct.pack('<II', len(out), 0x004E4942)); f.write(out)
print('ok', round(total / 1e6, 2), 'MB')
