"""Find broader historical market candidates for unresolved proposed identities."""
import argparse
import collections
import csv
import io
import json
import math
import pathlib
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('archive', 'master', 'exact-evidence', 'output'):
        parser.add_argument('--' + option, type=pathlib.Path, required=True)
    args = parser.parse_args()
    master = json.loads(args.master.read_text(encoding='utf8'))
    exact = json.loads(args.exact_evidence.read_text(encoding='utf8'))['matches']
    targets = {row['destination_id']: row for row in master['destinations']
               if not row['registry']['existing_city_shape'] and row['destination_id'] not in exact}
    bins = collections.defaultdict(list)
    for identity, row in targets.items():
        country, lat, lon = row['country_iso2'], row['latitude'], row['longitude']
        for lat_bin in range(math.floor(lat) - 1, math.floor(lat) + 2):
            for lon_bin in range(math.floor(lon) - 1, math.floor(lon) + 2):
                bins[(country, lat_bin, lon_bin)].append((identity, lat, lon))

    matches = collections.defaultdict(collections.Counter)
    countries = collections.Counter()
    target_countries = {row['country_iso2'] for row in targets.values()}
    with zipfile.ZipFile(args.archive) as archive:
        with io.TextIOWrapper(archive.open(archive.namelist()[0]), encoding='utf-8-sig', newline='') as stream:
            for row in csv.DictReader(stream):
                country = row['countryisocode']
                if country not in target_countries:
                    continue
                countries[country] += 1
                try:
                    lat, lon = float(row['latitude']), float(row['longitude'])
                except ValueError:
                    continue
                if not (math.isfinite(lat) and math.isfinite(lon)):
                    continue
                for identity, city_lat, city_lon in bins.get((country, math.floor(lat), math.floor(lon)), ()):
                    km = 111.195 * math.hypot(lat - city_lat,
                                             (lon - city_lon) * math.cos(math.radians(city_lat)))
                    if km <= 10:
                        matches[identity][row['city_id'] + ' ' + row['city']] += 1
    result = {identity: {'countryFeedRows': countries[row['country_iso2']],
                         'areaCandidates': matches[identity].most_common(6)}
              for identity, row in targets.items()}
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf8')


if __name__ == '__main__':
    main()
