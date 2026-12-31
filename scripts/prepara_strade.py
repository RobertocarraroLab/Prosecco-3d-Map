"""
Prepara public/data/strade.json: il grafo stradale (auto) usato da "Crea il tuo itinerario".

Ingresso: graph.bin, grafo compatto costruito nel browser dall'esportazione Overpass delle strade
percorribili in auto (highway da motorway a living_street, senza accesso privato), bbox del plastico.
Formato di graph.bin (Int32): [2·nNodi, lat·1e5−45.78·1e5, lon·1e5−11.90·1e5, …, poi per ogni tratto:
senso+1 (0 = solo all'indietro, 1 = doppio senso, 2 = solo in avanti), classe (0 autostrada/superstrada …
4 strade locali), numero di punti, indici dei punti]. I tratti iniziano e finiscono negli incroci.

Uscita: stesso formato con le coordinate convertite in u,v del plastico (×1e6), solo la rete connessa
più grande, compresso gzip e codificato base64. Dati © OpenStreetMap contributors, ODbL.
"""
import array, base64, gzip, json, sys
from pathlib import Path

GEO_U = (1.935907817808077, 0.0048177910747177165, -23.279357886976086)
GEO_V = (0.0001120271090069452, -4.328211653113794, 199.18019183144258)

a = array.array('i'); a.frombytes(Path(sys.argv[1]).read_bytes())
n2 = a[0]; N = a[1:1 + n2]; E = a[1 + n2:]
lat = [45.78 + N[2 * i] / 1e5 for i in range(n2 // 2)]
lon = [11.90 + N[2 * i + 1] / 1e5 for i in range(n2 // 2)]
edges = []
i = 0
while i < len(E):
    ow, cls, n = E[i], E[i + 1], E[i + 2]
    edges.append((ow, cls, list(E[i + 3:i + 3 + n]))); i += 3 + n

# rete connessa più grande (unione-ricerca sugli estremi dei tratti)
par = list(range(len(lat)))
def find(x):
    while par[x] != x: par[x] = par[par[x]]; x = par[x]
    return x
for _, _, ids in edges:
    for k in range(1, len(ids)): par[find(ids[k])] = find(ids[0])
from collections import Counter
big = Counter(find(e[2][0]) for e in edges).most_common(1)[0][0]
edges = [e for e in edges if find(e[2][0]) == big]

used = sorted({i for e in edges for i in e[2]})
remap = {o: k for k, o in enumerate(used)}
out = array.array('i', [2 * len(used), len(edges)])
for o in used:
    u = GEO_U[0] * lon[o] + GEO_U[1] * lat[o] + GEO_U[2]
    v = GEO_V[0] * lon[o] + GEO_V[1] * lat[o] + GEO_V[2]
    out.extend([round(u * 1e6), round(v * 1e6)])
for ow, cls, ids in edges:
    out.extend([ow, cls, len(ids)] + [remap[i] for i in ids])
b64 = base64.b64encode(gzip.compress(out.tobytes(), 9)).decode()
dst = Path(__file__).resolve().parent.parent / 'public' / 'data' / 'strade.json'
dst.write_text(json.dumps({'attribuzione': '© OpenStreetMap contributors, ODbL', 'formato': 'gzip+base64 Int32, vedi scripts/prepara_strade.py', 'dati': b64}))
print(len(used), 'punti,', len(edges), 'tratti,', dst.stat().st_size // 1024, 'KB')
