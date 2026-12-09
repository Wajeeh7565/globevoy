import argparse
import collections
import csv
import gzip
import hashlib
import json
import math
import pathlib
import re
import unicodedata

parser = argparse.ArgumentParser(description="Build the offline expansion review from pinned and public reference files.")
for option in ('c2', 'repo', 'tp-cities', 'tp-airports', 'output'):
    parser.add_argument('--' + option, type=pathlib.Path, required=True)
parser.add_argument('--agoda-evidence', type=pathlib.Path, required=True)
parser.add_argument('--agoda-nearby', type=pathlib.Path, required=True)
args = parser.parse_args()
out = args.output
out.mkdir(exist_ok=True, parents=True)
data = args.repo / 'backend/data'

def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def export(name, rows):
    fields = list(dict.fromkeys(k for row in rows for k in row))
    with (out / (name + '.csv')).open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, fields)
        writer.writeheader()
        writer.writerows(rows)

def dump(name, value):
    (out / (name + '.json')).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

def norm(name):
    return ''.join(c for c in unicodedata.normalize('NFKD', name or '').casefold() if c.isalnum())

def distance(lat1, lon1, lat2, lon2):
    if not all(isinstance(v, (int, float)) for v in (lat1, lon1, lat2, lon2)):
        return math.inf
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((phi2 - phi1) / 2)**2 + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lon2 - lon1) / 2)**2
    return round(12742 * math.asin(min(1, math.sqrt(h))), 2)

master_path = args.c2 / 'globevoy_destination_intelligence_500_master.json'
base_path = data / 'unified-city-registry-1000-668b.json'
master = load(master_path)
destinations = master['destinations']
proposal = load(args.c2 / 'GV-DI-500-REGISTRY-RECONCILIATION.json')
review = load(args.c2 / 'audit/review-evidence-by-identity.json')
base = load(base_path)['records']
by_id = {r['cityId']: r for r in base}
audit = {r['cityId']: r for r in load(data / 'provider-mappings-1000-668b.json')['records']}
lodging_special = {r['destination_id']: r for r in review['accommodation_market_comparisons']}
agoda_evidence = load(args.agoda_evidence)
agoda_nearby = load(args.agoda_nearby)
agoda_source = 'https://drive.google.com/file/d/1nV50luqG6esIazZ3VRrSB-p5ZYDBOFOs/view'
agoda_alias = {
    'gvdi-kr-jeonju': (17831, 'Jeonju-si'),
    'gvdi-kw-kuwait-city': (16918, 'Kuwait'),
    'gvdi-gr-nafplio': (16507, 'Nafplion'),
    'gvdi-hn-roatan': (102759, 'Roatan Island'),
}
agoda_exact_choice = {
    'gvdi-cr-la-fortuna': 102767,  # La Fortuna is the exact visitor base. Fortuna remains an audited alias candidate.
    'gvdi-ec-banos-de-agua-santa': 11956,  # The full locality name matches; assess alternate Baños property scope separately.
}
pub_path = args.c2 / 'harness/public-reference.json.gz'
with gzip.open(pub_path, 'rt', encoding='utf8') as f:
    oa = json.load(f)['airports']
tp_cities = load(args.tp_cities)
tp_airports = {r['code']: r for r in load(args.tp_airports) if r.get('iata_type') == 'airport'}
tp_city_by_code = {r['code']: r for r in tp_cities}
sources = master['source_register']
official = {
    'gvdi-uz-khiva': ('ground', 'UGC', 'Rail or road, both directions', 'https://gov.uz/en/xivashahar/news/view/214580'),
    'gvdi-co-salento': ('ground', 'PEI', 'Pereira airport to Salento by road, both directions', 'https://www.colombiaturismo.com.co/en/salento.html'),
    'gvdi-gl-nuuk': ('local', 'GOH', 'Routine airport-to-city access', 'https://www.airports.gl/airport/nuuk-lufthavn/'),
    'gvdi-ec-puerto-ayora': ('ground', 'GPS', 'Baltra shuttle + Itabaca ferry + Santa Cruz road, reverse and last service', 'https://ecogal.aero/en/transportation/'),
}
land_requirements = {
    'takayama':'Rail or highway bus via Nagoya, plus airport connection',
    'jeonju':'Coach or rail via an intermodal interchange from ICN',
    'ubud':'DPS road transfer with traffic and arrival-time allowance',
    'thimphu':'PBH mountain road transfer',
    'hampi':'HBX road transfer to Hampi visitor base',
    'panaji':'Separate GOI and GOX ground routes and costs',
    'rishikesh':'DED road transfer to correct bank/locality',
    'ella':'CMB long-distance road or rail with transfer and change allowances',
    'jerusalem':'TLV rail or road, include station-to-lodging and day-of-week limits',
    'nizwa':'MCT road transfer and return',
    'eger':'BUD airport link plus intercity rail or road',
    'zakopane':'KRK road or rail with winter and traffic allowance',
    'berat':'TIA road/coach with terminal interchange where applicable',
    'nafplio':'ATH road or coach with terminal interchange where applicable',
    'evora':'LIS airport-to-intercity rail/coach connection or road',
    'bled':'LJU coach/shuttle/road and return',
    'interlaken':'ZRH rail or road with dated connections',
    'lucerne':'ZRH rail or road with dated connections',
    'utrecht':'AMS rail or road with dated connections',
    'musanze':'KGL road transfer, including onward lodging location',
    'victoria':'SEZ ground transfer to Victoria on Mahé',
    'grand-bassam':'ABJ road transfer to Grand-Bassam',
    'santa-maria':'SID road transfer on Sal',
    'airlie-beach':'PPP road transfer to Airlie Beach. WSY is separate and non-flightable in provider file',
    'trinidad-cuba':'SNU road transfer to Trinidad; TND dated scheduled passenger service unconfirmed',
    'soufriere':'UVF road transfer to Soufrière with terrain/time allowances',
    'san-ignacio':'BZE road/shuttle, no air equivalence',
    'monteverde':'SJO road to Santa Elena and Monteverde with terrain and travel time',
    'panajachel':'GUA road/shuttle to Lake Atitlán stay base',
    'granada-nicaragua':'MGA road transfer to Granada, Nicaragua',
    'boquete':'DAV road transfer to Boquete',
    'san-cristobal-de-las-casas':'TGZ road transfer to San Cristóbal de las Casas, Chiapas',
    'el-chalten':'FTE long-distance coach or road with departures tied to flights',
    'banos-de-agua-santa':'UIO long-distance road/coach with connections and arrival times',
    'colonia-del-sacramento':'MVD ground leg. Any Buenos Aires option would also require cross-border ferry support',
    'sheki':'Baku to Şəki rail published. Verify GYD-to-station leg and full dated transfer; C2 holds GYD at 255 km',
    'port-louis':'MRU mainland road link to Port Louis',
    'valletta':'MLA routine terminal-to-city link; airport municipality Luqa',
    'hamilton':'BDA routine road transfer across the island; no Hamilton airport identity',
}
limited = {
    'gvdi-kr-jeonju':'CHN is a physical reference only. Verify passenger service before use.',
    'gvdi-lk-galle':'KCT scheduled seat inventory and baggage limits need confirmation. Otherwise price a separate ground gateway.',
    'gvdi-cr-la-fortuna':'FON small-aircraft inventory and baggage constraints require actual supplier coverage; otherwise price SJO/LIR surface access.',
    'gvdi-bo-uyuni':'UYU operating dates, limited flight frequency and both-direction inventory need live confirmation.',
    'gvdi-br-bonito':'BYO regional dates and flights need verification before use.',
    'gvdi-cl-puerto-natales':'PNT seasonal service and dated return must be verified.',
    'gvdi-np-pokhara':'Confirm PKR provider terminal/code and actual onward schedules.',
    'gvdi-mg-nosy-be':'NOS is on Nosy Be. Keep island scope and verify property locality within the island.',
    'gvdi-hn-roatan':'RTB serves Roatán. Keep island scope and qualify lodging property on island.',
    'gvdi-bt-thimphu':'Validate bounded PBH service plus separate road transfer and date constraints.',
    'gvdi-cu-varadero':'VRA is physical and provider reference. Verify supplier market authorization and coverage per origin and sale jurisdiction.',
    'gvdi-cu-trinidad-cuba':'Keep Trinidad, Cuba separate from Port of Spain and Trinidad, Bolivia. Verify supplier market authorization per origin and sale jurisdiction.',
}
transitions = {
    'LAD': ('NBJ', '2025-10-19 (TAAG international); 2026-03-01 (Airlink)', 'https://www.flyairlink.com/news/airlink-luanda-new-airport'),
    'DKR': ('DSS', '2017-12-07', 'https://www.anacim.sn/IMG/pdf/projet_decret_portant_transformation_ailss_en_aeroport_militaire.pdf'),
    'REP': ('SAI', '2023-10-16', 'https://www.icao.int/sites/default/files/APAC/Meetings/2023/2023%20MET%20SG%2027/3-Working%20Papers/WP24_A.I.5_KHM_SIEM-REAP-ANGKOR-INTERNATIONAL-AIRPORT-VDSA.pdf'),
}
historical = {'FRU', 'PNH', *transitions}
airport_overrides = {'KTI': ('VDTI', 'KH', 'https://www.techoairport.com.kh/news/kti-inauguration-ceremony'),
                     'BSZ': ('UAFM', 'KG', 'https://airport.kg/ru/news/15'),
                     'NMI': ('VANM', 'IN', 'https://aim-india.aai.aero/eAIP_Archive/07-08-2025/pdf/SUPs/SUP2025/AIPS_2025_46.pdf'),
                     'WSI': ('YSWS', 'AU', 'https://www.airservicesaustralia.com/aip/current/sup/s26-h35.pdf'),
                     'LLI': ('HALL', 'ET', 'https://www.ethiopianairlines.com/en-et/flights-to-lalibela')}
verified_ground = {
    'oxford-gb': (('LHR','LGW'), 'https://www.experienceoxfordshire.org/venue/the-airline-bus/'),
    'sedona-us': (('FLG','PHX','AZA'), 'https://visitsedona.com/trip-planning/frequently-asked-questions/'),
    'jasper-ca': (('YEG','YYC'), 'https://www.jasper.travel/getting-here'),
}
def physical(code):
    records = oa.get(code, [])
    scheduled = [row for row in records if row[6] == 'yes' and re.fullmatch('[A-Z]{4}', row[0])]
    if code in airport_overrides:
        icao, country, evidence = airport_overrides[code]
        return icao, country, evidence
    if len(scheduled) == 1 and code not in historical:
        row = scheduled[0]
        return row[0], row[1], f'https://ourairports.com/airports/{row[0]}/'
    return None

def place_match(d, allowed):
    names = {norm(d['canonical_city_name']), norm(d['coordinate_anchor'])}
    found = []
    for row in tp_cities:
        code = row['code']
        p = row.get('coordinates') or {}
        if row['country_code'] != d['country_iso2'] or not row.get('has_flightable_airport'):
            continue
        if norm(row['name']) not in names:
            continue
        if distance(d['latitude'], d['longitude'], p.get('lat'), p.get('lon')) > 35:
            continue
        if code in allowed or any(tp_airports.get(a, {}).get('city_code') == code for a in allowed):
            found.append(code)
    return sorted(set(found))

airport_links = []
airport_rows = {}
def add_link(id, code, role, relationship=''):
    if not code:
        return
    ref = physical(code)
    state = 'included_for_feed_preflight'
    if code in historical or role in ('ground_access_held','historical'):
        state = 'excluded_historical' if code in historical else 'excluded_' + role
    elif not ref:
        state = 'excluded_unconfirmed_scheduled_physical_icao'
    airport_links.append({'reference': id, 'role': role, 'iata': code,
                          'icao': ref[0] if ref else '', 'decision': state,
                          'relationship_evidence': relationship})
    if not state.startswith('included'):
        return
    icao, country, evidence = ref
    entry = airport_rows.setdefault(icao, {'icao': icao, 'iata': set(), 'country': country,
                                         'roles': set(), 'destinations': set(), 'evidence': evidence})
    entry['iata'].add(code)
    entry['roles'].add(role)
    if id not in ('origin-market-selection', 'hub-selection', 'regional-selection', 'stage1'):
        entry['destinations'].add(id)

def roles_for(d):
    a = d['airport']
    links = {role: [x['iata'] for x in a[key]] for role, key in {
        'local': 'local_airports', 'alternative': 'alternative_physical_airports',
        'ground': 'ground_transfer_airports', 'connecting': 'connecting_hubs',
        'ground_access_held': 'ground_access_review'}.items()}
    links['historical'] = [x['former'] for x in a['historical_code_transitions']]
    if d['destination_id'] in official:
        role, code, _, _ = official[d['destination_id']]
        for codes in links.values():
            if code in codes:
                codes.remove(code)
        links[role].append(code)
    if d['destination_id'] in verified_ground:
        codes, _ = verified_ground[d['destination_id']]
        links['ground'].extend(codes)
    if d['destination_id'] == 'luanda-ao':
        links['local'] = ['NBJ']
        links['alternative'] = [code for code in links['alternative'] if code != 'NBJ']
        links['historical'].append('LAD')
    if d['destination_id'] == 'mumbai-in':
        links['alternative'].append('NMI')
    if d['destination_id'] == 'sydney-au':
        links['alternative'].append('WSI')
    return links

readiness = []
quarantine = []
migration = []
existing_names = collections.defaultdict(list)
for r in base:
    existing_names[(r['countryCode'], norm(r['displayName']))].append(r['cityId'])

for d in destinations:
    id = d['destination_id']
    a, reg, stay = d['airport'], d['registry'], d['stay_nights']
    country = d['country_iso2']
    roles = roles_for(d)
    for role, codes in roles.items():
        for code in sorted(set(codes)):
            ground = verified_ground.get(id)
            corrected = official.get(id)
            relationship = (ground[1] if ground and role == 'ground' and code in ground[0] else
                            corrected[3] if corrected and code == corrected[1] else 'Frozen C2 or physical airport reference')
            add_link(id, code, role, relationship)
    candidate_physical = sorted({code for role in ('local', 'alternative', 'ground') for code in roles[role]})
    code_direct = [code for code in roles['local'] if physical(code)]
    transfer = reg['action'] == 'add_through_gateway' or bool(roles['ground']) and not code_direct
    if id == 'gvdi-gl-nuuk':
        transfer = False
    if id == 'gvdi-az-sheki':
        transfer = True
    tp_exact = place_match(d, candidate_physical)
    geo_collisions = existing_names.get((country, norm(d['canonical_city_name'])), [])
    if not reg['existing_city_shape']:
        provider_gateway = [f"{code} ({tp_airports[code]['name']})" for code in candidate_physical
                            if code in tp_airports and tp_airports[code].get('flightable')]
        geographic_hold = id in ('gvdi-in-udaipur','gvdi-in-varanasi','gvdi-au-airlie-beach','gvdi-cu-varadero')
        if geo_collisions:
            cohort = 'hold_registry_collision'
        elif transfer:
            cohort = 'requires_surface'
        elif not code_direct:
            cohort = 'air_service_or_gateway_unconfirmed'
        elif not tp_exact:
            cohort = 'air_only_shape_market_review'
        else:
            cohort = 'air_only_shape_static_market'
        tech = 'Explicit destination-to-gateway connector both directions with mode, duration, date/time, cost, return buffer, and separate lodging identity' if transfer else (
            'Resolve scheduled airport passenger service or a dated surface gateway' if not code_direct else
            'Air-only engine shape. Confirm exact Ignav market, destination-specific Nuitée property inventory and dated outbound + return')
        slug = id.split('-', 2)[2]
        extra = limited.get(id, '')
        local_transfer = land_requirements.get(slug, '')
        if id in official:
            local_transfer = official[id][2]
        extra_ref = official[id][3] if id in official else ''
        if slug == 'sheki':
            extra_ref = 'https://azerbaijan.travel/practical-information'
        coordinate_refs = d['evidence']['field_provenance']['coordinate']['source_refs']
        coordinate_urls = [sources[ref].get('url', '') for ref in coordinate_refs if ref in sources]
        ag_matches = agoda_evidence['matches'].get(id, [])
        ag_area = agoda_nearby.get(id, {})
        ag_exact = None
        ag_scope = 'unresolved'
        if id in agoda_alias:
            ag_exact, label = agoda_alias[id]
            ag_scope = 'historical reviewed city-name alias' if id != 'gvdi-hn-roatan' else 'historical island market scoped to Roatan Island'
        elif len(ag_matches) == 1 or id in agoda_exact_choice:
            ag = next(x for x in ag_matches if len(ag_matches) == 1 or x['cityId'] == agoda_exact_choice[id])
            ag_exact, label = ag['cityId'], '|'.join(ag['labels'])
            ag_scope = 'historical exact city/country'
            if id in agoda_exact_choice:
                ag_scope += '; alternate provider ID held for property-scope review'
            if ag['medianKm'] is not None and ag['medianKm'] > 20:
                ag_scope += '; property-level geographic filter required'
        elif ag_area.get('areaCandidates'):
            label = ag_area['areaCandidates'][0][0]
            ag_scope = 'broader geographic market only; require property IDs bounded to visitor base'
        elif ag_area.get('countryFeedRows') == 0:
            label = ''
            ag_scope = 'country absent in this historical feed'
        else:
            label = ''
        readiness.append({
            'destination_id': id, 'name': d['canonical_city_name'], 'aliases': ' | '.join(d['alternative_names']),
            'country_or_area': d['country'], 'iso2': country, 'latitude': d['latitude'], 'longitude': d['longitude'],
            'timezone': d['time_zone'], 'coordinate_anchor': d['coordinate_anchor'],
            'coordinate_source_refs': '|'.join(coordinate_refs), 'coordinate_source_urls': '|'.join(filter(None, coordinate_urls)),
            'local_airport_iata': '|'.join(roles['local']), 'alternative_airport_iata': '|'.join(roles['alternative']),
            'surface_gateway_iata': '|'.join(roles['ground']), 'held_gateway_iata': '|'.join(roles['ground_access_held']),
            'travelpayouts_exact_city_reference': '|'.join(tp_exact),
            'travelpayouts_supported_physical_reference': '|'.join(provider_gateway),
            'ignav_market': 'Unresolved; exact supported code/namespace and dated returned segments required',
            'nuitee_market_or_property': 'Unresolved; supplier city string/country or exact in-scope property IDs required',
            'agoda_exact_or_reviewed_alias_key': ag_exact,
            'agoda_market_label': label, 'agoda_historical_mapping_scope': ag_scope,
            'agoda_exact_city_feed_evidence': json.dumps(ag_matches, ensure_ascii=False) if ag_matches else '',
            'agoda_nearby_market_candidates_not_accepted': json.dumps(ag_area.get('areaCandidates'),ensure_ascii=False) if ag_area.get('areaCandidates') and ag_exact is None else '',
            'agoda_source': agoda_source,
            'origin_eligible_now': False, 'destination_eligible_now': False, 'bookable_now': False,
            'conditional_origin': 'Independent direct air-market onboarding only' if code_direct and not transfer else 'Requires validated reverse connector and explicit origin support',
            'conditional_destination': 'Requires air + lodging provider validation' if code_direct and not transfer else 'Requires supported airport or priced, dated transfer plus provider validation',
            'minimum_nights_editorial': stay['minimum'], 'ideal_nights_editorial': stay['ideal'], 'maximum_useful_nights_editorial': stay['maximum_useful'],
            'cohort': cohort, 'c2_identity_hold': geographic_hold,
            'same_name_registry_collisions': '|'.join(geo_collisions),
            'transfer_detail': local_transfer, 'technical_requirement': tech,
            'additional_requirement': extra, 'relationship_evidence': extra_ref or 'Frozen C2 typed relationship, physical access only',
        })
        migration.append({
            'cityId': id, 'displayName': d['canonical_city_name'], 'countryCode': country,
            'country': d['country'], 'latitude': d['latitude'], 'longitude': d['longitude'], 'timeZone': d['time_zone'],
            'localAirports': roles['local'], 'alternativeAirports': roles['alternative'], 'surfaceGateways': roles['ground'],
            'requiresGatewayTransfer': transfer, 'minimumRecommendedNights': stay['minimum'],
            'maximumRecommendedNights': stay['maximum_useful'], 'originEligible': False,
            'destinationEligible': False, 'bookable': False, 'prototypeEnabled': False,
            'status': 'research-only', 'providerKeys': {}, 'c2Quarantine': geographic_hold,
        })

    for dispute in a['flight_search_review']:
        pinned, suggested = dispute['pinned_key'], dispute['recommended_gateway']
        pinned_city = tp_city_by_code.get(pinned, {})
        first = tp_airports.get(pinned, {})
        second = tp_airports.get(suggested, {})
        prev = audit.get(id, {}).get('travelpayouts', {})
        decision = 'unresolved'
        basis = 'Physical gateway substitution rejected. Keep runtime registry bytes. Resolve provider namespace, route semantics and both-direction scope before C2 use.'
        if id == 'chengdu-cn':
            decision, basis = 'correct', 'Travelpayouts CTU is the flightable Chengdu city reference. Physical TFU and CTU airport rows both have city_code CTU; separate Ignav validation required. Do not patch base or clear C2 until owner approval.'
        elif id == 'washington-d-c-us':
            decision, basis = 'keep', 'DCA is intentionally scoped as a physical airport. Broader Washington metro search is a distinct requested mode; requires exact provider alias validation.'
        elif id == 'saint-louis-sn':
            decision, basis = 'reject', 'Reject DKR as an active physical gateway and any automatic rewrite. DSS is a separate Dakar-area access hypothesis with transfer validation required.'
        elif id == 'ayutthaya-th':
            decision, basis = 'keep', 'Keep BKK as the scoped Bangkok reference. Travelpayouts places DMK under city_code BKK; both physical airports remain distinct with separate transfers.'
        quarantine.append({'category':'flight-market', 'destination_id':id, 'decision':decision,
            'held_value':pinned, 'proposed_value': 'CTU (Travelpayouts city scope)' if id=='chengdu-cn' else suggested,
            'decision_scope':'Offline mapping decision; runtime change requires approval',
            'evidence':f"{dispute['finding']}; static audit {prev.get('mappingType')}; provider city {pinned_city.get('name')}; pinned airport {first.get('name')} / flightable={first.get('flightable')}; alternate airport {second.get('name')} / city={second.get('city_code')}.",
            'disposition':basis, 'source':'https://api.travelpayouts.com/data/en/airports.json'})

    if reg['action'] == 'requires_manual_review':
        candidate = '|'.join(reg['quarantined_catalogue_candidates'])
        picks = {
            'chengdu-cn':('correct','Keep chengdu-cn. Use city:CTU as locality; TFU is an airport under CTU, not a competing city identity.'),
            'gvdi-in-udaipur':('correct','Distinct Udaipur, Rajasthan. UDR same-name, same-country provider city and physical-airport parent match.'),
            'gvdi-in-varanasi':('correct','Distinct Varanasi, Uttar Pradesh. VNS same-name, same-country provider city and physical-airport parent match.'),
            'gvdi-au-airlie-beach':('correct','Keep Airlie Beach as separate stay base. WSY names Airlie Beach but is non-flightable; PPP is the independent surface gateway.'),
            'gvdi-cu-varadero':('correct','Keep Varadero city/visitor base separate from the VRA terminal and locality. Provider publishes a Varadero city row and separate airport under VRA; validate sale and lodging independently.')}
        decision, basis = picks[id]
        k = candidate.removeprefix('city:')
        q = tp_city_by_code.get(k, {})
        ap = tp_airports.get(k, {})
        quarantine.append({'category':'identity-hold', 'destination_id':id,'decision':decision,
                           'held_value':candidate, 'proposed_value':id,
                           'decision_scope':'Geography and provider reference; C2 hold stays pending acceptance',
                           'evidence':f"C2 gazetteer {d['coordinate_anchor']} {d['latitude']}, {d['longitude']}; provider city {q.get('name')} / {q.get('country_code')} / {q.get('coordinates')}; airport {ap.get('name')} / parent={ap.get('city_code')} / flightable={ap.get('flightable')}.",
                           'disposition':basis,'source':'https://api.travelpayouts.com/data/en/cities.json'})
    for hold in reg['accommodation_quarantine']:
        prev, audit_row = hold['prior_snapshot'], audit.get(id, {}).get('agoda', {})
        special = lodging_special.get(id)
        evidence = f"C2 {hold['finding']}; 668B Agoda {audit_row.get('mappingType')} / key {reg['provider_mappings']['agoda']['key']} / {audit_row.get('matchMethod')}."
        if special:
            evidence += f" Exact city audit key {special['audit_agoda_city_id']}, historical count {special['audit_historical_count_not_promoted']}, cluster {special['distance_from_c2_city_anchor_km']} km from C2 city anchor."
        groups = agoda_evidence['matches'].get(id, [])
        if groups:
            evidence += ' Accessible E342B777 feed separate city-key evidence: ' + ' | '.join(
                f"{x['cityId']} {','.join(x['labels'])}; {x['properties']} unique historical properties; median {x['medianKm']} km" for x in groups) + '.'
        quarantine.append({'category':'disputed-lodging-snapshot' if special else 'lodging-snapshot',
                           'destination_id':id,'decision':'reject','held_value':f"{prev['market_code']}:{prev['hotel_count']}",
                           'proposed_value': None,'decision_scope':'Airport-indexed count and any availability inference',
                           'evidence':evidence,'disposition':'Retain exact city-key audit as historical mapping evidence where supported. Keep count blank pending traceable same-city snapshot rights, scope and dated inventory.',
                           'source':'Frozen C2 review evidence + 668B audit + ' + agoda_source})
    for trans in a['historical_code_transitions']:
        old, new = trans['former'], trans['current']
        old_tp, new_tp = tp_airports.get(old, {}), tp_airports.get(new, {})
        quarantine.append({'category':'historical-code','destination_id':id,'decision':'correct',
                           'held_value':old,'proposed_value':new,'decision_scope':'Current physical airport only',
                           'evidence':f"Effective {trans['effective_from']}; TP old flightable={old_tp.get('flightable')}; new flightable={new_tp.get('flightable')} / parent={new_tp.get('city_code')}.",
                           'disposition':'Preserve effective-dated history. Require separate supplier alias acceptance. PNH to KTI is a physical relocation; FRU to BSZ is the same physical airport.',
                           'source':airport_overrides[new][2]})
    for item in reg.get('catalogue_review_decisions', []):
        if item['decision'] not in ('rejected_as_city_identity','quarantined'):
            continue
        quarantine.append({'category':'catalogue-identity-review','destination_id':id,
                           'decision':'reject' if item['decision'].startswith('rejected') else 'unresolved',
                           'held_value':item['candidate'],'proposed_value':reg.get('catalogue_id'),
                           'decision_scope':'Pinned catalogue join only; see identity-hold row for corrected geography',
                           'evidence':item['reason'],'disposition':'Keep separated from registry identity until I1 and owner approve provider-independent identity join.',
                           'source':'Frozen C2 registry reconciliation and review evidence'})
    for item in a['ground_access_review']:
        operator = verified_ground.get(id)
        confirmed = operator and item['iata'] in operator[0]
        quarantine.append({'category':'unconfirmed-ground-access','destination_id':id,'decision':'correct' if confirmed else 'unresolved',
                           'held_value':item['iata'],'proposed_value':None,
                           'decision_scope':'Ground connection', 'evidence':item['reason']+f" Distance {item['distance_km_straight_line']} km.",
                           'disposition':'Published transfer relationship accepted for planning; dated priced connector still required.' if confirmed else 'Keep out of routing until dated connector duration, reliability and price are evidenced.',
                           'source':operator[1] if confirmed else 'Frozen C2 typed physical/ground review'})

for old, (new, effective, source) in transitions.items():
    quarantine.append({'category':'historical-code-extended','destination_id':{'LAD':'luanda-ao','DKR':'saint-louis-sn','REP':'siem-reap-kh'}[old],
                       'decision':'correct','held_value':old,'proposed_value':new,
                       'decision_scope':'Commercial physical gateway reference only','evidence':f'Passenger operations transition {effective}.',
                       'disposition':'Keep historical airport identity and provider market aliases separate. Confirm supplier routing and ground access independently.',
                       'source':source})

for row in proposal['shared_airports']:
    for use in row['uses']:
        if isinstance(use, dict):
            ref = use.get('destination_id') or use.get('city') or str(use)
        else:
            ref = use
        quarantine.append({'category':'shared-airport','destination_id':ref,'decision':'keep',
                           'held_value':row['airport_iata'],'proposed_value':row['airport_iata'],
                           'decision_scope':'Shared physical airport link only',
                           'evidence':json.dumps(use,ensure_ascii=False) if isinstance(use,dict) else use,
                           'disposition':row['policy']+' Preserve separate city, lodging and exact airport/gateway role.',
                           'source':'Frozen C2 registry reconciliation shared_airports'})
for identity in review['identity_decisions']:
    for cd in identity['candidate_decisions']:
        if not isinstance(cd, dict):
            continue
        disposition = cd.get('decision', '')
        if disposition in ('rejected','hold','quarantined','rejected_as_city_identity','held'):
            quarantine.append({'category':'reviewed-identity-candidate','destination_id':identity['destination_id'],
                                'decision':'reject' if disposition.startswith('reject') else 'unresolved',
                                'held_value':cd.get('candidate', cd.get('candidate_id')), 'proposed_value':identity['pinned_catalogue_id'],
                                'decision_scope':'Alias/metro candidate','evidence':json.dumps(cd,ensure_ascii=False),
                                'disposition':'Preserve exact distinct identity and airport scope.',
                                'source':'Frozen C2 review-evidence-by-identity.json'})

fixtures = load(args.c2 / 'globevoy_destination_benchmark_master.json')['cases']
bench = {a for case in fixtures for a in case['customer'].get('origin_airport_codes', [])}
markets = '''YYZ YUL YVR YYC YOW YEG YHZ YWG YQB YHM YKF YTZ JFK EWR LGA BOS PHL IAD DCA BWI ATL CLT RDU MIA FLL MCO TPA DFW DAL IAH HOU AUS ORD MDW MSP DTW DEN SLC SEA PDX SFO OAK SJC LAX LGB BUR SAN LAS PHX HNL ANC MEX NLU GDL MTY CUN SJO PTY BOG MDE LIM UIO GYE SCL EZE AEP GRU CGH GIG SDU BSB VCP MVD BUE LHR LGW STN LTN LCY MAN BHX EDI DUB CDG ORY AMS BRU FRA MUC BER DUS HAM ZRH GVA VIE CPH ARN HEL OSL MAD BCN LIS OPO FCO MXP LIN BGY ATH WAW PRG BUD OTP IST SAW DXB DWC AUH DOH RUH JED KWI BAH MCT AMM TLV CAI CMN ALG TUN NBO ADD JNB CPT DUR LOS ACC DSS DAR KGL MRU DEL BOM BLR HYD MAA CCU COK AMD DAC CMB KTM KHI LHE ISB BKK DMK SIN KUL CGK DPS MNL CEB SGN HAN HKG MFM TPE KHH ICN GMP NRT HND KIX ITM NGO FUK CTS PEK PKX PVG SHA CAN SZX CTU TFU KMG XIY HGH XMN URC SYD MEL BNE PER ADL AKL CHC WLG NAN PPT GUM'''.split()
hubs = '''YYZ YVR JFK EWR ATL ORD DFW IAH LAX SFO SEA MIA MEX PTY BOG LIM GRU SCL LHR CDG AMS FRA MUC MAD LIS FCO IST CPH HEL WAW DOH DXB AUH RUH JED CAI CMN ADD NBO JNB ACC DEL BOM BLR CMB BKK SIN KUL CGK MNL HKG TPE NRT HND ICN PEK PKX PVG CAN SZX KIX SYD MEL BNE AKL NAN'''.split()
regional = '''SJU SDQ POS BGI ANU AUA CUR NAS SAL GUA SAP BZE MGA DAV FRS GPS SCY CUZ AQP LPB VVI ASU ROS COR MDZ BRC FTE USH REC FOR SSA CNF MAO BEL GYN FLN POA UY TBS EVN GYD SKG HER RHO CFU JTR KGS ADB AYT ALA NQZ TAS SKD UGC BSZ GYD ASB TBS OVB KZN VNO RIX TLL SJJ TGD TIA BOJ VAR SOF SPU DBV ZAG LJU BEG NCE TLS MRS LYS BOD BRS NCL GLA BFS BGO TRD TOS RVN IVL TRF KEF GOH FAE FAO FNC PDL LPA TFS TFN ACE IBZ PMI VLC AGP SVQ BDS BRI CTA PMO OLB MLA NAP RAK AGA TNG RBA FEZ DKR ABJ COO FNA ROB BJL OUA ABV PHC DLA NSI SSG LBV BZV FIH KIN EBB MBA JRO ZNZ HRE LUN LVI VFA WDH MPM FBM LLW SEZ TNR NOS RUN DZA AJN MLE PBH PKR IXB IXC JAI UDR VNS JDH IXL GOI GOX DED PNQ NAG GAU TRV CJB TRZ ATQ UTP CNX HKT KBV USM REP SAI KTI LPQ VTE RGN MDL DAD HUI CXR DLI PQC BKI KCH BWN PEN LGK JHB SUB YIA SOC LBJ LOP UPG MDC AMQ KOJ CJU PUS TAE OKA HKD SDJ HIJ TAK KMJ KMI OIT OBO GUM SPN CNS TSV PPP OOL MCY DRW AYQ ASP HBA LST ZQN NSN DUD ROT VLI RAR APW TBU'''.split()
for codes, role, source in [(set(markets)|bench, 'departure-market', 'origin-market-selection'),
                            (hubs,'connection-hub','hub-selection'),
                            (regional,'regional-onward','regional-selection'),
                            ('AGP BCN CMN DPS HKT LIS MAD OPO PRG RAK RMO VNO WAW YYZ'.split(),'stage1-overlap','stage1')]:
    for code in sorted(set(codes) - {'BUE','UY'}):
        add_link(source, code, role)

# Known closed historical reference or invalid selected code stays in the coverage decision table.
for row in airport_links:
    if row['iata'] in historical and row['decision'].startswith('included'):
        raise ValueError('historical IATA in current collection')

airports = [dict(icao=icao, iata=sorted(x['iata'])[0], iata_aliases='|'.join(sorted(x['iata'])[1:]),
                 time_zone=tp_airports[sorted(x['iata'])[0]]['time_zone'],
                 country=x['country'], roles='|'.join(sorted(x['roles'])),
                 destinations='|'.join(sorted(x['destinations'])), destination_count=len(x['destinations']),
                 schedule_coverage='unknown_pending_provider_feed_preflight', evidence=x['evidence'])
            for icao,x in sorted(airport_rows.items())]
for rows, name in [(readiness,'destination-readiness-85'),(quarantine,'quarantine-resolution'),
                   (airports,'airport-collection-manifest'),(airport_links,'airport-coverage-links')]:
    export(name,rows)
dump('registry-expansion-1.0.0-review', {
    'schema': 'gv-registry-expansion-review-v1', 'release': 'gv-registry-expansion-1.0.0-review',
    'registrySha256': digest(base_path), 'sourceMasterSha256': digest(master_path),
    'activationAllowed': False, 'entries': migration})
dump('schedule-intelligence-1.0.0-review', {
    'schema':'gv-schedule-intelligence-release-v1','release':'gv-schedule-intelligence-1.0.0-review',
    'activationAllowed': False,'sourceMasterSha256':digest(master_path),
    'manifestSha256':digest(out / 'airport-collection-manifest.csv'),
    'airports':[{'icao':a['icao'], 'iata':a['iata'], 'timeZone':a['time_zone']} for a in airports],
    'observation': 'second Monday to Sunday per month',
    'materializedSchedulePayload':None})
summary = {
    'sources': {p.name: digest(p) for p in (master_path, base_path, pub_path, args.tp_cities, args.tp_airports)},
    'agodaHistoricalSource': {'url':agoda_source, 'zipSha256':agoda_evidence['sha256'], 'sourceRows':agoda_evidence['feedRows'],
                              'proposedExactOrReviewedAlias':sum(bool(r['agoda_exact_or_reviewed_alias_key']) for r in readiness),
                              'quarantinedWithSeparateHistoricalEvidence':sum(bool(agoda_evidence['matches'].get(r['destination_id']))
                                for r in quarantine if r['category'] in ('lodging-snapshot','disputed-lodging-snapshot'))},
    'readiness': dict(collections.Counter(r['cohort'] for r in readiness)),
    'quarantine': dict(collections.Counter(r['category'] for r in quarantine)),
    'airports':len(airports), 'c2Airports':sum(a['destination_count'] > 0 for a in airports),
    'coverageLinks':len(airport_links),'destinationsWithIncludedAirport':len({k for a in airports for k in a['destinations'].split('|') if k}),
    'benchPhysicalAirports':sorted(bench), 'roleCounts':dict(collections.Counter(x for a in airports for x in a['roles'].split('|'))),
}
dump('scope-and-provenance', summary)
print(json.dumps(summary, ensure_ascii=False, indent=2))
