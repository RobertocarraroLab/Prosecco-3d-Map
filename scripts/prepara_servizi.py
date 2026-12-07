"""
Prepara public/data/servizi.json (alberghi e ristoranti) dall'esportazione di OpenStreetMap.

Ingresso: file TSV scaricato con la query Overpass (colonne: id, t, k, n, lat, lon, c, cu, s, w, p)
  t = r (ristorante) / h (alloggio), k = tourism=*, n = nome, c = comune, cu = cucina, s = stelle,
  w = sito, p = telefono.
Tiene solo le strutture con nome che cadono dentro il plastico. Un locale presente due volte
(stesso nome a meno di 60 m) viene contato una volta sola.

Dati © OpenStreetMap contributors, licenza ODbL: l'attribuzione è mostrata nella mappa.
Uso: python3 scripts/prepara_servizi.py osm_ristoranti_alberghi.tsv
"""
import csv, json, math, sys
from pathlib import Path

GEO_U = (1.935907817808077, 0.0048177910747177165, -23.279357886976086)
GEO_V = (0.0001120271090069452, -4.328211653113794, 199.18019183144258)

def uv(lat, lon):
    return GEO_U[0] * lon + GEO_U[1] * lat + GEO_U[2], GEO_V[0] * lon + GEO_V[1] * lat + GEO_V[2]

src = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / 'public' / 'data' / 'servizi.json'
rows = list(csv.DictReader(src.open(encoding='utf-8'), delimiter='\t'))
items = []
for r in rows:
    nome = (r['n'] or '').strip()
    if not nome:
        continue
    lat, lon = float(r['lat']), float(r['lon'])
    u, v = uv(lat, lon)
    if not (0.01 <= u <= 0.99 and 0.01 <= v <= 0.99):
        continue
    tipo = 'ristorante' if r['t'] == 'r' else 'albergo'
    it = {'id': r['id'], 'tipo': tipo, 'nome': nome, 'lat': lat, 'lon': lon}
    if tipo == 'albergo' and r['k']:
        it['categoria'] = r['k']
    for key, col in (('comune', 'c'), ('cucina', 'cu'), ('stelle', 's'), ('sito', 'w'), ('telefono', 'p')):
        if r.get(col):
            it[key] = r[col].strip()
    items.append(it)

# doppioni: stesso nome e tipo a pochi metri (es. nodo e edificio dello stesso locale)
def dist(a, b):
    return math.hypot((a['lat'] - b['lat']) * 111000, (a['lon'] - b['lon']) * 111000 * math.cos(math.radians(a['lat'])))
uniq = []
for it in items:
    if any(o['tipo'] == it['tipo'] and o['nome'].lower() == it['nome'].lower() and dist(o, it) < 60 for o in uniq):
        continue
    uniq.append(it)

uniq.sort(key=lambda x: (x['tipo'], x['nome'].lower()))
out.write_text(json.dumps(uniq, ensure_ascii=False, indent=1), encoding='utf-8')
print(f"{len(uniq)} strutture ({sum(i['tipo'] == 'ristorante' for i in uniq)} ristoranti, "
      f"{sum(i['tipo'] == 'albergo' for i in uniq)} alberghi e alloggi) → {out}")
