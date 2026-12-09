import argparse
import collections
import csv
import hashlib
import io
import json
import math
import pathlib
import re
import statistics
import unicodedata
import zipfile

def norm(name):
    chars = unicodedata.normalize('NFKD', name or '').casefold().translate(str.maketrans('łøđðþ', 'loddp'))
    return ''.join(c for c in chars if c.isalnum())

def distance(a, b):
    lat, lon = a
    lat2, lon2 = b
    h = math.sin(math.radians(lat2-lat)/2)**2 + math.cos(math.radians(lat))*math.cos(math.radians(lat2))*math.sin(math.radians(lon2-lon)/2)**2
    return 12742 * math.asin(min(1, math.sqrt(h)))

p=argparse.ArgumentParser()
for option in ('archive','master','output'):
    p.add_argument('--'+option,type=pathlib.Path,required=True)
args=p.parse_args()
master=json.loads(args.master.read_text(encoding='utf8'))
rows={x['destination_id']:x for x in master['destinations'] if not x['registry']['existing_city_shape'] or x['registry']['accommodation_quarantine']}
names=collections.defaultdict(set)
keys=collections.defaultdict(set)
for id,row in rows.items():
    country=row['country_iso2']
    label=row['canonical_city_name']
    aliases=[label,*row['alternative_names']]
    # Compound scope labels and attraction anchors cannot substitute for the city itself.
    near=row['coordinate_anchor']
    if ' ' not in near or norm(near) == norm(label):
        aliases.append(near)
    for alias in aliases:
        if len(norm(alias)) >= 3:
            names[(country,norm(alias))].add(id)
    key=row['registry']['provider_mappings']['agoda']['key']
    if key:
        keys[(country,str(key))].add(id)

accepted=collections.defaultdict(lambda: collections.defaultdict(lambda: {'names':collections.Counter(),'ids':set(),'distances':[],'match':'pinned-city-id'}))
feed_rows=0
with zipfile.ZipFile(args.archive) as z, io.TextIOWrapper(z.open(z.namelist()[0]),encoding='utf-8-sig',newline='') as stream:
    for r in csv.DictReader(stream):
        feed_rows += 1
        country, city, key = r['countryisocode'], r['city'], r['city_id']
        if not key or key=='0':
            continue
        exact=names.get((country,norm(city)),set())
        pinned=keys.get((country,key),set())
        if not exact and not pinned:
            continue
        for id in exact | pinned:
            dst=accepted[id][key]
            if r['hotel_id'] in dst['ids']:
                continue
            dst['ids'].add(r['hotel_id'])
            dst['names'][city]+=1
            if id in exact:
                dst['match']='exact-label-city-country'
            try:
                point=(float(r['latitude']),float(r['longitude']))
                if not all(math.isfinite(x) for x in point) or point==(0,0):
                    continue
                dst['distances'].append(distance((rows[id]['latitude'],rows[id]['longitude']),point))
            except ValueError:
                pass

result={}
for id,groups in accepted.items():
    result[id]=[]
    for key,item in sorted(groups.items()):
        distances=item['distances']
        result[id].append({'cityId':int(key), 'labels':dict(item['names']), 'properties':len(item['ids']),
                           'geocoded':len(distances), 'within20km':sum(d<=20 for d in distances),
                           'medianKm':round(statistics.median(distances),2) if distances else None, 'match':item['match']})
with args.archive.open('rb') as stream:
    sha=hashlib.file_digest(stream,'sha256').hexdigest()
output={'sha256':sha,'feedRows':feed_rows,'matches':result}
args.output.write_text(json.dumps(output,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(f'{feed_rows} feed rows read, {len(result)} destination identities with evidence')
