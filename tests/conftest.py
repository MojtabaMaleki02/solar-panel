import gzip
import json
import pathlib

import pytest

FIXTURES = pathlib.Path(__file__).parent / 'fixtures'


def load(name):
    path = FIXTURES / name
    opener = gzip.open if name.endswith('.gz') else open
    with opener(path, 'rt') as f:
        return json.load(f)


@pytest.fixture
def offline(monkeypatch, tmp_path):
    '''Serve PVGIS and geocoder answers from recorded fixtures (Aachen, 50.78 N 6.08 E).'''
    from app import analysis, config, sources
    monkeypatch.setattr(config, 'CACHE_DIR', tmp_path)
    monkeypatch.setattr(sources, 'tmy', lambda lat, lon: load('tmy_aachen.json.gz'))
    monkeypatch.setattr(sources, 'monthly_history', lambda lat, lon: load('mrcalc_aachen.json'))
    monkeypatch.setattr(sources, 'horizon', lambda lat, lon: load('horizon_aachen.json'))
    monkeypatch.setattr(sources, 'address', lambda lat, lon: {'name': 'Markt 1, 52062 Aachen, Germany', 'country_code': 'DE'})
    monkeypatch.setattr(sources, 'search', lambda q: [{'name': 'Aachen, Germany', 'lat': 50.776, 'lon': 6.084}])
    analysis._sites.clear()
    yield
    analysis._sites.clear()
