"""Build reusable browser assets from the official COG and open address data."""

import argparse
import csv
import gzip
import io
import json
import math
import urllib.request
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window

COG = ('https://data.grandlyon.com/files/grandlyon/imagerie/ortho2023/ortho/'
       'tiff/Vue_ensemble_5cm_CC46/Ortho2023_Dalle_unique_5cm_CC46.tiff')
COMMUNES = ('https://data.grandlyon.com/geoserver/ogc/features/v1/collections/'
            'metropole-de-lyon:adr_voie_lieu.adrcommunes_2024/items?f=application%2Fjson&limit=400')
BAN = 'https://adresse.data.gouv.fr/data/ban/adresses/latest/csv/adresses-69.csv.gz'
BOUNDS = (4.675, 45.548, 5.075, 45.946)
ZOOM = 16
MIN_ZOOM = 10
TILE_SIZE = 256
DETAIL_ZOOM = 17
PART_BYTES = 8 * 1024 * 1024
ORIGIN = math.pi * 6378137
OUTPUT = Path(__file__).resolve().parents[1] / 'metropole'


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


def build_addresses():
    with urllib.request.urlopen(COMMUNES, timeout=30) as response:
        result = json.load(response)
    if result['numberMatched'] != len(result['features']):
        raise ValueError('Incomplete municipality list')
    communes = {row['properties']['insee'] for row in result['features'] if row['properties']['communegl']}
    if len(communes) < 58:
        raise ValueError('Incomplete metropolitan coverage')
    (OUTPUT / 'communes.json').write_bytes(json_bytes([
        [feature['properties']['nom'], feature['properties']['insee']]
        for feature in result['features'] if feature['properties']['communegl']
    ]))
    index = {}
    with urllib.request.urlopen(BAN, timeout=90) as response:
        updated = response.headers.get('Last-Modified')
        with gzip.GzipFile(fileobj=response) as table:
            for row in csv.DictReader(io.TextIOWrapper(table, encoding='utf-8'), delimiter=';'):
                if row['code_insee'] not in communes or not row['lon'] or not row['lat']:
                    continue
                key = (row['nom_voie'], row['nom_commune'], row['code_postal'])
                number = ' '.join(filter(None, (row['numero'], row['rep'])))
                addresses = index.setdefault(key, [])
                addresses.append((number, float(row['lon']), float(row['lat'])))
    content = json_bytes([[*key, addresses] for key, addresses in sorted(index.items())])
    (OUTPUT / 'adresses.json.gz').write_bytes(gzip.compress(content, mtime=0))
    count = sum(map(len, index.values()))
    print(f'Adresses: {count:,} points, {len(communes)} communes/arrondissements', flush=True)
    return updated, count


def tile_coordinates(lon, lat, zoom):
    scale = 2 ** zoom
    return ((lon + 180) / 360 * scale,
            (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * scale)


def tile_extent(zoom):
    west, south, east, north = BOUNDS
    left, top = tile_coordinates(west, north, zoom)
    right, bottom = tile_coordinates(east, south, zoom)
    return math.floor(left), math.floor(top), math.ceil(right), math.ceil(bottom)


def iter_tiles(zoom, quality, first_row=None, last_row=None, parent_columns=None, raster=None):
    # At zoom 16, select the COG overview with 1.6 m native pixels.
    overview = max(0, 4 + 16 - zoom)
    step = 2 * ORIGIN / (2 ** zoom)
    left, top, right, bottom = tile_extent(zoom)
    width, height = (right - left) * TILE_SIZE, (bottom - top) * TILE_SIZE
    transform = from_origin(left * step - ORIGIN, ORIGIN - top * step, step / TILE_SIZE, step / TILE_SIZE)
    first_row = top if first_row is None else first_row
    last_row = bottom if last_row is None else last_row
    with rasterio.open(raster or '/vsicurl/' + COG, overview_level=overview) as source:
        with WarpedVRT(source, crs='EPSG:3857', transform=transform, width=width, height=height,
                       resampling=Resampling.bilinear, src_nodata=0, nodata=0) as layer:
            for y in range(first_row, last_row):
                west, east = left, right
                if parent_columns is not None:
                    columns = parent_columns.get(y // 2, [])
                    if not columns:
                        continue
                    west, east = max(left, min(columns) * 2 - 1), min(right, max(columns) * 2 + 3)
                stripe = layer.read(window=Window((west - left) * TILE_SIZE, (y - top) * TILE_SIZE,
                                                  (east - west) * TILE_SIZE, TILE_SIZE))
                for x in range(west, east):
                    i = (x - west) * TILE_SIZE
                    rgb = stripe[:, :, i:i + TILE_SIZE].transpose(1, 2, 0)
                    if not np.any(rgb):
                        continue
                    with io.BytesIO() as data:
                        Image.fromarray(rgb).save(data, format='WebP', quality=quality, method=2)
                        yield f'{zoom}/{x}/{y}', data.getvalue()


def build_tiles():
    indexes = {}
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tiff',
                      GDAL_HTTP_TIMEOUT='30', GDAL_HTTP_MAX_RETRY='2', GDAL_CACHEMAX=96_000_000):
        with (OUTPUT / 'ortho.webp.bin').open('wb') as archive:
            for zoom in range(MIN_ZOOM, ZOOM + 1):
                for index, data in iter_tiles(zoom, 63):
                    indexes[index] = [archive.tell(), len(data)]
                    archive.write(data)
                print(f'Zoom {zoom}: {len(indexes):,} tuiles, {archive.tell():,} octets', flush=True)
    return indexes


def build_detail_block(task):
    first, last, parent_columns, directory, raster = task
    path = Path(directory) / f'{first}.bin'
    offsets = []
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tiff',
                      GDAL_HTTP_TIMEOUT='30', GDAL_HTTP_MAX_RETRY='2', GDAL_CACHEMAX=55_000_000):
        with path.open('wb') as archive:
            for key, data in iter_tiles(DETAIL_ZOOM, 67, first, last, parent_columns, raster):
                offsets.append((key, len(data)))
                archive.write(data)
    print(f'Détail : {last - first} rangées, {len(offsets):,} tuiles', flush=True)
    return path, offsets


def build_detail(raster=None):
    indexes = {}
    parts = []
    archive = io.BytesIO()

    def save_part():
        name = f'detail-17-part-{len(parts) + 1:02}.bin'
        parts.append([name, archive.tell()])
        (OUTPUT / name).write_bytes(archive.getbuffer())
        archive.seek(0)
        archive.truncate()
        print(f'{name} enregistré', flush=True)

    parent_columns = {}
    with (OUTPUT / 'manifest.json').open(encoding='utf-8') as parent:
        for key in json.load(parent)['tiles']:
            zoom, x, y = map(int, key.split('/'))
            if zoom == DETAIL_ZOOM - 1:
                parent_columns.setdefault(y, []).append(x)
    _, top, _, bottom = tile_extent(DETAIL_ZOOM)
    with TemporaryDirectory() as work:
        tasks = [(first, min(first + 18, bottom), parent_columns, work, raster) for first in range(top, bottom, 18)]
        with ProcessPoolExecutor(max_workers=6) as pool:
            for path, offsets in pool.map(build_detail_block, tasks):
                with path.open('rb') as block:
                    for key, length in offsets:
                        if archive.tell() + length > PART_BYTES:
                            save_part()
                        indexes[key] = [len(parts), archive.tell(), length]
                        archive.write(block.read(length))
    if archive.tell():
        save_part()
    detail = {'version': 'metropole-ortho2023-z17-v1', 'zoom': DETAIL_ZOOM, 'parts': parts, 'tiles': indexes}
    (OUTPUT / 'detail-17.json').write_bytes(json_bytes(detail))
    print(f'Détail : {len(indexes):,} tuiles, {sum(size for _, size in parts):,} octets', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--detail-only', action='store_true')
    parser.add_argument('--raster', type=Path, help='Use a local copy of the official COG for the HD detail')
    args = parser.parse_args()
    OUTPUT.mkdir(exist_ok=True)
    if args.detail_only:
        build_detail(args.raster)
        return
    updated, count = build_addresses()
    tiles = build_tiles()
    manifest = {
        'version': 'metropole-2023-2026-12-09',
        'bounds': BOUNDS,
        'minZoom': MIN_ZOOM,
        'maxZoom': ZOOM,
        'tiles': tiles,
        'tileBytes': (OUTPUT / 'ortho.webp.bin').stat().st_size,
        'addressBytes': (OUTPUT / 'adresses.json.gz').stat().st_size,
        'addressCount': count,
        'addressDate': updated,
        'imageSource': COG,
        'addressSource': BAN,
    }
    if manifest['tileBytes'] >= 95_000_000:
        raise ValueError('Tile file exceeds the repository file size limit')
    (OUTPUT / 'manifest.json').write_bytes(json_bytes(manifest))


if __name__ == '__main__':
    main()
