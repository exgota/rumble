"""Measure the California St corridor from DataSF and export the skyline's coarse volumes.

Run from the repository root. Raw public records are cached under artifacts/.
Use --write-skyline to regenerate the checked-in massing, otherwise just measure.
Coordinates are in metres near Powell. These measurements are for rendering only.
"""
from collections import Counter
from itertools import pairwise
import json
from math import cos, radians, hypot
from pathlib import Path
from statistics import median
import sys
from urllib.parse import urlencode
from urllib.request import urlopen

sources = Path("artifacts/track1/sources")
sources.mkdir(parents=True, exist_ok=True)


def read_dataset(name, dataset, where, fields, limit=1400):
    path = sources / name
    if not path.exists():
        parameters = urlencode({"$where": where, "$limit": limit, "$select": fields})
        url = f"https://data.sfgov.org/resource/{dataset}{path.suffix}?{parameters}"
        with urlopen(url, timeout=45) as response:
            contents = response.read()
        json.loads(contents)
        path.write_bytes(contents)
    parsed = json.loads(path.read_bytes())
    rows = parsed["features"] if path.suffix == ".geojson" else parsed
    if len(rows) >= limit:
        raise ValueError(f"{name} truncated at {limit} records")
    return rows


streets = read_dataset("streets.json", "3psu-pn9h", "street='CALIFORNIA'",
                       "cnn,f_st,t_st,active,line,lf_fadd,lf_toadd")
sidewalks = read_dataset("sidewalks.json", "4g86-grxu", "street='CALIFORNIA'",
                         "cnn,street,sidewalk_f,side,width_min")
curbs = read_dataset("curbs.geojson", "emxt-b6yg",
                     "intersects(the_geom, 'POLYGON ((-122.413 37.791, -122.403 37.791, "
                     "-122.403 37.794, -122.413 37.794, -122.413 37.791))')",
                     "the_geom,layer,objectid", 1500)
trees = read_dataset("trees.json", "tkzw-k3nq",
                     "latitude between 37.7905 and 37.794 and longitude between -122.413 and -122.403",
                     "species,latitude,longitude,onstreet,cnn,dbhrange,planttype", 1700)
columns = "sf16_bldgid,hgt_median_m,median_1st_m,peak_1st_m,gnd1st_delta,gnd_meancm,shape"
hillside = read_dataset("buildings.geojson", "ynuv-fyni",
                        "within_box(shape,37.7945,-122.414,37.789,-122.399)", columns, 3000)
financial = read_dataset("financial_district.geojson", "ynuv-fyni",
                         "within_box(shape,37.7975,-122.406,37.790,-122.393)", columns, 3500)
footprints = {row["properties"]["sf16_bldgid"]: row for row in hillside + financial}
crossings = {s["f_st"]: s["line"]["coordinates"][0] for s in streets if s["active"]}
longitude, latitude = crossings["POWELL ST"]


def east_north(point):
    return ((point[0] - longitude) * 111320 * cos(radians(latitude)), (point[1] - latitude) * 110993)


east, north = east_north(crossings["KEARNY ST"])
length = hypot(east, north)
east /= length
north /= length


def local(point):
    x, y = east_north(point)
    return (east * x + north * y, north * x - east * y)


edges = [pair for row in curbs for pair in pairwise(map(local, row["geometry"]["coordinates"]))]


def road_width(distance):
    transverse = [x0 + (x1 - x0) * ((distance - d0) / (d1 - d0))
                  for (d0, x0), (d1, x1) in edges if min(d0, d1) <= distance < max(d0, d1)]
    left = max((x for x in transverse if -18 < x < -3), default=None)
    right = min((x for x in transverse if 3 < x < 18), default=None)
    return right - left if left is not None and right is not None else None


buildings = []
for identifier, feature in sorted(footprints.items()):
    properties = feature["properties"]
    if not properties.get("hgt_median_m"):
        continue
    positions = [local(point) for poly in feature["geometry"]["coordinates"] for point in poly[0]]
    longitudinal, transverse = zip(*positions)
    front, back = min(longitudinal), max(longitudinal)
    left, right = min(transverse), max(transverse)
    height = float(properties["hgt_median_m"])
    buildings.append(((front + back) / 2, (left + right) / 2, right - left, back - front, height,
                      min(abs(left), abs(right)), float(properties["gnd_meancm"]) / 100))

street_trees = [(local((float(record["longitude"]), float(record["latitude"]))), record)
                for record in trees if record.get("onstreet", "").lower() == "california st"
                and record.get("planttype") == "Tree" and "planting site" not in record.get("species", "").lower()]
blocks = []
for start, end in pairwise(["MASON ST", "POWELL ST", "STOCKTON ST", "GRANT AVE", "KEARNY ST"]):
    low, high = local(crossings[start])[0], local(crossings[end])[0]
    identifiers = {s["cnn"] for s in streets if s["active"] and
                   low <= local(s["line"]["coordinates"][0])[0] < high}
    sidewalks_m = {round(float(s["sidewalk_f"]) * 0.3048, 3) for s in sidewalks
                   if s["cnn"] in identifiers and float(s["sidewalk_f"]) > 0}
    widths = [w for i in range(21) if (w := road_width(low + (high - low) * (0.2 + 0.03 * i)))]
    nearby = [b for b in buildings if low < b[0] < high and 6.5 < b[5] < 18]
    plantings = [r for (distance, offset), r in street_trees if low < distance < high and abs(offset) < 18]
    blocks.append(dict(start=start, end=end, length_m=round(high - low, 1),
                       sidewalk_m=sorted(sidewalks_m), valid_curb_sections=len(widths),
                       median_curb_width_m=round(median(widths), 2) if widths else None,
                       nearby_buildings=len(nearby),
                       median_roof_height_m=round(median(b[4] for b in nearby), 1) if nearby else None,
                       trees=len(plantings), species=Counter(r.get("species") for r in plantings).most_common(3)))

# Only use envelopes outside the playable slice. Quantize coordinates in metres,
# retain broad frontages and leave the direction of the real street open.
skyline = sorted([round(x), round(d), round(w), round(depth), round(height)]
                 for d, x, w, depth, height, setback, ground in buildings
                 if 235 < d < 1320 and d - depth / 2 > 196 and abs(x) < 330 and abs(x) - w / 2 > 8.0
                 and 6 < w < 110 and 5 < depth < 125 and height > 8)
print(json.dumps(dict(unique_footprints=len(footprints), distant_volumes=len(skyline), blocks=blocks), indent=2))
if "--write-skyline" in sys.argv:
    destination = Path("src/voxel/city_data/financial_district.ts")
    with destination.open("w") as stream:
        stream.write("// DataSF Building Footprints, PDDL. https://data.sfgov.org/d/ynuv-fyni\n")
        stream.write("// Derived by qa/measure_street_reference.py. Whole metres perpendicular to California St,\n")
        stream.write("// distance east of Powell, frontage width, depth, median roof height above ground.\n")
        stream.write("export const financialDistrict = new Int16Array([\n")
        for index in range(0, len(skyline), 4):
            stream.write("  " + ",  ".join(", ".join(map(str, row)) for row in skyline[index:index + 4]) + ",\n")
        stream.write("]);\n")
